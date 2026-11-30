// ============================================================
// Teste automatizado do monitor de eventos operacionais (P2-MONITOR-NOTIF).
// Cobre: tarefa powershell 'exit 0' → notificações iniciada+concluída;
// 'exit 1' → falhou; limite de modelo → "Modelo no limite"; OmniRoute fora
// (porta errada via env) → 1 aviso e, ao voltar, 1 aviso de recuperação;
// nenhum aviso duplicado (deduplicação de 10 min).
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca nos
// dados reais. Uso: node scripts/teste-notificacoes.mjs
// Grava evidência em evidencias/resultado-notificacoes.json
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-notif-"));
process.env.GESTOR_SEM_MONITOR = "1";
// OmniRoute "fora": porta errada — o teste de serviço tenta conectar e falha
process.env.OMNIROUTE_PORTA = "1";

const { db, now } = await import("../gestor/db.js");
const { createTask } = await import("../gestor/tasks.js");
const { iniciarMonitorEventos, checarServicos, listarEventosOperacionais, estadoOperacional } = await import("../gestor/monitor-eventos.js");

const notificacoes = () => db.prepare("SELECT titulo, texto, tipo, chave, criado FROM notifications ORDER BY id").all();
const espera = ms => new Promise(r => setTimeout(r, ms));

// aguarda até que a condição seja verdadeira ou estoure o tempo
async function ate(cond, ms = 90000, passo = 1000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { if (cond()) return true; await espera(passo); }
  return cond();
}

const casos = [];
let falhas = 0;
const caso = (nome, fn) => casos.push({ nome, fn });
const conteudo = () => notificacoes().map(n => `${n.titulo} :: ${n.texto}`).join(" || ");

// ---------- 1) tarefa powershell exit 0 → iniciada + concluída ----------
caso("tarefa powershell 'exit 0' gera notificações iniciada + concluída", async () => {
  const antes = notificacoes().length;
  const t = createTask({ executor: "powershell", objetivo: "powershell -Command \"exit 0\"", titulo: "Teste exit 0", max_tentativas: 1 });
  const ok = await ate(() => notificacoes().some(n => /Tarefa concluída/i.test(n.titulo)) && notificacoes().some(n => /Tarefa iniciada/i.test(n.texto + n.titulo) && n.criado >= (notificacoes()[antes]?.criado || 0)), 90000);
  const ns = notificacoes().slice(antes);
  if (!ns.some(n => /Tarefa concluída/i.test(n.titulo))) throw new Error("não notificou a conclusão. Notificações: " + conteudo());
  if (!ns.some(n => n.titulo === "Tarefa iniciada" || /Tarefa iniciada/i.test(n.titulo))) throw new Error("não notificou o início. Notificações: " + conteudo());
  return `notificações geradas: ${ns.map(n => n.titulo).join(", ")}`;
});

// ---------- 2) tarefa powershell exit 1 → falhou ----------
caso("tarefa powershell 'exit 1' gera notificação de falha", async () => {
  const antes = notificacoes().length;
  const t = createTask({ executor: "powershell", objetivo: "powershell -Command \"exit 1\"", titulo: "Teste exit 1", max_tentativas: 1 });
  await ate(() => notificacoes().slice(antes).some(n => /Tarefa com problema|falhou|Falhou/i.test(n.titulo + " " + n.texto)), 90000);
  const ns = notificacoes().slice(antes);
  if (!ns.some(n => /Tarefa com problema|Falhou|falhou/i.test(n.titulo + " " + n.texto))) throw new Error("não notificou a falha. Notificações: " + conteudo());
  return `notificações geradas: ${ns.map(n => n.titulo).join(", ")}`;
});

// ---------- 3) limite do modelo → "Modelo no limite" ----------
caso("evento de limite de modelo gera 'Modelo no limite'", async () => {
  const { aguardarModelo } = await import("../gestor/tasks.js");
  const t = createTask({ executor: "claude_gratis", objetivo: "teste limite (nunca executa)", titulo: "Teste limite de modelo", max_tentativas: 1 });
  // põe a tarefa num estado em que aguardarModelo aceita operar
  db.prepare("UPDATE tasks SET estado='enviada', tentativas=1 WHERE id=?").run(t.id);
  aguardarModelo(t.id, "usage limit reached (simulado)");
  await ate(() => notificacoes().some(n => /Modelo no limite/i.test(n.titulo)), 15000);
  const n = notificacoes().find(n => /Modelo no limite/i.test(n.titulo));
  if (!n) throw new Error("não notificou o limite. Notificações: " + conteudo());
  if (!/Teste limite de modelo/.test(n.texto)) throw new Error("notificação de limite sem o título da tarefa: " + n.texto);
  // repetir o MESMO evento dentro dos 10 min não gera nova notificação
  const qtd = notificacoes().length;
  aguardarModelo(t.id, "usage limit reached (simulado de novo)");
  await espera(2000);
  const repetidas = notificacoes().filter(x => /Modelo no limite/i.test(x.titulo)).length;
  if (repetidas !== 1) throw new Error(`esperava 1 notificação de limite, há ${repetidas}`);
  return `1 notificação de limite, repetição suprimida (total ${qtd} notificações)`;
});

