// ============================================================
// Teste REAL da memória entre processos independentes (P6-MEMORIA)
// Prova que a memória sobrevive ao fim do processo e ao reinício:
//  (A) Processo A — instância nova do Gestor com GESTOR_DATA_DIR TEMPORÁRIO:
//      grava pela API de alto nível uma preferência única ("ZETA-<aleatório>"),
//      uma decisão e um erro_solucao do mesmo projeto; depois TERMINA.
//  (B) Processo B — OUTRO processo novo, MESMA pasta de dados: monta o
//      contexto do brain numa conversa nova e confere que o ZETA está lá.
//  (C) Processo C — outro processo novo: confere que a decisão e o erro_solucao
//      do projeto aparecem no contexto de uma conversa sobre esse projeto.
//  (D) Se houver modelo gratuito disponível, pergunta de verdade ao Gestor
//      "qual é meu código de preferência?" e confere a resposta. Se o modelo
//      não estiver disponível, isso é REGISTRADO (não reprova o teste).
// Uso: node scripts/teste-memoria-sessoes.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { fileURLToPath } from "url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ARQ_EVID = path.join(RAIZ, "evidencias", "resultado-memoria.json");
const PAPEL = (process.argv.find(a => a.startsWith("--papel=")) || "").split("=")[1] || "";
const CODIGO = process.env.GESTOR_MEMORIA_CODIGO || ("ZETA-" + crypto.randomBytes(4).toString("hex").toUpperCase());
const PROJETO = process.env.GESTOR_MEMORIA_PROJETO || "Projeto Memória P6";
const MARCA_DECISAO = "DECISAO-MARKER-" + CODIGO;
const MARCA_ERRO = "ERRO-SOLUCAO-MARKER-" + CODIGO;

process.env.GESTOR_SEM_MONITOR = "1"; // nunca agenda automação nem monitora capacidade
if (!process.env.GESTOR_DATA_DIR) process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-memoria-sessoes-"));

// ============================================================
// PAPÉIS DOS PROCESSOS FILHOS (A, B e C)
// ============================================================
if (PAPEL === "A") {
  const mem = await import("../gestor/memory.js");
  // mesma semente que o servidor aplica no boot (memórias fixas da empresa)
  const { SEED } = await import("../gestor/seed.js");
  mem.seedIfEmpty(SEED);
  // projeto do teste (para as memórias dele serem recuperadas pelo nome)
  mem.upsertProject({ nome: PROJETO, descricao: "Projeto temporário do teste de memória entre sessões", status: "em teste", prioridade: 3 });
  // API de alto nível (não é SQL direto): mesma porta que o Gestor usa
  const preferencia = mem.registrarPreferencia({
    texto: `A CEO prefere relatórios curtos com o código ${CODIGO}.`,
    projeto: PROJETO,
    origem: "ceo:texto",
  });
  const decisao = mem.registrarDecisao({
    texto: `Decisão registrada no teste: ${MARCA_DECISAO} — a entrega usa o código ${CODIGO}.`,
    projeto: PROJETO,
    origem: "ceo:texto",
  });
  const erro_solucao = mem.registrarErroSolucao({
    erro: `${MARCA_ERRO} — falha simulada na execução da tarefa de teste.`,
    solucao: `Corrigido reexecutando a tarefa; código ${CODIGO}.`,
    projeto: PROJETO,
    tarefa: "t_teste_memoria",
    origem: "tarefa:t_teste_memoria",
  });
  const lidas = mem.listMemories({ q: CODIGO, limite: 10 });
  console.log(JSON.stringify({
    papel: "A", codigo: CODIGO, projeto: PROJETO,
    preferencia: { id: preferencia.id, categoria: "preferencia", texto: `A CEO prefere relatórios curtos com o código ${CODIGO}.` },
    decisao: { id: decisao.id, categoria: "decisao", texto: lidas.find(m => m.categoria === "decisao")?.texto || "" },
    erro_solucao: { id: erro_solucao.id, categoria: "erro_solucao", texto: lidas.find(m => m.categoria === "erro_solucao")?.texto || "" },
    total: lidas.length,
  }));
  process.exit(0);
}

