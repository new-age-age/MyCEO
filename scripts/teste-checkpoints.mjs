// ============================================================
// Teste automatizado: checkpoints, briefing e interrupção de tarefas.
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca nos dados reais.
// Uso: node scripts/teste-checkpoints.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-chk-"));
process.env.GESTOR_DATA_DIR = tmp;
process.env.GESTOR_SEM_MONITOR = "1";

const { checkpoint, listCheckpoints, createTask, buildPrompt, getTask, interromperTarefa, cancelTask } = await import("../gestor/tasks.js");

const casos = [];
const caso = (nome, fn) => casos.push({ nome, fn });
const espera = ms => new Promise(r => setTimeout(r, ms));

// (a) checkpoint/listCheckpoints gravam e listam
caso("checkpoint gravar/listar", () => {
  const t = createTask({ executor: "powershell", titulo: "t1", objetivo: "teste checkpoint base" });
  checkpoint(t.id, "etapa A", "ok", "dados A");
  checkpoint(t.id, "etapa B", "interrompida");
  checkpoint(t.id, "etapa A", "ok", "tentativa duplicada");
  const l = listCheckpoints(t.id);
  if (l.length !== 2) throw new Error(`esperava 2 checkpoints, veio ${l.length}`);
  if (l[0].etapa !== "etapa A" || l[1].etapa !== "etapa B") throw new Error("ordem/payload errado: " + JSON.stringify(l.map(c => c.etapa)));
  if (l[1].estado !== "interrompida") throw new Error("estado do checkpoint não gravado");
  return "2 checkpoints em ordem crescente, duplicado ignorado";
});

// (b) briefing no createTask e buildPrompt
caso("briefing no createTask/buildPrompt", () => {
  const t = createTask({
    executor: "claude", titulo: "t2", objetivo: "teste briefing", diretorio: "",
    arquivos: ["gestor/db.js", "gestor/tasks.js"], restricoes: "não mexer em X",
    instrucoes: ["faça A", "faça B"], testes: "node teste.mjs", resultado_esperado: "testes passando",
  });
  if (!t.briefing) throw new Error("briefing não gravado");
  const b = JSON.parse(t.briefing);
  if (b.testes !== "node teste.mjs" || !Array.isArray(b.instrucoes) || b.instrucoes.length !== 2) throw new Error("JSON do briefing errado: " + t.briefing);
  const p = buildPrompt(getTask(t.id));
  if (!p.includes("TESTES OBRIGATÓRIOS")) throw new Error("falta seção TESTES OBRIGATÓRIOS");
  for (const s of ["ARQUIVOS", "RESTRIÇÕES", "INSTRUÇÕES", "RESULTADO ESPERADO"]) if (!p.includes(s)) throw new Error("falta seção " + s);
  if (!p.includes("CHECKPOINT:")) throw new Error("prompt não pede linhas CHECKPOINT");
  // seção de checkpoints já concluídos
  checkpoint(t.id, "leitura concluída");
  const p2 = buildPrompt(getTask(t.id));
  if (!p2.includes("CHECKPOINTS JÁ CONCLUÍDOS") || !p2.includes("leitura concluída")) throw new Error("falta lista de checkpoints já concluídos");
  return "briefing gravado como JSON e prompt contém as seções";
});

// (c) duplicada devolve duplicada:true
caso("duplicação devolve duplicada:true", () => {
  const d = createTask({ executor: "powershell", titulo: "t1", objetivo: "Teste Checkpoint Base" });
  if (!d.duplicada) throw new Error("esperava duplicada:true");
  return "ok (id=" + d.id + ")";
});

// (d) interromperTarefa: powershell Start-Sleep 60 → 'fila' com checkpoint 'interrompida'
caso("interromperTarefa retoma do checkpoint", async () => {
  const t = createTask({ executor: "powershell", titulo: "t4", objetivo: "Start-Sleep 60" });
  await espera(4000); // dá tempo de entrar em execução
  let atual = getTask(t.id);
  if (atual.estado !== "executando") throw new Error(`esperava 'executando', está '${atual.estado}'`);
  const r = interromperTarefa(t.id, "teste");
  await espera(500);
  atual = getTask(t.id);
  // 'fila' OU já reiniciada pelo pump (a fila retoma na hora)
  const reiniciada = atual.tentativas > 1 && ["enviada", "executando"].includes(atual.estado);
  if (atual.estado !== "fila" && !reiniciada) throw new Error(`esperava 'fila' (ou reiniciada) após interromper, está '${atual.estado}'`);
  if (atual.estado === "fila" && !/retomando do último checkpoint/.test(atual.progresso || "")) throw new Error("progresso sem 'retomando do último checkpoint': " + atual.progresso);
  const chk = listCheckpoints(t.id).filter(c => c.estado === "interrompida");
  if (!chk.length) throw new Error("sem checkpoint de estado 'interrompida'");
  cancelTask(t.id, "teste"); // não deixa o Start-Sleep voltar a rodar
  return "executando → fila, checkpoint 'interrompida' registrado";
});

let falhas = 0;
for (const c of casos) {
  try { const r = await c.fn(); console.log("PASSOU " + c.nome + (r ? " — " + r : "")); }
  catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
}

// limpeza: cancela tudo e fecha o banco temporário
try {
  const db = (await import("../gestor/db.js")).db;
  for (const t of db.prepare("SELECT id FROM tasks").all()) try { cancelTask(t.id, "fim do teste"); } catch {}
  db.close();
} catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
