// ============================================================
// Gestor — automações persistentes
// Cada automação: objetivo, agenda, condição, ação, permissões, registro de
// execuções, tratamento de erro (3 falhas seguidas → pausa e avisa) e desativação.
// O servidor do Gestor inicia com o Windows (Agendador de Tarefas), então o
// agendador interno roda 24h; execuções perdidas com o PC desligado rodam 1x ao voltar.
// ============================================================
import { db, now, uid, audit } from "./db.js";
import { bus, emergencyActive } from "./permissions.js";
import { createTask } from "./tasks.js";
import { runPS } from "./pc.js";
import { notify } from "./notify.js";

let gestorRunner = null; // (prompt, ctx) => Promise<texto>
export function setGestorRunner(fn) { gestorRunner = fn; }

function parseJSON(s, d) { try { return typeof s === "string" ? JSON.parse(s) : s ?? d; } catch { return d; } }

// Próxima execução a partir de agora
export function nextRun(agenda, from = Date.now()) {
  const a = parseJSON(agenda, {});
  if (a.tipo === "intervalo") return from + Math.max(5, Number(a.minutos) || 60) * 60e3;
  if (a.tipo === "unica") { const t = new Date(a.quando).getTime(); return t > from ? t : 0; }
  if (a.tipo === "diario" || a.tipo === "semanal") {
    const [h, m] = String(a.hora || "09:00").split(":").map(Number);
    const dias = (a.dias && a.dias.length) ? a.dias.map(Number) : [0, 1, 2, 3, 4, 5, 6]; // 0=domingo
    const d = new Date(from);
    for (let i = 0; i < 8; i++) {
      const c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i, h || 0, m || 0, 0, 0);
      if (c.getTime() > from && dias.includes(c.getDay())) return c.getTime();
    }
  }
  return 0;
}

export function describeAgenda(agenda) {
  const a = parseJSON(agenda, {});
  const nomes = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  if (a.tipo === "intervalo") return `a cada ${a.minutos} min`;
  if (a.tipo === "unica") return `uma vez em ${new Date(a.quando).toLocaleString("pt-BR")}`;
  if (a.tipo === "diario" || a.tipo === "semanal") return `${a.dias?.length && a.dias.length < 7 ? a.dias.map(d => nomes[d]).join(",") : "todo dia"} às ${a.hora}`;
  return "?";
}