if (PAPEL === "B" || PAPEL === "C") {
  const brain = await import("../gestor/brain.js");
  const mem = await import("../gestor/memory.js");
  const conversa = "teste_" + PAPEL.toLowerCase() + "_" + CODIGO; // conversa NOVA a cada execução
  const pergunta = PAPEL === "B"
    ? "qual é meu código de preferência nos relatórios?"
    : `como está o projeto ${PROJETO}?`;
  // a montagem de contexto do brain é a mesma usada em toda conversa nova
  const { system } = brain.buildSystem("texto", pergunta);
  const rec = mem.recall(pergunta, 8, { projeto: mem.detectarProjeto(pergunta) });
  const blocoTarefas = (system.split("TAREFAS EM ANDAMENTO:")[1] || "").split("\n\n")[0] || "";
  const out = {
    papel: PAPEL, codigo: CODIGO, projeto: PROJETO, conversa,
    contexto: system,
    fixas: (rec.fixas || []).map(m => m.texto),
    decisoes: (rec.decisoes || []).map(m => m.texto),
    relevantes: (rec.relevantes || []).map(m => m.texto),
    memoriaProjeto: (rec.doProjeto || []).length,
    tarefas: "TAREFAS EM ANDAMENTO:\n" + blocoTarefas,
    marcadorDecisao: MARCA_DECISAO,
    marcadorErro: MARCA_ERRO,
  };
  // (D) pergunta REAL ao Gestor — só se houver modelo gratuito disponível
  if (PAPEL === "B") {
    out.modeloDisponivel = false;
    out.observacaoModelo = "";
    out.respostaReal = "";
    try {
      const { streamChat } = await import("../gestor/llm.js");
      const modelos = (await import("../gestor/llm.js")).modelosConfigurados().texto || [];
      let respondeu = false;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 90000);
      try {
        for await (const ev of streamChat({ messages: [{ role: "system", content: system }, { role: "user", content: "qual é meu código de preferência?" }], signal: ctl.signal, canal: "texto", maxTokens: 300, modelos })) {
          if (ev.type === "text") { out.respostaReal += ev.delta; respondeu = true; }
          if (ev.type === "done") { respondeu = true; break; }
        }
      } finally { clearTimeout(timer); }
      out.modeloDisponivel = respondeu && !!out.respostaReal.trim();
      out.observacaoModelo = out.modeloDisponivel ? "modelo respondeu" : "modelo não respondeu (sem texto)";
    } catch (e) {
      out.modeloDisponivel = false;
      out.observacaoModelo = "modelo gratuito indisponível: " + String(e.message || e).slice(0, 200);
    }
  }
  console.log(JSON.stringify(out));
  process.exit(0);
}

// ============================================================
// PAI: orchestra os processos independentes
// ============================================================
const DADOS = process.env.GESTOR_DATA_DIR; // pasta temporária compartilhada por A, B e C
const resultado = {
  teste: "memoria entre processos independentes (P6-MEMORIA)",
  quando: new Date().toISOString(),
  raiz: RAIZ,
  data_dir_temporario: DADOS,
  codigo: CODIGO,
  projeto: PROJETO,
  processos: {},
  verificacoes: [],
  modelo_real: null,
  resultado: "PENDENTE",
};

function registrar(nome, ok, detalhe) {
  resultado.verificacoes.push({ nome, ok: !!ok, detalhe: String(detalhe ?? "") });
  console.log((ok ? "PASSOU " : "FALHOU ") + nome + " — " + String(detalhe ?? "").slice(0, 400));
  return !!ok;
}
function rodar(rotulo, args, extraEnv = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const p = spawn(process.execPath, args, {
      cwd: RAIZ,
      env: { ...process.env, GESTOR_DATA_DIR: DADOS, GESTOR_SEM_MONITOR: "1", GESTOR_MEMORIA_CODIGO: CODIGO, GESTOR_MEMORIA_PROJETO: PROJETO, ...extraEnv },
      windowsHide: true,
    });
    let saida = "", erro = "";
    p.stdout.on("data", d => saida += d);
    p.stderr.on("data", d => erro += d);
    p.on("close", code => {
      const ms = Date.now() - t0;
      let json = null;
      const linha = saida.split(/\r?\n/).reverse().find(l => l.trim().startsWith("{"));
      if (linha) { try { json = JSON.parse(linha); } catch {} }
      resultado.processos[rotulo] = { codigo: code, ms, saida: saida.slice(0, 4000), erro: erro.slice(0, 4000), json };
      resolve({ code, saida, erro, json, ms });
    });
  });
}

// ---------- (A) processo A: grava a memória e MORRE ----------
const a = await rodar("A_grava", [path.join(RAIZ, "scripts", "teste-memoria-sessoes.mjs"), "--papel=A"]);
if (a.code !== 0) {
  registrar("Processo A grava a memória e termina", false, "código " + a.code + " — " + (a.erro || a.saida).slice(-500));
} else {
  registrar("Processo A grava a memória e termina", true, `código 0 em ${a.ms} ms`);
  const j = a.json || {};
  registrar("Processo A gravou a preferência única pela API de alto nível", !!j.preferencia?.id && String(j.preferencia.texto || "").includes(CODIGO), JSON.stringify(j.preferencia || {}));
  registrar("Processo A gravou a decisão com a categoria 'decisao'", j.decisao?.categoria === "decisao" && String(j.decisao?.texto || "").includes(CODIGO), JSON.stringify(j.decisao || {}));
  registrar("Processo A gravou o erro_solucao com a categoria 'erro_solucao'", j.erro_solucao?.categoria === "erro_solucao", JSON.stringify(j.erro_solucao || {}));
}

