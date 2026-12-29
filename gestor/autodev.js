// ============================================================
// Gestor — AUTODESENVOLVIMENTO SEGURO do próprio app
// Fluxo (todo controlado pelo backend, não pelo modelo):
//  1. registra a versão atual (commit) e cria uma cópia isolada: git worktree em branch auto/<id>
//  2. delega a alteração ao Claude Code NESSA cópia (a produção não é tocada)
//  3. validação independente: scripts/verificar-integridade.mjs na cópia (sintaxe, mecanismos
//     protegidos, servidor sobe, login, API, testes) — se reprovar, o executor corrige
//  4. só com a tarefa "concluida" (validada): merge na produção, registra data/publicacao.json
//     (versão anterior + nova) e reinicia o servidor
//  5. após reiniciar: confere a saúde; o VIGIA independente (scripts/gestor-servico.ps1)
//     faz rollback automático se a versão nova cair/travar
// ============================================================
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { db, now, uid, audit, DATA_DIR } from "./db.js";
import { runPS } from "./pc.js";
import { createTask, getTask, interrupcaoEncerrada } from "./tasks.js";
import { bus, emergencyActive } from "./permissions.js";
import { notify } from "./notify.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WT_BASE = path.resolve(RAIZ, "..", "jays-co-worktrees");
const PUB = path.join(RAIZ, "data", "publicacao.json");
const git = (args, cwd = RAIZ) => runPS(`git ${args}`, { cwd, timeoutMs: 120000 });

db.exec(`CREATE TABLE IF NOT EXISTS autodev (
  id TEXT PRIMARY KEY, objetivo TEXT, branch TEXT, pasta TEXT, base TEXT, tarefa TEXT,
  estado TEXT, detalhe TEXT DEFAULT '', criado INTEGER, atualizado INTEGER
);`);
const up = (id, c) => db.prepare(`UPDATE autodev SET ${Object.keys(c).map(k => k + "=?").join(",")}, atualizado=? WHERE id=?`).run(...Object.values(c), now(), id);
export const getAutodev = id => db.prepare("SELECT * FROM autodev WHERE id=?").get(id);
export const listAutodev = (n = 10) => db.prepare("SELECT * FROM autodev ORDER BY criado DESC LIMIT ?").all(n);

// O supervisor pode encerrar a última tentativa sem emitir task_done.
// Libera apenas a reserva de desenvolvimento. Nunca reinicia a tarefa,
// publica a cópia ou altera o histórico de execução.
export function reconciliarInterrupcoesAutodev() {
  if (emergencyActive()) return 0;
  let liberadas = 0;
  db.exec("SAVEPOINT autodev_interrupcoes");
  try {
    const reservas = db.prepare("SELECT id,tarefa FROM autodev WHERE estado='desenvolvendo' AND tarefa IS NOT NULL").all();
    for (const a of reservas) {
      const t = getTask(a.tarefa);
      if (!interrupcaoEncerrada(t)) continue;
      const detalhe = "Tarefa " + t.id + " interrompida após " + t.tentativas +
        " tentativas. Processo encerrado, cópia preservada, sem publicação ou reenvio.";
      const r = db.prepare("UPDATE autodev SET estado='bloqueada',detalhe=?,atualizado=? WHERE id=? AND tarefa=? AND estado='desenvolvendo'")
        .run(detalhe, now(), a.id, t.id);
      if (r.changes === 1) {
        audit("autodev", "trava_liberada", a.id + " " + detalhe, "interrupcao_encerrada");
        liberadas++;
      }
    }
    db.exec("RELEASE autodev_interrupcoes");
    return liberadas;
  } catch (erro) {
    db.exec("ROLLBACK TO autodev_interrupcoes; RELEASE autodev_interrupcoes");
    throw erro;
  }
}

const REGRAS = `REGRAS DO AUTODESENVOLVIMENTO (obrigatórias):
- Você está numa CÓPIA isolada do app (git worktree). Faça a alteração aqui e faça commit das suas mudanças nesta branch.
- Preserve tudo o que já funciona. Não reorganize pastas. Mudanças mínimas e focadas no pedido.
- É PROIBIDO remover, desativar ou enfraquecer: auditoria, gestor/verdade.js (verificador de afirmações), máquina de estados e regra de conclusão em gestor/tasks.js, autenticação (server.js), permissões e emergência, backups, scripts/gestor-servico.ps1 (vigia/rollback), a rota /healthz. A validação reprova automaticamente se isso acontecer.
- Não precisa mexer em números ?v= de cache: o servidor versiona a interface automaticamente pelo commit (o celular atualiza sozinho).
- Teste o que fizer. Ao final: node scripts/verificar-integridade.mjs . 3779 precisa passar.`;

