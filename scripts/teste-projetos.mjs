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
  const r = await execTool("plano_etapa", { codigo: "TB-A", titulo: "dados", projeto: "Trading", diretorio: proj, agente: "quant", objetivo: "Baixar os dados históricos de 1 minuto e salvar em dados.txt com relatório de qualidade", criterio: "arquivo existe", verificacao: "Test-Path dados.txt" }, ctx);
  const e = obterEtapa("TB-A");
  ok(e && e.projeto === "Trading" && e.diretorio === proj && e.agente === "quant" && e.tipo === "tarefa", "campos: " + JSON.stringify(e) + " / " + r.conteudo);
  return r.conteudo.slice(0, 90);
});

await caso("atualização parcial preserva campos já definidos", async () => {
  await execTool("plano_etapa", { codigo: "TB-A", prioridade: 10 }, ctx);
  const e = obterEtapa("TB-A");
  ok(e.objetivo === "Baixar os dados históricos de 1 minuto e salvar em dados.txt com relatório de qualidade" && e.agente === "quant" && e.verificacao === "Test-Path dados.txt" && e.prioridade === 10, JSON.stringify(e));
  return "objetivo/agente/verificação mantidos, prioridade 10";
});

await caso("dependência e só-estado", async () => {
  await execTool("plano_etapa", { codigo: "TB-B", titulo: "backtest", projeto: "Trading", diretorio: proj, objetivo: "Rodar o backtest de payout fixo sobre dados.txt e gravar resultado.json com IC 95%", criterio: "resultado.json existe", verificacao: "Test-Path resultado.json", depende: "TB-A" }, ctx);
  ok(JSON.parse(obterEtapa("TB-B").depende)[0] === "TB-A", "depende não gravado");
  const r = await execTool("plano_etapa", { codigo: "TB-B", estado: "bloqueada" }, ctx);
  ok(obterEtapa("TB-B").estado === "bloqueada" && obterEtapa("TB-B").objetivo.startsWith("Rodar o backtest"), r.conteudo);
  await execTool("plano_etapa", { codigo: "TB-B", estado: "pendente" }, ctx);
  return "TB-B depende de TB-A; bloqueada e devolvida a pendente sem perder objetivo";
});

