// ============================================================
// Teste automatizado: detector de falta de progresso, troca de
// executor e proteção contra conflito de arquivos entre tarefas.
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca nos dados reais.
// Uso: node scripts/teste-sem-progresso.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-prog-"));
process.env.GESTOR_DATA_DIR = tmp;
process.env.GESTOR_SEM_MONITOR = "1";
process.env.GESTOR_SEM_PROGRESSO_MIN = "0.05"; // 3 s (usado no caso do detector)

const {
  createTask, getTask, cancelTask, checkpoint, listCheckpoints, taskEvents,
  verificarSemProgresso, proximoExecutor, arquivosEmConflito,
} = await import("../gestor/tasks.js");
const { db } = await import("../gestor/db.js");

const casos = [];
const caso = (nome, fn) => casos.push({ nome, fn });
const espera = ms => new Promise(r => setTimeout(r, ms));
const temEvento = (id, tipo) => taskEvents(id, 100).some(e => e.tipo === tipo);
const chkPorEstado = (id, estado) => listCheckpoints(id).filter(c => c.estado === estado);
const esperaExecutando = async (id, maxMs = 15000) => {
  for (let i = 0; i < maxMs / 500 && getTask(id)?.estado !== "executando"; i++) await espera(500);
  return getTask(id)?.estado === "executando";
};
// objetivos únicos: createTask trata mesmo executor+dir+objetivo como tarefa duplicada
let seq = 0;
const dormir = s => `Start-Sleep -Seconds ${s} # caso${++seq}`;

// (a) detector: powershell Start-Sleep sem saída → interrompido e devolvido à fila
caso("verificarSemProgresso retoma tarefa parada", async () => {
  process.env.GESTOR_SEM_PROGRESSO_MIN = "120"; // durante os esperados, o pump não pode interferir
  const t = createTask({ executor: "powershell", titulo: "semprogresso", objetivo: dormir(120) });
  if (!(await esperaExecutando(t.id))) throw new Error(`não ficou executando, está '${getTask(t.id)?.estado}'`);
  await espera(5000); // tarefa sem nenhuma atividade há mais de 3 s
  process.env.GESTOR_SEM_PROGRESSO_MIN = "0.05"; // limiar do detector: 3 s
  const afetadas = verificarSemProgresso();
  if (!afetadas.includes(t.id)) throw new Error("id da tarefa não veio na lista: " + JSON.stringify(afetadas));
  await espera(500);
  const atual = getTask(t.id);
  const reiniciada = atual.tentativas > 1 && ["enviada", "executando"].includes(atual.estado);
  if (atual.estado !== "fila" && !reiniciada) throw new Error(`esperava 'fila' (ou reiniciada), está '${atual.estado}'`);
  if (!chkPorEstado(t.id, "sem_progresso").length) throw new Error("sem checkpoint de estado 'sem_progresso'");
  if (!temEvento(t.id, "sem_progresso")) throw new Error("sem evento 'sem_progresso'");
  cancelTask(t.id, "teste"); // não deixa o Start-Sleep voltar a rodar
  process.env.GESTOR_SEM_PROGRESSO_MIN = "120";
  return "executando → fila/reiniciada, checkpoint e evento registrados";
});

// (b1) claude_gratis com 2 checkpoints sem_progresso → codex
caso("proximoExecutor: 2× sem progresso troca para codex", () => {
  const t = createTask({ executor: "claude_gratis", titulo: "b1", objetivo: "fazer algo lento b1" });
  checkpoint(t.id, "sem progresso há 12 min", "sem_progresso");
  checkpoint(t.id, "sem progresso há 12 min de novo", "sem_progresso");
  if (proximoExecutor(getTask(t.id)) !== "codex") throw new Error("esperava 'codex', veio '" + proximoExecutor(getTask(t.id)) + "'");
  cancelTask(t.id, "teste");
  return "claude_gratis com 2× sem_progresso → codex";
});