export async function iniciarAlteracao({ objetivo, titulo = "", origem = "gestor", executor = "claude_gratis" }) {
  if (!objetivo) throw new Error("descreva a alteração");
  // Advisor Strategy: o executor gratuito implementa; Claude Pro (claude) e Codex ficam como alternativas
  if (!["claude_gratis", "codex", "claude"].includes(executor)) throw new Error("executor inválido para autodesenvolvimento");
  if (executor === "claude_gratis") throw new Error("Executor legado desativado; escolha explicitamente um executor autorizado.");
  if (emergencyActive()) throw new Error("Emergencia ativa; alteracao bloqueada.");
  reconciliarInterrupcoesAutodev();
  // libera trava presa: tarefa da alteração já encerrada sem task_done (ex.: cancelada pelo supervisor)
  for (const x of db.prepare("SELECT id,tarefa FROM autodev WHERE estado='desenvolvendo'").all()) {
    const tx = x.tarefa ? getTask(x.tarefa) : null;
    if (!tx || ["cancelada", "falhou", "nao_confirmada"].includes(tx.estado)) {
      up(x.id, { estado: "falhou", detalhe: `trava liberada: tarefa ${tx ? tx.estado : "inexistente"}` });
      audit("autodev", "trava_liberada", `${x.id} (tarefa ${x.tarefa || "-"} ${tx ? tx.estado : "inexistente"})`);
    }
  }
  const ativa = db.prepare("SELECT id FROM autodev WHERE estado IN ('preparando','desenvolvendo','publicando')").get();
  if (ativa) throw new Error(`já há uma alteração do app em andamento (${ativa.id}); uma por vez`);
  const id = uid("ad_");
  // 1) versão atual registrada (snapshot do que estiver sem commit, para nada se perder)
  const st = await git("status --porcelain");
  if(!st.ok || st.saida.trim()) throw new Error("Repositorio com alteracoes nao registradas; nenhuma alteracao ou commit automatico foi feito.");
  const base = (await git("rev-parse HEAD")).saida.trim();
  const branch = "auto/" + id, pasta = path.join(WT_BASE, id);
  fs.mkdirSync(WT_BASE, { recursive: true });
  const wt = await git(`worktree add -b ${branch} "${pasta}" ${base}`);
  if (!fs.existsSync(path.join(pasta, "server.js"))) throw new Error("não consegui criar a cópia isolada: " + (wt.erro || wt.saida).slice(0, 300));
  // dependências: liga a node_modules da produção (sem baixar de novo) e copia a config local
  try { fs.symlinkSync(path.join(RAIZ, "node_modules"), path.join(pasta, "node_modules"), "junction"); } catch {}
  for (const f of ["config.json"]) try { fs.copyFileSync(path.join(RAIZ, f), path.join(pasta, f)); } catch {}
  db.prepare("INSERT INTO autodev(id,objetivo,branch,pasta,base,estado,criado,atualizado) VALUES(?,?,?,?,?,?,?,?)").run(id, objetivo, branch, pasta, base, "desenvolvendo", now(), now());
  // 2) delegação ao Claude Code na cópia, com validação independente
  const t = createTask({
    executor, titulo: (titulo || "Alterar o app: " + objetivo).slice(0, 110), projeto: "Jay's Co. — app do Gestor", diretorio: pasta, origem,
    objetivo: `${objetivo}\n\n${REGRAS}`,
    criterio: "A alteração pedida está implementada nesta cópia, commitada na branch, e a verificação de integridade passa.",
    verificacao: `$env:JAYS_DB_ORIGEM = "${path.join(RAIZ, "data", "gestor.db")}"; git -C "${pasta}" diff --quiet ${base} HEAD; if ($LASTEXITCODE -eq 0) { Write-Output 'nenhum commit novo na branch'; exit 1 }; node scripts/verificar-integridade.mjs . 3779`,
    max_tentativas: 3,
  });
  up(id, { tarefa: t.id });
  audit(origem, "autodev_iniciado", `${id} ${objetivo.slice(0, 200)} (base ${base.slice(0, 8)}, tarefa ${t.id})`);
  return { id, tarefa: t.id, branch, base: base.slice(0, 8) };
}

// 4) publicação: só para tarefa concluída E validada pelo backend
export async function publicar(id, quem = "gestor") {
  const a = getAutodev(id);
  if (!a) throw new Error("alteração não encontrada");
  const t = getTask(a.tarefa);
  if (t?.estado !== "concluida") throw new Error(`não publico: a tarefa ${a.tarefa} está "${t?.estado}", e só versões concluídas e validadas são publicadas`);
  const st = await git("status --porcelain");
  if (emergencyActive() || !st.ok || st.saida.trim()) { up(id,{estado:"bloqueada",detalhe:"Publicacao bloqueada por emergencia ou mudancas locais; copia preservada."}); throw new Error("Publicacao bloqueada; nenhuma mudanca local foi sobrescrita."); }
  up(id, { estado: "publicando" });
  const anterior = (await git("rev-parse HEAD")).saida.trim();
  const m = await git(`-c user.name="Jays Co" -c user.email="noreply@local" merge --no-ff -m "Publicacao ${id}" ${a.branch}`);
  if (!m.ok) { await git("merge --abort"); up(id, { estado: "falhou", detalhe: "conflito no merge: " + (m.saida + m.erro).slice(0, 400) }); throw new Error("não consegui juntar a alteração (conflito); produção intacta"); }
  const nova = (await git("rev-parse HEAD")).saida.trim();
  fs.writeFileSync(PUB, JSON.stringify({ id, quando: now(), anterior, nova, tarefa: a.tarefa, objetivo: a.objetivo, validada: false }, null, 2));
  await git(`tag -f estavel-antes-${id} ${anterior}`);
  up(id, { estado: "publicada", detalhe: `${anterior.slice(0, 8)} → ${nova.slice(0, 8)}` });
  audit(quem, "autodev_publicado", `${id} ${anterior.slice(0, 8)} → ${nova.slice(0, 8)}`);
  // reinicia: o vigia sobe a versão nova em segundos; a interface do celular atualiza pelo ?v= / service worker
  setTimeout(() => process.exit(0), 1500);
  return { anterior: anterior.slice(0, 8), nova: nova.slice(0, 8) };
}

