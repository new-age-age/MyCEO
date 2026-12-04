// Teste das capacidades de projeto do Gestor (05/12/2026):
//  - etapas do plano com projeto/diretorio/agente, passados à tarefa
//  - ferramentas plano_etapa / plano_listar (criação, atualização parcial, só estado)
//  - prompt do executor traz o perfil/memória do agente e o comando de verificação
// Banco temporário (GESTOR_DATA_DIR), sem monitor: NUNCA toca a produção.
// Uso: node scripts/teste-projetos.mjs
import fs from "fs";
import os from "os";
import path from "path";

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-proj-"));
process.env.GESTOR_SEM_MONITOR = "1";
const { obterEtapa, tickPlano } = await import("../gestor/plano.js");
const { execTool } = await import("../gestor/tools.js");
const { buildPrompt, perfilAgente } = await import("../gestor/tasks.js");

const proj = fs.mkdtempSync(path.join(os.tmpdir(), "jays-proj-dir-"));
fs.mkdirSync(path.join(proj, "agentes", "memoria"), { recursive: true });
fs.writeFileSync(path.join(proj, "agentes", "quant.md"), "# Agente quant\nEspecialidade: estatística de backtest. Indicador: IC 95%.");
fs.writeFileSync(path.join(proj, "agentes", "memoria", "quant.md"), "2026-12-05 aprendizado: deduplicar sinais autocorrelacionados.");

let falhas = 0;
const caso = async (nome, f) => {
  try { const r = await f(); console.log("PASSOU", nome, "—", r); }
  catch (e) { falhas++; console.log("FALHOU", nome, "—", e.message); }
};
const ok = (c, m) => { if (!c) throw new Error(m); };
const ctx = { aprovado: true, origem: "teste" };

await caso("plano_etapa cria etapa com projeto/diretorio/agente", async () => {
  const r = await execTool("plano_etapa", { codigo: "TB-A", titulo: "dados", projeto: "Trading", diretorio: proj, agente: "quant", objetivo: "baixar dados", criterio: "arquivo existe", verificacao: "Test-Path dados.txt" }, ctx);
  const e = obterEtapa("TB-A");
  ok(e && e.projeto === "Trading" && e.diretorio === proj && e.agente === "quant" && e.tipo === "tarefa", "campos: " + JSON.stringify(e) + " / " + r.conteudo);
  return r.conteudo.slice(0, 90);
});

await caso("atualização parcial preserva campos já definidos", async () => {
  await execTool("plano_etapa", { codigo: "TB-A", prioridade: 10 }, ctx);
  const e = obterEtapa("TB-A");
  ok(e.objetivo === "baixar dados" && e.agente === "quant" && e.verificacao === "Test-Path dados.txt" && e.prioridade === 10, JSON.stringify(e));
  return "objetivo/agente/verificação mantidos, prioridade 10";
});

await caso("dependência e só-estado", async () => {
  await execTool("plano_etapa", { codigo: "TB-B", titulo: "backtest", projeto: "Trading", diretorio: proj, objetivo: "rodar backtest", depende: "TB-A" }, ctx);
  ok(JSON.parse(obterEtapa("TB-B").depende)[0] === "TB-A", "depende não gravado");
  const r = await execTool("plano_etapa", { codigo: "TB-B", estado: "bloqueada" }, ctx);
  ok(obterEtapa("TB-B").estado === "bloqueada" && obterEtapa("TB-B").objetivo === "rodar backtest", r.conteudo);
  await execTool("plano_etapa", { codigo: "TB-B", estado: "pendente" }, ctx);
  return "TB-B depende de TB-A; bloqueada e devolvida a pendente sem perder objetivo";
});

await caso("tipo autodev recusado pela ferramenta; diretório inexistente recusado", async () => {
  const r1 = await execTool("plano_etapa", { codigo: "X1", tipo: "autodev", objetivo: "x" }, ctx);
  const r2 = await execTool("plano_etapa", { codigo: "X2", objetivo: "x", diretorio: path.join(proj, "nao-existe") }, ctx);
  ok(/tipo inválido/.test(r1.conteudo) && !obterEtapa("X1"), r1.conteudo);
  ok(/não existe/.test(r2.conteudo) && !obterEtapa("X2"), r2.conteudo);
  return "ambos recusados, nada gravado";
});

await caso("tick passa diretorio/projeto/agente à tarefa; dependente espera", async () => {
  const criadas = [];
  await tickPlano({ createTask: o => { criadas.push(o); return { id: "t_fake_" + criadas.length }; }, notify: async () => {} });
  const a = criadas.find(c => c.titulo === "dados");
  ok(a && a.diretorio === proj && a.projeto === "Trading" && a.agente === "quant", JSON.stringify(criadas));
  ok(!criadas.some(c => c.titulo === "backtest"), "TB-B iniciou antes da dependência");
  return `tarefa criada com diretorio, projeto e agente; TB-B segue ${obterEtapa("TB-B").estado}`;
});

await caso("plano_listar filtra por projeto", async () => {
  const r = await execTool("plano_listar", { projeto: "trading" }, ctx);
  ok(/TB-A/.test(r.conteudo) && /TB-B/.test(r.conteudo), r.conteudo);
  return r.conteudo.split("\n").length + " etapas listadas";
});

await caso("prompt do executor traz perfil, memória do agente e verificação", async () => {
  const t = { id: "t_x", objetivo: "baixar dados", criterio: "arquivo existe", verificacao: "Test-Path dados.txt", diretorio: proj, briefing: JSON.stringify({ agente: "quant" }) };
  const p = buildPrompt(t);
  ok(p.includes("Especialidade: estatística de backtest"), "perfil ausente");
  ok(p.includes("deduplicar sinais"), "memória ausente");
  ok(p.includes("VERIFICAÇÃO QUE O GESTOR VAI EXECUTAR") && p.includes("Test-Path dados.txt"), "verificação ausente");
  ok(perfilAgente({ diretorio: proj }, "inexistente").texto.includes("não existe"), "agente ausente não sinalizado");
  ok(perfilAgente({ diretorio: proj }, "../../etc").id === "etc", "id não sanitizado");
  return "perfil + memória + verificação presentes; id sanitizado";
});

await caso("tarefa sem agente mantém o prompt antigo (regressão)", async () => {
  const p = buildPrompt({ id: "t_y", objetivo: "x", criterio: "", verificacao: "", diretorio: "", briefing: "{}" });
  ok(!p.includes("VOCÊ ATUA COMO") && !p.includes("VERIFICAÇÃO QUE"), "texto extra indevido");
  return "sem blocos novos";
});

fs.rmSync(proj, { recursive: true, force: true });
console.log(falhas ? `${falhas} CASO(S) FALHARAM` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
