// Integração REAL: Claude Code + modelos gratuitos do OmniRoute, sem stubs.
// Uso: node scripts/teste-troca-modelo.mjs (limite total: 20 minutos).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const inicio = Date.now();
const LIMITE_MS = 20 * 60_000;
const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evidencia = path.join(raiz, "evidencias", "resultado-troca-modelo.json");
const temporario = fs.mkdtempSync(path.join(os.tmpdir(), "jays-troca-real-"));
const diretorio = path.join(temporario, "trabalho");
fs.mkdirSync(diretorio);
// Obrigatoriamente antes de qualquer import do Gestor.
process.env.GESTOR_DATA_DIR = path.join(temporario, "dados");
process.env.GESTOR_SEM_MONITOR = "1";

let api, db, bus, tarefa, trocaPendente, trocaSolicitada = false, encerrado = false;
const resultado = {
  teste: "P3B-TESTE-TROCA-REAL", inicio: new Date(inicio).toISOString(),
  limiteMs: LIMITE_MS, executor: "claude_gratis", semStubLLM: true,
  temporario, diretorio, dados: process.env.GESTOR_DATA_DIR,
  modelosDisponiveis: [], eventosObservados: [], verificacoes: {}, erros: [],
};
const ler = nome => {
  try { return fs.readFileSync(path.join(diretorio, nome), "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
};
const exigir = (condicao, mensagem) => { if (!condicao) throw new Error(mensagem); };

function terminar(erro) {
  if (encerrado) return;
  encerrado = true;
  clearTimeout(limite);
  if (erro) resultado.erros.push(erro.message || String(erro));
  try {
    if (tarefa) {
      const atual = api.getTask(tarefa.id);
      resultado.tarefa = atual;
      resultado.checkpoints = api.listCheckpoints(tarefa.id);
      resultado.eventos = api.taskEvents(tarefa.id, 10000);
      resultado.etapa1 = ler("etapa1.txt");
      resultado.etapa2 = ler("etapa2.txt");
      const trocas = resultado.eventos.filter(e => e.tipo === "troca_modelo")
        .map(e => ({ ...JSON.parse(e.texto), eventoId: e.id }));
      const checkpoints1 = resultado.checkpoints.filter(c => c.etapa === "etapa1");
      const eventos1 = resultado.eventos.filter(e => e.tipo === "checkpoint" && e.texto === "etapa1");
      const eventoTroca = trocas.find(e => e.de === resultado.troca?.de && e.para === resultado.troca?.para);
      resultado.verificacoes = {
        concluida: atual.estado === "concluida",
        trocaRealSolicitada: trocaSolicitada && !!resultado.troca,
        eventoComModelosDiferentes: !!eventoTroca && eventoTroca.de !== eventoTroca.para,
        trocaDuranteTarefa: resultado.noCheckpoint?.etapa1?.trim() === "ALFA"
          && resultado.noCheckpoint?.etapa2 === null
          && ["recebida", "executando"].includes(resultado.noCheckpoint?.estado),
        contextoPreservado: !!resultado.etapa2?.includes("ALFA") && !!resultado.etapa2?.includes("BETA")
          && resultado.etapa2.indexOf("ALFA") < resultado.etapa2.indexOf("BETA"),
        etapa1Preservada: resultado.etapa1 === resultado.noCheckpoint?.etapa1,
        checkpointEtapa1Unico: checkpoints1.length === 1 && eventos1.length === 1,
        novoProcesso: !!atual.pid && atual.pid !== resultado.noCheckpoint?.pid && atual.tentativas >= 2,
        sessaoPreservada: !!atual.sessao_executor && atual.sessao_executor === resultado.noCheckpoint?.sessao,
        dentroDoLimite: Date.now() - inicio < LIMITE_MS,
      };
      for (const [nome, ok] of Object.entries(resultado.verificacoes)) {
        console.log(`${ok ? "PASSOU" : "FALHOU"} ${nome}`);
      }
    }
  } catch (e) { resultado.erros.push("coleta: " + e.message); }
  // Falha na coleta nunca pode impedir o cancelamento do executor deste teste.
  try {
    if (tarefa && api.ATIVOS.includes(api.getTask(tarefa.id)?.estado)) {
      api.cancelTask(tarefa.id, "fim do teste real de troca");
      resultado.estadoAposLimpeza = api.getTask(tarefa.id).estado;
    }
  } catch (e) { resultado.erros.push("limpeza: " + e.message); }
  resultado.status = !resultado.erros.length && Object.keys(resultado.verificacoes).length > 0
    && Object.values(resultado.verificacoes).every(Boolean) ? "PASSOU" : "FALHOU";
  resultado.fim = new Date().toISOString();
  resultado.duracaoMs = Date.now() - inicio;
  // Conserva o banco e os arquivos temporários para inspeção; nunca apaga dados reais.
  fs.mkdirSync(path.dirname(evidencia), { recursive: true });
  if (fs.existsSync(evidencia)) {
    const backups = path.join(raiz, "backups");
    fs.mkdirSync(backups, { recursive: true });
    fs.copyFileSync(evidencia, path.join(backups, `resultado-troca-modelo.json.bak-P3B-${inicio}`));
  }
  fs.writeFileSync(evidencia, JSON.stringify(resultado, null, 2) + "\n");
  bus?.off("task", observar);
  try { db?.close(); } catch {}
  for (const e of resultado.erros) console.error("FALHOU " + e);
  console.log(`${resultado.status} P3B-TESTE-TROCA-REAL (${resultado.duracaoMs} ms)`);
  console.log("Evidência: " + evidencia);
  process.exit(resultado.status === "PASSOU" ? 0 : 1);
}
const limite = setTimeout(() => terminar(new Error("limite de 20 minutos excedido")), LIMITE_MS);
process.once("SIGINT", () => terminar(new Error("teste interrompido (SIGINT)")));
process.once("SIGTERM", () => terminar(new Error("teste interrompido (SIGTERM)")));
process.once("uncaughtException", terminar);
process.once("unhandledRejection", terminar);

function observar(evento) {
  if (evento.id !== tarefa?.id || encerrado) return;
  resultado.eventosObservados.push({ ...evento, observadoEm: new Date().toISOString() });
  if (["estado", "checkpoint", "troca_modelo", "erro", "revisao"].includes(evento.tipo)) {
    console.log(`[${evento.tipo}] ${evento.texto}`);
  }
  if (evento.tipo !== "checkpoint" || evento.texto !== "etapa1" || trocaSolicitada) return;
  trocaSolicitada = true;
  // O listener é síncrono: solicita a interrupção assim que o checkpoint chega.
  trocaPendente = (async () => {
    const atual = api.getTask(tarefa.id);
    resultado.noCheckpoint = {
      estado: atual.estado, pid: atual.pid, sessao: atual.sessao_executor,
      modelo: atual.modelo, etapa1: ler("etapa1.txt"), etapa2: ler("etapa2.txt"),
      em: new Date().toISOString(),
    };
    exigir(resultado.noCheckpoint.etapa1?.trim() === "ALFA", "checkpoint sem etapa1.txt contendo ALFA");
    exigir(resultado.noCheckpoint.etapa2 === null, "etapa2 já existia antes da troca");
    const r = await api.forcarTrocaModelo(tarefa.id, "P3B: checkpoint etapa1 observado na execução real");
    resultado.troca = { de: r.de, para: r.para, em: new Date().toISOString() };
    exigir(r.de !== r.para, "forcarTrocaModelo não mudou o identificador do modelo");
    console.log(`CHECKPOINT: troca solicitada (${r.de} -> ${r.para})`);
  })();
  trocaPendente.catch(terminar);
}

try {
  exigir(!process.env.GESTOR_LLM_FAKE, "GESTOR_LLM_FAKE ativo: teste real recusa LLM falsa");
  // Descobre exclusivamente o combo gratuito REAL da rota local já usada pelo executor.
  delete process.env.GESTOR_MODELOS_GRATIS;
  process.env.GESTOR_OMNIROUTE_URL = "http://127.0.0.1:20128";
  const { modelosGratis } = await import("../gestor/modelos.js");
  api = await import("../gestor/tasks.js");
  ({ db } = await import("../gestor/db.js"));
  ({ bus } = await import("../gestor/permissions.js"));
  const { configureLLM } = await import("../gestor/llm.js");
  resultado.modelosDisponiveis = await modelosGratis();
  exigir(new Set(resultado.modelosDisponiveis).size >= 2, "OmniRoute não disponibilizou dois identificadores gratuitos para troca");
  configureLLM({ modelos: resultado.modelosDisponiveis });
  bus.on("task", observar);
  tarefa = api.createTask({
    executor: "claude_gratis", titulo: "P3B troca real com contexto", diretorio,
    objetivo: "Execute duas etapas neste diretório. (1) Crie etapa1.txt contendo ALFA e, após gravar, escreva no texto da resposta uma linha exatamente CHECKPOINT: etapa1. (2) Leia etapa1.txt e crie etapa2.txt com o conteúdo lido seguido de BETA. Valide os dois arquivos e conclua.",
    instrucoes: "Use as ferramentas Write e Read. Emita o checkpoint da etapa1 numa mensagem intermediária, antes de iniciar a etapa2. O supervisor interromperá o processo nesse checkpoint e retomará a mesma tarefa com outro modelo gratuito. Na retomada, respeite os checkpoints já concluídos: não repita a etapa1 nem seu checkpoint. Faça somente o trabalho restante. Não repita checkpoints no relatório final.",
    restricoes: "Trabalhe apenas neste diretório temporário. Não use serviços pagos, subagentes nem outros modelos. Não altere configurações, instruções ou verificadores. Não crie etapa2.txt antes do checkpoint da etapa1.",
    criterio: "etapa1.txt contém ALFA; etapa2.txt contém o conteúdo de etapa1.txt seguido de BETA. A troca de modelo e a unicidade do checkpoint são verificadas externamente pelo script de integração.",
    verificacao: "$ErrorActionPreference='Stop'; $a=[IO.File]::ReadAllText((Join-Path (Get-Location) 'etapa1.txt')); $b=[IO.File]::ReadAllText((Join-Path (Get-Location) 'etapa2.txt')); if ($a.Trim() -cne 'ALFA' -or -not $b.StartsWith($a) -or $b.Substring($a.Length).Trim() -cne 'BETA') { throw 'conteudo incorreto' }; Write-Output 'PASSOU arquivos ALFA e BETA'",
    max_tentativas: 2, origem: "teste-troca-modelo-real",
  });
  resultado.tarefaId = tarefa.id;
  console.log(`Tarefa real ${tarefa.id}; dados isolados em ${temporario}`);
  console.log("CHECKPOINT: tarefa real criada");
  while (!encerrado) {
    await new Promise(r => setTimeout(r, 250));
    if (trocaPendente) await trocaPendente;
    const atual = api.getTask(tarefa.id);
    if (!api.ATIVOS.includes(atual.estado)) { terminar(); break; }
  }
} catch (e) { terminar(e); }
