// ============================================================
// Teste automatizado: troca de modelo do executor claude_gratis.
// NÃO chama nenhuma LLM: só stubs da lista de modelos e banco temporário.
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca nos dados reais.
// Uso: node scripts/teste-modelos-unit.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-modelos-"));
process.env.GESTOR_DATA_DIR = tmp;
process.env.GESTOR_SEM_MONITOR = "1";
// lista de modelos determinística: não consulta o OmniRoute real
process.env.GESTOR_MODELOS_GRATIS = "gratis,gemini/gemini-3.5-flash,nvidia/z-ai/glm-5.3-flash";

const { modelosGratis, proximoModelo, resetarCacheModelos } = await import("../gestor/modelos.js");
const { createTask, getTask, cancelTask, checkpoint, listCheckpoints, taskEvents, forcarTrocaModelo } = await import("../gestor/tasks.js");
const { db } = await import("../gestor/db.js");

const casos = [];
const caso = (nome, fn) => casos.push({ nome, fn });

const COMBO = {
  data: [{
    name: "gratis",
    models: [
      { model: "gemini/gemini-3.5-flash" },
      { model: "nvidia/z-ai/glm-5.3-flash" },
      { model: "nvidia/minimaxai/minimax-m3.1-flash" },
      { model: "gemini/gemini-3.1-flash-lite" },
    ],
  }],
};

// (a) proximoModelo: circular, sempre diferente do atual
caso("proximoModelo avança circularmente", () => {
  const lista = ["gratis", "a", "b", "c"];
  if (proximoModelo("gratis", lista) !== "a") throw new Error("esperava 'a', veio " + proximoModelo("gratis", lista));
  if (proximoModelo("a", lista) !== "b") throw new Error("esperava 'b'");
  if (proximoModelo("b", lista) !== "c") throw new Error("esperava 'c'");
  if (proximoModelo("c", lista) !== "gratis") throw new Error("circular: esperava 'gratis', veio " + proximoModelo("c", lista));
  // modelo desconhecido → primeiro da lista
  if (proximoModelo("inexistente", lista) !== "gratis") throw new Error("modelo desconhecido deveria voltar ao primeiro");
  // lista de 1 só → devolve o próprio
  if (proximoModelo("gratis", ["gratis"]) !== "gratis") throw new Error("lista única deveria devolver o mesmo");
  // lista vazia → devolve o atual
  if (proximoModelo("gratis", []) !== "gratis") throw new Error("lista vazia deveria devolver o atual");
  return "circular em 4 modelos + casos limite";
});

// (b) modelosGratis: lê o combo "gratis" (stub) e começa pelo alias "gratis"
caso("modelosGratis monta a lista a partir do combo", async () => {
  resetarCacheModelos();
  delete process.env.GESTOR_MODELOS_GRATIS;
  let chamadas = 0;
  const fetchStub = async () => { chamadas++; return { ok: true, status: 200, json: async () => COMBO }; };
  const lista = await modelosGratis({ fetchImpl: fetchStub });
  if (lista[0] !== "gratis") throw new Error("esperava 'gratis' primeiro, veio " + lista[0]);
  if (lista.length !== 5) throw new Error("esperava 5 modelos (gratis + 4), veio " + lista.length);
  if (!lista.includes("gemini/gemini-3.5-flash")) throw new Error("faltou modelo do combo");
  return "5 modelos: gratis + 4 do combo";
});

// (c) cache de 5 minutos: segunda chamada não consulta de novo
caso("modelosGratis usa cache de 5 minutos", async () => {
  resetarCacheModelos();
  delete process.env.GESTOR_MODELOS_GRATIS;
  let chamadas = 0;
  const fetchStub = async () => { chamadas++; return { ok: true, status: 200, json: async () => COMBO }; };
  const l1 = await modelosGratis({ fetchImpl: fetchStub });
  const l2 = await modelosGratis({ fetchImpl: fetchStub });
  const l3 = await modelosGratis({ fetchImpl: fetchStub });
  if (chamadas !== 1) throw new Error(`esperava 1 consulta (cache), veio ${chamadas}`);
  if (JSON.stringify(l1) !== JSON.stringify(l2) || JSON.stringify(l2) !== JSON.stringify(l3)) throw new Error("cache devolveu listas diferentes");
  resetarCacheModelos();
  return "3 chamadas → 1 consulta HTTP";
});

// (d) fallback: se a consulta falhar, devolve ["gratis"]
caso("modelosGratis faz fallback para [gratis] quando a consulta falha", async () => {
  resetarCacheModelos();
  delete process.env.GESTOR_MODELOS_GRATIS;
  const fetchQuebrado = async () => { throw new Error("conexão recusada"); };
  const lista = await modelosGratis({ fetchImpl: fetchQuebrado });
  if (JSON.stringify(lista) !== JSON.stringify(["gratis"])) throw new Error("esperava ['gratis'], veio " + JSON.stringify(lista));
  // resposta HTTP não-OK também é fallback
  resetarCacheModelos();
  const httpErro = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const lista2 = await modelosGratis({ fetchImpl: httpErro });
  if (JSON.stringify(lista2) !== JSON.stringify(["gratis"])) throw new Error("HTTP 503 deveria dar fallback, veio " + JSON.stringify(lista2));
  resetarCacheModelos();
  return "erro de rede e HTTP 503 → ['gratis']";
});