// reversão manual (a automática é do vigia independente)
export async function reverter(quem = "ceo") {
  if (!fs.existsSync(PUB)) throw new Error("não há publicação registrada para reverter");
  const p = JSON.parse(fs.readFileSync(PUB, "utf8"));
  if (p.revertida) throw new Error("a última publicação já foi revertida");
  if (emergencyActive()) throw new Error("Emergencia ativa; reversao bloqueada.");
  const st = await git("status --porcelain");
  const head = await git("rev-parse HEAD");
  if (!st.ok || st.saida.trim() || !head.ok || head.saida.trim() !== p.nova || !/^[0-9a-f]{40,64}$/i.test(p.nova) || !/^[0-9a-f]{40,64}$/i.test(p.anterior)) throw new Error("Reversao bloqueada: repositorio mudou ou ha alteracoes locais; nenhum arquivo foi sobrescrito.");
  const parents = (await git("rev-list --parents -n 1 HEAD")).saida.trim().split(/\s+/);
  if (parents.length !== 3 || parents[1] !== p.anterior) throw new Error("Publicacao nao corresponde a um merge verificavel.");
  const r = await git(`-c user.name="Jays Co" -c user.email="noreply@local" revert --no-edit -m 1 ${p.nova}`);
  if (!r.ok) { await git("revert --abort"); throw new Error("Reversao nao aplicada; copia preservada."); }
  fs.writeFileSync(PUB, JSON.stringify({ ...p, revertida: true, motivo_rollback: "reversão pedida por " + quem }, null, 2));
  audit(quem, "autodev_revertido", `${p.nova.slice(0, 8)} → ${p.anterior.slice(0, 8)}`);
  setTimeout(() => process.exit(0), 1500);
  return { voltou_para: p.anterior.slice(0, 8) };
}

// 5) depois de subir: se esta versão veio de uma publicação, confere e marca validada (ou avisa)
export function conferirPublicacaoAoIniciar(porta) {
  if (!fs.existsSync(PUB)) return;
  let p; try { p = JSON.parse(fs.readFileSync(PUB, "utf8")); } catch { return; }
  if (p.validada || p.revertida) {
    if (p.revertida && !p.avisado) { fs.writeFileSync(PUB, JSON.stringify({ ...p, avisado: true }, null, 2)); notify("Atualização revertida", `A versão nova (${p.objetivo.slice(0, 80)}) foi revertida: ${p.motivo_rollback || ""}`.slice(0, 180), { tipo: "erro", chave: "pub:" + p.id + ":rev" }); }
    return;
  }
  setTimeout(async () => {
    let ok = false; try { ok = (await fetch(`http://127.0.0.1:${porta}/healthz`)).status === 200; } catch {}
    const head = (await git("rev-parse HEAD")).saida.trim();
    if (ok && head === p.nova) {
      fs.writeFileSync(PUB, JSON.stringify({ ...p, validada: true, validada_em: now() }, null, 2));
      audit("autodev", "publicacao_validada", `${p.id} ${head.slice(0, 8)} no ar e saudável`);
      bus.emit("autodev_publicado", p);
      notify("App atualizado ✓", p.objetivo.slice(0, 160), { tipo: "sucesso", chave: "pub:" + p.id });
    }
  }, 60000).unref();
}

// quando a tarefa de uma alteração termina validada, publica sozinha (regra: só após aprovação dos testes)
bus.on("task_done", async t => {
  const a = db.prepare("SELECT * FROM autodev WHERE tarefa=? AND estado='desenvolvendo'").get(t.id);
  if (!a) return;
  if (t.estado !== "concluida") { up(a.id, { estado: "falhou", detalhe: `tarefa ${t.estado}: ${String(t.veredito).slice(0, 300)}` }); notify("Alteração do app não publicada", `${a.objetivo.slice(0, 100)}: ${t.estado}`, { tipo: "erro", chave: "ad:" + a.id }); return; }
  try { await publicar(a.id, "gestor"); } catch (e) { up(a.id, { detalhe: e.message }); }
});