// Caminho de unidade escrito sem barras (ex.: C:UsersJUx.py) é inválido no
// PowerShell: o Windows entende "C:" como a unidade CURRENT do processo e
// "UsersJUx.py" como nome relativo. Em 29/11 a automação "Monitoramento Stickers
// LINE" foi gravada assim e executou por 12 h em paralelo com a produção.
// Aceita-se apenas a forma com barras: C:/Users/JU/x.py (ou C:\Users\JU\x.py).
const CAMINHO_UNIDADE_SEM_BARRAS = /\b[A-Za-z]:[^\\/\s"]/;
export function rejeitarCaminhoSemBarras(comando, onde) {
  const txt = String(comando || "");
  if (!CAMINHO_UNIDADE_SEM_BARRAS.test(txt)) return;
  const achado = txt.match(/\b[A-Za-z]:[^\\/\s"']*/);
  throw new Error(`caminho sem barras em ${onde}: "${achado ? achado[0] : ""}" — use o caminho com barras (ex.: "C:/Users/JU/arquivo.py")`);
}

export function createAutomation({ nome, objetivo, agenda, acao, condicao = "", permissoes = [] }, quem = "gestor") {
  if (!nome || !objetivo) throw new Error("nome e objetivo obrigatórios");
  const ag = parseJSON(agenda, null), ac = parseJSON(acao, null);
  if (!ag?.tipo) throw new Error("agenda inválida");
  if (!ac?.tipo || !["gestor", "tarefa", "powershell"].includes(ac.tipo)) throw new Error("ação inválida (gestor | tarefa | powershell)");
  if (ac.tipo === "powershell") rejeitarCaminhoSemBarras(ac.comando, "comando da ação");
  const prox = nextRun(ag);
  if (!prox) throw new Error("agenda não gera próxima execução");
  const id = uid("au_");
  db.prepare("INSERT INTO automations(id,nome,objetivo,agenda,acao,condicao,permissoes,proxima,criado) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, nome, objetivo, JSON.stringify(ag), JSON.stringify(ac), condicao, JSON.stringify(permissoes || []), prox, now());
  audit(quem, "automacao_criada", `${id} ${nome} ${describeAgenda(ag)}`);
  bus.emit("automation", { id });
  return getAutomation(id);
}
export function getAutomation(id) { return db.prepare("SELECT * FROM automations WHERE id=?").get(id); }
export function listAutomations() {
  return db.prepare("SELECT * FROM automations ORDER BY ativa DESC, proxima").all().map(a => ({ ...a, agenda_texto: describeAgenda(a.agenda) }));
}
export function setAutomationActive(id, ativa, quem = "usuario") {
  const a = getAutomation(id);
  if (!a) throw new Error("automação não encontrada");
  db.prepare("UPDATE automations SET ativa=?, falhas_seguidas=0, proxima=? WHERE id=?").run(ativa ? 1 : 0, ativa ? nextRun(a.agenda) : a.proxima, id);
  audit(quem, ativa ? "automacao_ativada" : "automacao_pausada", id);
  return getAutomation(id);
}
export function deleteAutomation(id, quem = "usuario") {
  audit(quem, "automacao_excluida", id);
  db.prepare("DELETE FROM automation_runs WHERE automacao=?").run(id);
  return db.prepare("DELETE FROM automations WHERE id=?").run(id).changes > 0;
}
export function automationRuns(id, n = 20) { return db.prepare("SELECT * FROM automation_runs WHERE automacao=? ORDER BY id DESC LIMIT ?").all(id, n); }

const emExecucao = new Set();
export async function runAutomation(a, motivo = "agenda") {
  if (emExecucao.has(a.id)) return;
  emExecucao.add(a.id);
  const run = db.prepare("INSERT INTO automation_runs(automacao,status,inicio) VALUES(?,?,?)").run(a.id, "executando", now());
  const runId = Number(run.lastInsertRowid);
  const ac = parseJSON(a.acao, {});
  const perms = parseJSON(a.permissoes, []);
  let status = "ok", saida = "";
  try {
    // condição: comando PowerShell que precisa devolver código 0 (ex.: Test-Path ...)
    if (a.condicao) {
      const c = await runPS(a.condicao, { timeoutMs: 60000 });
      if (!c.ok || /^(false|0)$/i.test(c.saida.trim())) { status = "pulada"; saida = "condição não atendida: " + (c.saida || c.erro).slice(0, 300); }
    }
    if (status === "ok") {
      if (ac.tipo === "powershell") {
        const r = await runPS(ac.comando, { timeoutMs: (ac.timeoutMin || 10) * 60e3 });
        saida = (r.saida + (r.erro ? "\n[erro] " + r.erro : "")).slice(0, 6000);
        if (!r.ok) status = "erro";
      } else if (ac.tipo === "tarefa") {
        const t = createTask({ executor: ac.executor || "claude", titulo: a.nome, objetivo: ac.objetivo || a.objetivo, diretorio: ac.diretorio || "", verificacao: ac.verificacao || "", criterio: ac.criterio || "", origem: "automacao:" + a.id });
        saida = t.duplicada ? `tarefa ${t.id} já estava em andamento` : `tarefa criada: ${t.id}`;
      } else if (ac.tipo === "gestor") {
        if (!gestorRunner) throw new Error("Gestor indisponível");
        saida = await gestorRunner(`[AUTOMAÇÃO "${a.nome}" — ${motivo}]\nObjetivo: ${a.objetivo}\nInstrução: ${ac.prompt || a.objetivo}\nSe houver algo que exija atenção da CEO, use a ferramenta notificar. Se não houver nada relevante, não notifique.`, { origem: "automacao", permitidas: perms, automacao: a.id });
      }
    }
  } catch (e) { status = "erro"; saida = e.message; }
  db.prepare("UPDATE automation_runs SET status=?, saida=?, fim=? WHERE id=?").run(status, String(saida).slice(0, 8000), now(), runId);
  const falhas = status === "erro" ? a.falhas_seguidas + 1 : 0;
  const ag = parseJSON(a.agenda, {});
  const prox = ag.tipo === "unica" ? 0 : nextRun(ag);
  const ativa = falhas >= 3 || (ag.tipo === "unica") ? 0 : a.ativa;
  db.prepare("UPDATE automations SET ultima=?, ultimo_status=?, falhas_seguidas=?, proxima=?, ativa=? WHERE id=?").run(now(), status, falhas, prox, ativa, a.id);
  if (status === "erro") notify(falhas >= 3 ? "Automação pausada" : "Automação falhou", `${a.nome}: ${String(saida).slice(0, 140)}${falhas >= 3 ? " (3 falhas seguidas, pausei)" : ""}`, { tipo: "erro", chave: "auto:" + a.id + ":" + falhas });
  bus.emit("automation", { id: a.id, status });
  emExecucao.delete(a.id);
  return { status, saida };
}

export function startScheduler() {
  const tick = () => {
    if (emergencyActive()) return;
    const devidas = db.prepare("SELECT * FROM automations WHERE ativa=1 AND proxima>0 AND proxima<=?").all(now());
    for (const a of devidas) runAutomation(a, a.proxima < now() - 5 * 60e3 ? "execução atrasada (PC estava desligado ou ocupado)" : "agenda");
  };
  setInterval(tick, 30000).unref();
  setTimeout(tick, 10000);
}