// (e) env GESTOR_MODELOS_GRATIS tem prioridade e não consulta a API
caso("modelosGratis respeita GESTOR_MODELOS_GRATIS", async () => {
  resetarCacheModelos();
  process.env.GESTOR_MODELOS_GRATIS = "gratis, gemini/x , nvidia/y";
  let chamadas = 0;
  const fetchStub = async () => { chamadas++; return { ok: true, status: 200, json: async () => COMBO }; };
  const lista = await modelosGratis({ fetchImpl: fetchStub });
  if (JSON.stringify(lista) !== JSON.stringify(["gratis", "gemini/x", "nvidia/y"])) throw new Error("lista do env errada: " + JSON.stringify(lista));
  if (chamadas !== 0) throw new Error("não deveria consultar a API quando o env está definido");
  delete process.env.GESTOR_MODELOS_GRATIS;
  resetarCacheModelos();
  return "3 modelos do env, 0 consultas HTTP";
});

// (f) forcarTrocaModelo: grava troca_modelo com de != para e preserva checkpoints
caso("forcarTrocaModelo troca o modelo e preserva checkpoints", async () => {
  process.env.GESTOR_MODELOS_GRATIS = "gratis,gemini/gemini-3.5-flash,nvidia/z-ai/glm-5.3-flash";
  resetarCacheModelos();
  const t = createTask({ executor: "claude_gratis", titulo: "troca", objetivo: "tarefa de teste da troca de modelo" });
  checkpoint(t.id, "etapa 1 concluída");
  checkpoint(t.id, "etapa 2 concluída");
  const chkAntes = listCheckpoints(t.id).length;

  const r = await forcarTrocaModelo(t.id, "teste unitário");
  if (r.de === r.para) throw new Error(`troca não mudou o modelo: ${r.de} → ${r.para}`);
  if (r.de !== "gratis") throw new Error("esperava sair de 'gratis', veio " + r.de);
  const atual = getTask(t.id);
  if (atual.modelo !== r.para) throw new Error(`coluna modelo não atualizada: ${atual.modelo} != ${r.para}`);
  // checkpoints preservados
  const chkDepois = listCheckpoints(t.id);
  if (chkDepois.length !== chkAntes) throw new Error(`checkpoints perdidos: ${chkAntes} → ${chkDepois.length}`);
  if (!chkDepois.some(c => c.etapa === "etapa 1 concluída") || !chkDepois.some(c => c.etapa === "etapa 2 concluída")) throw new Error("etapas de checkpoint sumiram");
  // evento troca_modelo com JSON {de, para, motivo}
  const evs = taskEvents(t.id, 50).filter(e => e.tipo === "troca_modelo");
  if (!evs.length) throw new Error("sem evento 'troca_modelo'");
  let dados = null;
  for (const e of evs) { try { const j = JSON.parse(e.texto); if (j.de && j.para && j.motivo) { dados = j; break; } } catch {} }
  if (!dados) throw new Error("evento 'troca_modelo' não tem JSON {de, para, motivo}: " + JSON.stringify(evs.map(e => e.texto)));
  if (dados.de === dados.para) throw new Error("de == para no evento troca_modelo");
  if (dados.de !== "gratis" || dados.para !== r.para) throw new Error("evento com modelos errados: " + JSON.stringify(dados));
  // evidência estruturada também registra a troca
  const evd = JSON.parse(getTask(t.id).evidencias || "{}");
  if (!evd.troca_modelo || evd.troca_modelo.de === evd.troca_modelo.para) throw new Error("evidencias.troca_modelo errada: " + JSON.stringify(evd.troca_modelo));
  cancelTask(t.id, "teste");
  return `${dados.de} → ${dados.para}; ${chkDepois.length} checkpoints preservados`;
});

// (g) duas trocas seguidas avançam na lista (gratis → 2º → 3º)
caso("forcarTrocaModelo avança na lista a cada chamada", async () => {
  process.env.GESTOR_MODELOS_GRATIS = "gratis,gemini/gemini-3.5-flash,nvidia/z-ai/glm-5.3-flash";
  resetarCacheModelos();
  const t = createTask({ executor: "claude_gratis", titulo: "troca2", objetivo: "tarefa de teste da troca dupla" });
  const r1 = await forcarTrocaModelo(t.id, "primeira troca");
  const r2 = await forcarTrocaModelo(t.id, "segunda troca");
  if (r1.de !== "gratis" || r1.para !== "gemini/gemini-3.5-flash") throw new Error("1ª troca errada: " + JSON.stringify(r1));
  if (r2.de !== r1.para || r2.para !== "nvidia/z-ai/glm-5.3-flash") throw new Error("2ª troca errada: " + JSON.stringify(r2));
  cancelTask(t.id, "teste");
  return "gratis → gemini → nvidia";
});

// (h) a coluna modelo existe e é usada pelo executor claude_gratis
caso("tarefas claude_gratis registram o modelo", () => {
  const cols = db.prepare("PRAGMA table_info(tasks)").all().map(c => c.name);
  if (!cols.includes("modelo")) throw new Error("coluna 'modelo' ausente em tasks");
  const t = createTask({ executor: "claude_gratis", titulo: "modelo", objetivo: "tarefa com modelo explícito" });
  const atual = getTask(t.id);
  if (!atual.modelo) throw new Error("coluna modelo vazia na criação");
  if (atual.modelo !== "gratis") throw new Error("modelo inicial deveria ser 'gratis', veio " + atual.modelo);
  cancelTask(t.id, "teste");
  return "coluna modelo presente, valor inicial 'gratis'";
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