// (b2) objetivo com [sem_fallback] → não troca
caso("proximoExecutor: [sem_fallback] mantém claude_gratis", () => {
  const t = createTask({ executor: "claude_gratis", titulo: "b2", objetivo: "fazer algo b2 [sem_fallback]" });
  checkpoint(t.id, "sp1", "sem_progresso");
  checkpoint(t.id, "sp2", "sem_progresso");
  if (proximoExecutor(getTask(t.id)) !== "claude_gratis") throw new Error("esperava 'claude_gratis'");
  cancelTask(t.id, "teste");
  return "[sem_fallback] impede a troca";
});

// (b3) só 1 checkpoint sem_progresso → não troca
caso("proximoExecutor: 1× sem progresso mantém executor", () => {
  const t = createTask({ executor: "claude_gratis", titulo: "b3", objetivo: "fazer algo b3" });
  checkpoint(t.id, "sp1", "sem_progresso");
  if (proximoExecutor(getTask(t.id)) !== "claude_gratis") throw new Error("esperava 'claude_gratis'");
  cancelTask(t.id, "teste");
  return "1× sem_progresso ainda não troca";
});

// (c1) conflito: gestor/x.js vs ./Gestor/X.js → conflito detectado
caso("arquivosEmConflito: normalização detecta mesmo arquivo", async () => {
  const a = createTask({ executor: "powershell", titulo: "c1a", objetivo: dormir(120), arquivos: ["gestor/x.js"] });
  if (!(await esperaExecutando(a.id))) throw new Error("primeira não ficou executando: '" + getTask(a.id)?.estado + "'");
  const b = createTask({ executor: "powershell", titulo: "c1b", objetivo: dormir(120), arquivos: ["./Gestor/X.js"] });
  const conflitos = arquivosEmConflito(getTask(b.id));
  if (JSON.stringify(conflitos) !== JSON.stringify(["gestor/x.js"])) throw new Error("esperava ['gestor/x.js'], veio " + JSON.stringify(conflitos));
  // terceira tarefa com arquivos diferentes → sem conflito
  const c = createTask({ executor: "powershell", titulo: "c1c", objetivo: dormir(120), arquivos: ["gestor/y.js"] });
  const sem = arquivosEmConflito(getTask(c.id));
  if (JSON.stringify(sem) !== JSON.stringify([])) throw new Error("esperava [], veio " + JSON.stringify(sem));
  for (const id of [a.id, b.id, c.id]) cancelTask(id, "teste");
  return "'./Gestor/X.js' colide com 'gestor/x.js'; arquivo diferente não colide";
});

// (c2) pump não inicia tarefa em conflito (fica na fila com progresso/aguardando_conflito)
caso("pump segura tarefa com conflito de arquivos", async () => {
  const a = createTask({ executor: "powershell", titulo: "c2a", objetivo: dormir(90), arquivos: ["gestor/conf.js"] });
  // até 20 s: slots de powershell cancelados no caso anterior podem demorar até 1 pump (15 s) para liberar
  if (!(await esperaExecutando(a.id, 20000))) throw new Error("primeira não ficou executando: '" + getTask(a.id)?.estado + "'");
  const b = createTask({ executor: "powershell", titulo: "c2b", objetivo: dormir(90), arquivos: ["./Gestor/Conf.js"] });
  await espera(2000); // dá tempo de um pump rodar
  const tb = getTask(b.id);
  if (tb.estado !== "fila") throw new Error(`tarefa em conflito não deveria sair da fila, está '${tb.estado}'`);
  if (!temEvento(b.id, "aguardando_conflito")) throw new Error("sem evento 'aguardando_conflito'");
  if (!/aguardando arquivos em uso por outra tarefa/.test(tb.progresso || "")) throw new Error("progresso sem aviso de conflito: " + tb.progresso);
  for (const id of [a.id, b.id]) cancelTask(id, "teste");
  return "tarefa em conflito continua na fila, com evento e progresso registrados";
});

let falhas = 0;
for (const c of casos) {
  try { const r = await c.fn(); console.log("PASSOU " + c.nome + (r ? " — " + r : "")); }
  catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
}

// limpeza: cancela tudo e fecha o banco temporário
try {
  for (const t of db.prepare("SELECT id FROM tasks").all()) try { cancelTask(t.id, "fim do teste"); } catch {}
  db.close();
} catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