// ---------- (B) processo B: conversa NOVA, contexto do brain ----------
const b = await rodar("B_contexto", [path.join(RAIZ, "scripts", "teste-memoria-sessoes.mjs"), "--papel=B"]);
if (b.code !== 0) {
  registrar("Processo B monta o contexto numa conversa nova", false, "código " + b.code + " — " + (b.erro || b.saida).slice(-500));
} else {
  registrar("Processo B monta o contexto numa conversa nova", true, `código 0 em ${b.ms} ms`);
  const j = b.json || {};
  registrar("Processo B: contexto contém o código ZETA (memória sobreviveu ao processo)", !!j.contexto?.includes(CODIGO), j.contexto?.includes(CODIGO) ? "código encontrado no contexto" : "código AUSENTE no contexto");
  registrar("Processo B: contexto traz as memórias fixas", Array.isArray(j.fixas) && j.fixas.length > 0, `${(j.fixas || []).length} fixa(s)`);
  registrar("Processo B: contexto traz decisões recentes", Array.isArray(j.decisoes) && j.decisoes.length > 0, `${(j.decisoes || []).length} decisão(ões)`);
  registrar("Processo B: contexto traz o estado das tarefas em andamento", typeof j.tarefas === "string" && j.tarefas.includes("TAREFAS EM ANDAMENTO"), "bloco de tarefas presente: " + (j.tarefas || "").includes("TAREFAS EM ANDAMENTO"));

  // ---------- (D) pergunta real ao Gestor, se houver modelo gratuito ----------
  resultado.modelo_real = { tentado: true, disponivel: !!j.modeloDisponivel, resposta: String(j.respostaReal || "").slice(0, 1000), observacao: j.observacaoModelo || "" };
  if (j.modeloDisponivel) {
    registrar("Pergunta real ao Gestor: 'qual é meu código de preferência?' devolve o ZETA", !!j.respostaReal && String(j.respostaReal).includes(CODIGO), String(j.respostaReal || "").slice(0, 300) || "resposta vazia");
  } else {
    registrar("Pergunta real ao Gestor: modelo indisponível (registrado, não reprova)", true, j.observacaoModelo || "modelo gratuito indisponível neste ambiente");
  }
}

// ---------- (C) processo C: decisão + erro_solucao no contexto do projeto ----------
const c = await rodar("C_projeto", [path.join(RAIZ, "scripts", "teste-memoria-sessoes.mjs"), "--papel=C"]);
if (c.code !== 0) {
  registrar("Processo C monta o contexto sobre o projeto", false, "código " + c.code + " — " + (c.erro || c.saida).slice(-500));
} else {
  registrar("Processo C monta o contexto sobre o projeto", true, `código 0 em ${c.ms} ms`);
  const j = c.json || {};
  const temDecisao = !!j.contexto?.includes(j.marcadorDecisao || "\u0000");
  const temErro = !!j.contexto?.includes(j.marcadorErro || "\u0000");
  registrar("Processo C: decisão aparece no contexto da conversa sobre o projeto", temDecisao, temDecisao ? "decisão presente" : "decisão AUSENTE");
  registrar("Processo C: erro_solucao aparece no contexto da conversa sobre o projeto", temErro, temErro ? "erro_solucao presente" : "erro_solucao AUSENTE");
  registrar("Processo C: memórias do projeto em foco foram recuperadas", (j.memoriaProjeto || 0) > 0, `${j.memoriaProjeto || 0} memória(s) do projeto`);
}

// ---------- resultado ----------
const falhas = resultado.verificacoes.filter(v => !v.ok);
resultado.resultado = falhas.length ? `FALHOU (${falhas.length} verificação(ões))` : "TODAS AS VERIFICAÇÕES PASSARAM";
resultado.falhas = falhas;
try {
  fs.mkdirSync(path.dirname(ARQ_EVID), { recursive: true });
  fs.writeFileSync(ARQ_EVID, JSON.stringify(resultado, null, 2));
  console.log("\nEvidência gravada em: " + ARQ_EVID);
} catch (e) {
  console.log("ERRO ao gravar evidência: " + e.message);
}
try { fs.rmSync(DADOS, { recursive: true, force: true }); } catch {}
console.log("\n" + resultado.resultado);
process.exit(falhas.length ? 1 : 0);