await caso("tipo autodev recusado pela ferramenta; diretório inexistente recusado", async () => {
  const r1 = await execTool("plano_etapa", { codigo: "X1", tipo: "autodev", objetivo: "x" }, ctx);
  const r2 = await execTool("plano_etapa", { codigo: "X2", objetivo: "Implementar o coletor de dados com testes e relatório completo", criterio: "ok", verificacao: "exit 0", diretorio: path.join(proj, "nao-existe") }, ctx);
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
  const t = { id: "t_x", objetivo: "Baixar os dados históricos de 1 minuto e salvar em dados.txt com relatório de qualidade", criterio: "arquivo existe", verificacao: "Test-Path dados.txt", diretorio: proj, briefing: JSON.stringify({ agente: "quant" }) };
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

await caso("etapa tarefa incompleta é recusada; trabalho marcado como usuario é recusado", async () => {
  const r1 = await execTool("plano_etapa", { codigo: "V1", titulo: "motor", projeto: "Trading", diretorio: proj }, ctx);
  const r2 = await execTool("plano_etapa", { codigo: "V2", tipo: "usuario", titulo: "perfis", objetivo: "Criar os perfis de agentes em agentes/<id>.md", projeto: "Trading", diretorio: proj }, ctx);
  const r3 = await execTool("plano_etapa", { codigo: "V3", tipo: "usuario", titulo: "aprovar libs", objetivo: "CEO aprova a instalação de lightgbm e optuna (seção 19)", projeto: "Trading", diretorio: proj }, ctx);
  ok(/NÃO gravada/.test(r1.conteudo) && !obterEtapa("V1"), r1.conteudo);
  ok(/trabalho executável/.test(r2.conteudo) && !obterEtapa("V2"), r2.conteudo);
  ok(obterEtapa("V3")?.tipo === "usuario", r3.conteudo);
  return "V1 e V2 recusadas com motivo; aprovação V3 aceita";
});

await caso("aviso de etapas executáveis no retorno", async () => {
  const r = await execTool("plano_etapa", { codigo: "TB-A", prioridade: 11 }, ctx);
  ok(/executar agora.*TB-A/.test(r.conteudo), r.conteudo);
  return r.conteudo.split(". ").slice(-1)[0].slice(0, 90);
});

await caso("plano_importar: tudo ou nada", async () => {
  const ruim = path.join(proj, "ruim.json"), bom = path.join(proj, "bom.json");
  const etapa = (c, dep = []) => ({ codigo: c, titulo: c, agente: "quant", objetivo: "Implementar o componente " + c + " com testes unitários e relatório em docs/", criterio: "testes passam", verificacao: "python -I -c \"print(1)\"", depende: dep });
  fs.writeFileSync(ruim, JSON.stringify([etapa("I1"), { ...etapa("I2", ["NAO-EXISTE"]) }, { codigo: "I3", titulo: "x" }]));
  const r1 = await execTool("plano_importar", { arquivo: ruim, projeto: "Trading", diretorio: proj }, ctx);
  ok(/recusado/.test(r1.conteudo) && /NAO-EXISTE/.test(r1.conteudo) && /I3/.test(r1.conteudo) && !obterEtapa("I1"), r1.conteudo);
  fs.writeFileSync(bom, JSON.stringify({ etapas: [etapa("I1"), etapa("I2", ["I1"]), { codigo: "I0", tipo: "usuario", titulo: "CEO decide a corretora", objetivo: "decisão da CEO sobre corretora" }] }));
  const r2 = await execTool("plano_importar", { arquivo: bom, projeto: "Trading", diretorio: proj }, ctx);
  ok(/3 etapa/.test(r2.conteudo) && obterEtapa("I2").diretorio === proj && obterEtapa("I2").projeto === "Trading", r2.conteudo);
  return "inválido: nada gravado (3 problemas); válido: 3 etapas com projeto e pasta";
});

await caso("projeto_planejar cria etapa com validador e importação automática", async () => {
  fs.mkdirSync(path.join(proj, "docs"), { recursive: true });
  fs.writeFileSync(path.join(proj, "docs", "MESTRE.md"), "# Projeto\n1. fazer A\n2. fazer B");
  const r = await execTool("projeto_planejar", { projeto: "Plan", diretorio: proj, documentos: path.join(proj, "docs", "MESTRE.md"), prefixo: "PL" }, ctx);
  const e = obterEtapa("PL-00-PLANEJAMENTO");
  ok(e && /validar-plano\.mjs/.test(e.verificacao) && JSON.parse(e.ao_concluir).importar.endsWith("PLANO-ETAPAS.json") && /INTEGRALMENTE/.test(e.objetivo), r.conteudo);
  const r2 = await execTool("projeto_planejar", { projeto: "Plan", diretorio: proj, documentos: path.join(proj, "nao.md") }, ctx);
  ok(/ERRO/.test(r2.conteudo), r2.conteudo);
  return "etapa PL-00-PLANEJAMENTO com validador e ao_concluir; documento inexistente recusado";
});

const { execFileSync } = await import("child_process");
const validar = () => { try { return { codigo: 0, saida: execFileSync(process.execPath, [path.resolve("scripts/validar-plano.mjs"), proj], { encoding: "utf8" }) }; } catch (e) { return { codigo: e.status, saida: String(e.stdout) }; } };
const etapaOk = (c, dep = [], extra = {}) => ({ codigo: c, titulo: c, agente: "quant", objetivo: "Implementar o componente " + c + " com testes unitários e relatório em docs/", criterio: "testes passam", verificacao: "exit 0", depende: dep, ...extra });

await caso("validar-plano reprova plano ruim e aprova plano bom", async () => {
  fs.writeFileSync(path.join(proj, "docs", "PLANO-ETAPAS.json"), JSON.stringify([etapaOk("P1", ["P2"]), etapaOk("P2", ["P1"]), etapaOk("P3", [], { agente: "fantasma" })]));
  const r1 = validar();
  ok(r1.codigo === 1 && /EQUIPE\.md/.test(r1.saida) && /ciclo/.test(r1.saida) && /fantasma/.test(r1.saida), r1.saida);
  fs.writeFileSync(path.join(proj, "docs", "EQUIPE.md"), "# Equipe\n| quant |");
  fs.writeFileSync(path.join(proj, "docs", "PLANO-ETAPAS.json"), JSON.stringify({ etapas: [etapaOk("PL-01-A"), etapaOk("PL-02-B", ["PL-01-A"]), { codigo: "PL-03-OK", tipo: "usuario", titulo: "CEO aprova", objetivo: "aprovação da CEO" }] }));
  const r2 = validar();
  ok(r2.codigo === 0 && /PLANO APROVADO: 3 etapas/.test(r2.saida), r2.saida);
  return r2.saida.trim().slice(0, 110);
});

await caso("etapa de planejamento aprovada importa o plano sozinha", async () => {
  const { db } = await import("../gestor/db.js");
  db.prepare("UPDATE plano SET estado='executando', ref='t_plan' WHERE codigo='PL-00-PLANEJAMENTO'").run();
  db.prepare("UPDATE plano SET estado='cancelada' WHERE codigo NOT LIKE 'PL-%'").run();
  await tickPlano({ getTask: () => ({ id: "t_plan", estado: "concluida", resultado: "ok" }), runPS: async () => ({ codigo: 0, ok: true, saida: "PLANO APROVADO" }), createTask: o => ({ id: "t_novo_" + o.titulo }), notify: async () => {} });
  ok(obterEtapa("PL-00-PLANEJAMENTO").estado === "concluida", "planejamento não concluiu");
  ok(obterEtapa("PL-02-B")?.projeto === "Plan" && obterEtapa("PL-03-OK")?.tipo === "usuario", "plano não importado");
  return `importadas PL-01-A/PL-02-B/PL-03-OK; PL-01-A ${obterEtapa("PL-01-A").estado}`;
});

fs.rmSync(proj, { recursive: true, force: true });
console.log(falhas ? `${falhas} CASO(S) FALHARAM` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