// ---------- 4) OmniRoute fora → 1 aviso; de volta → 1 recuperação ----------
caso("OmniRoute fora (porta errada) gera 1 aviso e, ao voltar, 1 recuperação", async () => {
  const antes = notificacoes().length;
  // estado inicial: ainda não observado → a 1ª checagem registra sem notificar;
  // a 2ª (estado igual ao inicial falho) também não notifica; a mudança vem depois.
  // Para o teste: 1ª checagem falha (estado inicial), forçamos o "antes ok" para gerar a mudança.
  const { estadoServicos } = await import("../gestor/monitor-eventos.js");
  estadoServicos.set("OmniRoute", { ok: true, detalhe: "antes ok", desde: now() }); // simula serviço saudável antes
  let r = await checarServicos(); // OmniRoute na porta 1 → falha → mudança ok→falha
  if (r.OmniRoute.ok !== false) throw new Error("checagem deveria falhar com a porta errada: " + JSON.stringify(r.OmniRoute));
  await ate(() => notificacoes().slice(antes).some(n => /Serviço fora do ar: OmniRoute/i.test(n.titulo)), 10000);
  const fora = notificacoes().filter(n => /Serviço fora do ar: OmniRoute/i.test(n.titulo));
  if (fora.length !== 1) throw new Error(`esperava 1 aviso de OmniRoute fora, há ${fora.length}`);
  // checagens repetidas com o serviço fora NÃO geram novos avisos
  await checarServicos(); await checarServicos();
  const fora2 = notificacoes().filter(n => /Serviço fora do ar: OmniRoute/i.test(n.titulo));
  if (fora2.length !== 1) throw new Error(`aviso duplicado: ${fora2.length}`);
  // OmniRoute volta: aponta para a porta real do OmniRoute (ou nenhuma, se não estiver rodando neste teste)
  delete process.env.OMNIROUTE_PORTA;
  const voltou = await checarServicos();
  await ate(() => notificacoes().some(n => /Serviço recuperado: OmniRoute/i.test(n.titulo)), 10000);
  const rec = notificacoes().filter(n => /Serviço recuperado: OmniRoute/i.test(n.titulo));
  if (rec.length !== 1) throw new Error(`esperava 1 aviso de recuperação, há ${rec.length} (estado: ${JSON.stringify(voltou.OmniRoute)})`);
  return "1 aviso de queda + 1 de recuperação, sem duplicatas";
});

// ---------- 5) deduplicação de tarefas repetidas ----------
caso("mesmo evento de tarefa não notifica duas vezes em 10 min", async () => {
  const { bus } = await import("../gestor/permissions.js");
  const antes = notificacoes().filter(n => /Tarefa iniciada/i.test(n.titulo)).length;
  bus.emit("task", { id: "t_dup_teste", tipo: "criada", texto: "tarefa duplicada de teste" });
  await espera(500);
  bus.emit("task", { id: "t_dup_teste", tipo: "criada", texto: "tarefa duplicada de teste" });
  await espera(1500);
  const depois = notificacoes().filter(n => /Tarefa iniciada/i.test(n.titulo)).length;
  if (depois !== antes + 1) throw new Error(`esperava +1 notificação de início, foram ${depois - antes}`);
  return "2º evento idêntico em 10 min foi suprimido";
});

// ---------- 6) rota/estado: eventos registrados e estadoOperacional ----------
caso("estadoOperacional e registro de eventos funcionam", async () => {
  const st = estadoOperacional();
  if (!st.agentes || st.agentes.length !== 3) throw new Error("estadoOperacional não devolveu os 3 agentes: " + JSON.stringify(st.agentes));
  if (!st.servicos || !("OmniRoute" in st.servicos)) throw new Error("estadoOperacional não devolve os serviços");
  const evs = listarEventosOperacionais(100);
  if (!evs.length) throw new Error("nenhum evento registrado");
  if (!evs.some(e => e.tipo === "tarefa")) throw new Error("nenhum evento de tarefa no registro");
  return `${evs.length} eventos registrados; agentes: ${st.agentes.map(a => a.agente).join(", ")}`;
});

// ---------- execução ----------
iniciarMonitorEventos();

let okTotal = 0;
for (const c of casos) {
  try { const r = await c.fn(); okTotal++; console.log("PASSOU " + c.nome + (r ? " — " + r : "")); }
  catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
}

// ---------- evidência ----------
const evidencia = {
  teste: "P2-MONITOR-NOTIF",
  quando: new Date().toISOString(),
  casos: casos.map(c => c.nome),
  resultado: falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM",
  notificacoes: notificacoes(),
  eventosOperacionais: listarEventosOperacionais(100),
  estadoAgora: estadoOperacional(),
};
try { fs.mkdirSync(path.join(RAIZ, "evidencias"), { recursive: true }); } catch {}
fs.writeFileSync(path.join(RAIZ, "evidencias", "resultado-notificacoes.json"), JSON.stringify(evidencia, null, 2));

try { db.close(); } catch {}
try { fs.rmSync(process.env.GESTOR_DATA_DIR, { recursive: true, force: true }); } catch {}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
console.log("Evidência: evidencias/resultado-notificacoes.json");
process.exit(falhas ? 1 : 0);
