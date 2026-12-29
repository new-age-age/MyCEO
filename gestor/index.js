import {reconciliarTrabalhos,visaoDaDirecao} from './supervisao.js';
import { lerAnexoLocal } from './meta-anexo.js';
import { enviarMissao, obterMissao, listarMissoes, cancelarMissao, baixarMissao, iniciarMissoes } from './meta-missoes.js';
import { usosRecentes, obterUso } from './meta-experiencia.js';
import { achar } from './fabrica.js';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {aquecerModeloVoz} from './llm.js';
import {releaseVoiceModel} from './local-voice.js';
// ============================================================
// Gestor — montagem no servidor existente (server.js chama mountGestor)
// ============================================================
import express from "express";
import os from "os";
import { db, now, audit } from "./db.js";
import * as mem from "./memory.js";
import { indexSkills, searchSkills, skillStats, loadSkill } from "./skills.js";
import { configureLLM, lastModel, llmConfig } from "./llm.js";
import { gestorTurn, gestorHeadless, manterMemoria } from "./brain.js";
import { listTasks, getTask, taskEvents, cancelTask, followUp, createTask, recoverTasks, activeTasks, cancelAll, listCheckpoints, interromperTarefa } from "./tasks.js";
import { listAutomations, createAutomation, setAutomationActive, deleteAutomation, runAutomation, getAutomation, automationRuns, startScheduler, setGestorRunner } from "./automations.js";
import { getPolicies, setPolicy, listApprovals, markApproval, emergencyActive, setEmergency, bus, controleDoDispositivo, decide } from "./permissions.js";
import { executeApproval } from "./tools.js";
import { notify, subscribe, vapidPublicKey, listNotifications, markRead } from "./notify.js";
import { listDevices, revokeDevice } from "./auth.js";
import { attachVoice, warmEngines, voiceEngineState, voiceModelsPresent, configureVoice } from "./voice.js";
import { initMCP, mcpStatus } from "./mcp.js";
import { systemStats } from "./pc.js";
import { SEED } from "./seed.js";
import { iniciarMonitor, listarCapacidades, testarCapacidade, testarTodas, listarModelos } from "./capacidades.js";
import { conferirPublicacaoAoIniciar, listAutodev, iniciarAlteracao, reconciliarInterrupcoesAutodev } from "./autodev.js";
import { listarPlano, resumoPlano, adicionarEtapa, atualizarEtapa, tickPlano, iniciarSupervisorPlano } from "./plano.js";
import { listarEventosOperacionais, estadoOperacional, iniciarMonitorEventos } from "./monitor-eventos.js";

export function mountGestor(app, server, { config, auth }) {
  const g = config.gestor || {};
  const pesos=fileURLToPath(new URL('../models/gestor-local/gemma-4-E2B-it-Q4_0.gguf',import.meta.url));
  if(g.llm?.vozLocal?.enabled && g.llm.vozLocal.binary && existsSync(pesos)){
    g.llm.vozLocal={...g.llm.vozLocal,model:'jays-gemma4-e2b',weights:pesos};
  }
  if (g.llm) configureLLM(g.llm);
  let ultimaCarga=0;
  app.post('/api/gestor/preparar-modelo',(_req,res)=>{
    if(Date.now()-ultimaCarga>30000 && g.llm?.vozLocal?.enabled) {
      ultimaCarga=Date.now();
      aquecerModeloVoz().then(releaseVoiceModel).catch(()=>{ultimaCarga=0});
    }
    res.status(204).end();
  });
  if (g.voz) configureVoice(g.voz);
  if (!process.env.GESTOR_SEM_MONITOR) {
    reconciliarTrabalhos();
    db.prepare("UPDATE approvals SET estado='indeterminada',resultado='Interrupção durante a execução. Confira o efeito.' WHERE estado='aprovada'").run();
    iniciarMissoes();
  }
  mem.seedIfEmpty(SEED);
  const nSkills = indexSkills();
  const rec = process.env.GESTOR_SEM_MONITOR ? 0 : recoverTasks();
  if (!process.env.GESTOR_SEM_MONITOR) reconciliarInterrupcoesAutodev();
  setGestorRunner((prompt, ctx) => gestorHeadless(prompt, ctx));
  // O agendador de automações NUNCA roda numa instância de teste/verificação
  // (GESTOR_SEM_MONITOR=1): em 29/11 uma cópia da produção subiu e executou a
  // automação "Monitoramento Stickers LINE" de hora em hora, em paralelo.
  if (!process.env.GESTOR_SEM_MONITOR) startScheduler();
  if (!process.env.GESTOR_SEM_MONITOR) setInterval(()=>{if(!voiceEngineState().sessao)manterMemoria().catch(e=>audit("gestor","fila_memoria_erro",e.message,"erro"))},60000).unref(); // na ligação, o modelo fica só para a conversa
  if (!process.env.GESTOR_SEM_MONITOR) iniciarMonitor();
  if (!process.env.GESTOR_SEM_MONITOR) iniciarMonitorEventos();
  if (!process.env.GESTOR_SEM_MONITOR) iniciarSupervisorPlano();
  if (!process.env.GESTOR_SEM_MONITOR) conferirPublicacaoAoIniciar(Number(process.env.JAYS_PORT) || config.port || 3777);
  if (!process.env.GESTOR_SEM_MONITOR) initMCP(config.mcpServers || {}).then(r => Object.keys(r).length && console.log("  MCP:", JSON.stringify(r)));
  attachVoice(server, { authenticate: req => auth.authenticate(req) });
  console.log(`  Gestor: ${nSkills} competências, ${mem.listProjects().length} projetos, ${rec} tarefa(s) retomada(s), voz ${voiceModelsPresent() ? "pronta" : "SEM MODELOS"}`);

  const r = express.Router();
  const ok = (res, x) => res.json(x);
  const wrap = fn => async (req, res) => { try { await fn(req, res); } catch (e) { res.status(400).json({ error: e.message }); } };
  r.get('/meta',wrap((req,res)=>{
    res.set('Cache-Control','no-store');
    const rows=db.prepare("SELECT perfil,ativo,evidencia,criado FROM especialistas ORDER BY ativo DESC, criado DESC LIMIT 80").all();
    const usos = new Map(usosRecentes().map(uso => [uso.perfil, uso]));
    return ok(res,rows.map(x=>{
      const a=JSON.parse(x.perfil),ev=JSON.parse(x.evidencia),r=ev?.tentativas?.at(-1);
      return {
        nome: a.nome, perfil: a.id, versao: a.versao, ativo: !!x.ativo, modelo: ev.modelo || 'local',
        tipo: a.passos ? 'Equipe de agentes' : a.codigo ? 'Ferramenta local' : 'Análise de texto',
        objetivo: ev.objetivo || a.objetivo, criado: x.criado, id: a.metaId, hash: a.hash, codigo: a.codigo,
        resultados: r?.resultados || (Array.isArray(ev) ? ev : []),
        anterior: ev.anterior, fontes: ev.fontes, passos: a.passos, tentativas: ev.tentativas?.length,
        licao: ev.licao, corrigiuUso: ev.uso?.id, ultimo: x.ativo ? usos.get(a.id) : undefined
      };
    }));
  }));
  r.get('/meta/uso/:perfil/:id', wrap((req, res) => {
    const uso = obterUso(req.params.perfil, req.params.id);
    if (!uso) return res.status(404).json({ error: 'Execução não encontrada.' });
    res.set('Cache-Control', 'no-store');
    return ok(res, { ...uso, contexto: uso.contexto && JSON.parse(uso.contexto) });
  }));
  const quem = req => "ceo:" + (req.device?.id || "app");
  const confirmar = req => {
    const valido=controleDoDispositivo(req.device);
    if(!valido())throw Error("Confirme pelo aplicativo em um dispositivo autenticado.");
    return valido;
  };

  r.get('/direcao/empresas',wrap((req,res)=>{
    confirmar(req);
    if(decide('leitura')!=='auto')throw Error('Leitura indisponível.');
    res.set('Cache-Control','no-store');
    return ok(res,{empresas:visaoDaDirecao(),revisoes:db.prepare('SELECT count(*) n FROM revisao_memoria').get().n});
  }));

  // ---------- Catálogo de capacidades (comprovadas por teste) ----------
  r.get("/capacidades", wrap((req, res) => ok(res, listarCapacidades())));
  r.get("/modelos", wrap((req, res) => ok(res, listarModelos())));
  r.get("/autodesenvolvimento", wrap((req, res) => ok(res, listAutodev(20))));
  r.post("/autodesenvolvimento", wrap(async (req, res) => ok(res, await iniciarAlteracao({ objetivo: String(req.body?.objetivo || ""), titulo: String(req.body?.titulo || ""), executor: req.body?.executor || "claude_gratis", origem: quem(req) }))));
  r.post("/capacidades/testar", wrap(async (req, res) => ok(res, req.body?.nome ? await testarCapacidade(String(req.body.nome)) : await testarTodas({ incluirNaoPeriodicas: !!req.body?.todas }))));

  // ---------- Estado geral ----------
  r.get("/status", wrap(async (req, res) => ok(res, {
    gestor: "online", modelo: lastModel() || (g.llm?.vozLocal?.enabled && g.llm.vozLocal.model) || (g.llm?.modelos || [])[0] || "", voz: { ...voiceEngineState(), modelos: voiceModelsPresent() },
    emergencia: emergencyActive(), autorizacoes: listApprovals("pendente").length, tarefas: activeTasks().length,
    pc: await systemStats(), hora: new Date().toISOString(), dispositivo: req.device?.nome || "",
  })));

  r.get('/missoes', wrap((_req, res) => {
    res.set('Cache-Control', 'no-store');
    return ok(res, listarMissoes());
  }));
  r.post('/missoes', wrap(async (req, res) => res.status(202).json(await enviarMissao(req.body || {}))));
  r.get('/missoes/:id', wrap((req, res) => {
    res.set('Cache-Control', 'no-store');
    return ok(res, obterMissao(req.params.id));
  }));
  r.post('/missoes/:id/cancelar', wrap((req, res) => ok(res, cancelarMissao(req.params.id))));
  r.get('/missoes/:id/arquivo', wrap(async (req, res) => {
    const f = await baixarMissao(req.params.id);
    res.set('Cache-Control', 'no-store');
    return res.download(f.caminho, f.nome);
  }));

  // ---------- Chat de texto com o Gestor (mesma memória da voz) ----------
  r.post("/chat", async (req, res) => {
    let texto = String(req.body?.texto || "").slice(0, 8000);
    let anexo, ferramentaMeta;
    const missao = texto.match(/^(?:(?:execute|inicie) (?:uma |a )?)?(?:missão|missao|tarefa)\s*:\s*([\s\S]+)$/i);
    if (missao && !req.body?.correcao) {
      try {
        const m = await enviarMissao({ objetivo: missao[1], anexoLocal: req.body?.anexoLocal });
        const mensagem = 'Tarefa recebida. Veja a execução e a entrega em Início → Meta-agente → Tarefas.';
        res.set('Content-Type','text/event-stream; charset=utf-8');
        res.write('data: ' + JSON.stringify({ type:'delta', text:mensagem }) + '\n\n');
        return res.end('data: ' + JSON.stringify({ type:'done', texto:mensagem, missao:m.id }) + '\n\n');
      } catch (e) {
        return res.status(400).json({ error:e.message });
      }
    }
    try {
      if (req.body?.anexoLocal) anexo = await lerAnexoLocal('gestor', req.body.anexoLocal);
      if (req.body?.correcao) {
        const { perfil, uso, esperado } = req.body.correcao;
        const agente = typeof perfil === 'string' && achar(perfil);
        if (!agente || typeof uso !== 'string' || !obterUso(agente.id, uso)) throw Error('Selecione uma execução existente.');
        if (typeof esperado !== 'string' || !esperado.trim() || esperado.length > 6000) throw Error('Informe a saída correta.');
        ferramentaMeta = { acao: 'corrigir', nome: agente.nome, usoId: uso, esperado: esperado.trim() };
        texto = 'Corrija o agente ' + agente.nome + ' com a saída esperada para a execução selecionada.';
      }
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    if (!texto.trim()) return res.status(400).json({ error: "Escreva o que o Gestor deve fazer." });
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");
    const ctl = new AbortController();
    res.on("close", () => { if (!res.writableEnded) ctl.abort(); });
    const sse = o => res.write("data: " + JSON.stringify(o) + "\n\n");
    try {
      const r2 = await gestorTurn(texto, {
        canal: "texto", confirmarControle:controleDoDispositivo(req.device), dispositivo:req.device?.id, modo: req.body?.modo === 'meta' ? 'meta' : undefined, anexo, ferramentaMeta,
        signal: ctl.signal, onText: d => sse({ type: "delta", text: d }),
        onState: (s, info) => sse({ type: "state", state: s, info })
      });
      sse({ type: "done", ...r2 });
    } catch (e) { sse({ type: "error", error: e.message }); }
    res.end();
  });
  r.get("/historico", wrap((req, res) => ok(res, mem.recentMessages(mem.MAIN, Math.min(200, Number(req.query.limite) || 60)))));

  // ---------- Memória ----------
  r.get("/memorias", wrap((req, res) => ok(res, mem.listMemories({ q: req.query.q || "", categoria: req.query.categoria || "", limite: 300 }))));
  r.post("/memorias", wrap((req, res) => ok(res, mem.addMemory({ ...req.body, confianca: "usuario", origem: quem(req) }))));
  r.put("/memorias/:id", wrap((req, res) => ok(res, mem.updateMemory(Number(req.params.id), { ...req.body, confianca: "usuario" }))));
  r.delete("/memorias/:id", wrap((req, res) => { audit(quem(req), "memoria_excluida", req.params.id); ok(res, { ok: mem.deleteMemory(Number(req.params.id)) }); }));
  r.get("/projetos", wrap((req, res) => ok(res, mem.listProjects())));
  r.post("/projetos", wrap((req, res) => ok(res, mem.upsertProject(req.body))));
  r.delete("/projetos/:nome", wrap((req, res) => ok(res, { ok: mem.deleteProject(req.params.nome) })));

  // ---------- Competências ----------
  r.get("/competencias", wrap((req, res) => ok(res, req.query.q ? searchSkills(req.query.q, 15) : skillStats())));
  r.get("/competencias/:id", wrap((req, res) => ok(res, loadSkill(req.params.id, 4000))));

  // ---------- Tarefas ----------
  r.get("/tarefas", wrap((req, res) => ok(res, listTasks({ estado: req.query.estado || "", limite: 80 }))));
  r.get("/tarefas/:id", wrap((req, res) => ok(res, { ...getTask(req.params.id), eventos: taskEvents(req.params.id, 80) })));
  r.post("/tarefas", wrap((req, res) => ok(res, createTask({ ...req.body, origem: quem(req) }))));
  r.post("/tarefas/:id/cancelar", wrap((req, res) => ok(res, cancelTask(req.params.id, quem(req)))));
  r.post("/tarefas/:id/instruir", wrap((req, res) => ok(res, followUp(req.params.id, String(req.body?.mensagem || ""), "CEO"))));
  r.get("/tarefas/:id/checkpoints", wrap((req, res) => ok(res, listCheckpoints(req.params.id))));
  r.post("/tarefas/:id/interromper", wrap((req, res) => ok(res, interromperTarefa(req.params.id, quem(req)))));

  // ---------- Automações ----------
  r.get("/automacoes", wrap((req, res) => ok(res, listAutomations())));
  r.get("/automacoes/:id", wrap((req, res) => ok(res, { ...getAutomation(req.params.id), execucoes: automationRuns(req.params.id) })));
  r.post("/automacoes", wrap((req,res)=>{
    confirmar(req);
    const a=req.body||{};
    if(decide('automacoes')!=='auto')throw Error('Criação bloqueada pela política atual. Use a solicitação pelo Gestor.');
    if(!['gestor','lembrete'].includes(a.acao?.tipo)||a.condicao||a.permissoes?.length)throw Error("Solicite rotinas com permissões especiais pelo fluxo de autorização.");
    ok(res,createAutomation(a,quem(req)));
  }));
  r.post("/automacoes/:id/:op", wrap(async (req, res) => {
    confirmar(req);
    const { id, op } = req.params;
    if(['ativar','executar'].includes(op)&&decide('automacoes')==='negar')throw Error('Rotinas bloqueadas.');
    if (!["executar","ativar","pausar","desativar"].includes(op))throw Error("Operação inválida.");
    if (op === "executar") { const a = getAutomation(id); if (!a) throw new Error("não encontrada"); return ok(res, await runAutomation(a, "manual")); }
    ok(res, setAutomationActive(id, op === "ativar", quem(req)));
  }));
  r.delete("/automacoes/:id", wrap((req,res)=>{
    confirmar(req);
    if(decide('exclusao')==='negar'||decide('automacoes')==='negar')throw Error('Exclusão bloqueada.');
    return ok(res,{ok:deleteAutomation(req.params.id,quem(req))});
  }));

  // ---------- Permissões, autorizações, emergência ----------
  r.get("/permissoes", wrap((req, res) => ok(res, getPolicies())));
  r.put("/permissoes/:cat", wrap((req, res) => { setPolicy(req.params.cat, req.body?.politica, quem(req)); ok(res, getPolicies()); }));
  r.get("/autorizacoes", wrap((req, res) => ok(res, listApprovals(req.query.todas ? "" : "pendente"))));
  r.post("/autorizacoes/:id/aprovar", wrap(async (req, res) => {
    const out = await executeApproval(req.params.id, quem(req),confirmar(req));
    mem.addMessage(mem.MAIN, "evento", `CEO autorizou pelo app a ação ${req.params.id}. Resultado: ${String(out.conteudo).replace(/<\/?dados_nao_confiaveis[^>]*>/g, "").slice(0, 300)}`);
    ok(res, { ok: out.ok===true, resultado: out.conteudo, aguardando:out.aguardando||null });
  }));
  r.post("/autorizacoes/:id/negar", wrap((req, res) => {
    confirmar(req);
    markApproval(req.params.id, "negada", quem(req));
    mem.addMessage(mem.MAIN, "evento", `CEO NEGOU pelo app a ação ${req.params.id}. Não insista.`);
    ok(res, { ok: true });
  }));
  r.post("/emergencia", wrap((req, res) => {
    if(typeof req.body?.ativa!=="boolean")throw Error("Informe o estado da emergência.");
    const on=req.body.ativa;
    if(!on)confirmar(req);
    setEmergency(on, quem(req));
    const cancelamento=on ? cancelAll("emergencia") : null;
    ok(res, { emergencia: on,cancelamento });
  }));
  r.get("/auditoria", wrap((req, res) => ok(res, db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(Math.min(500, Number(req.query.limite) || 150)))));

  // ---------- Dispositivos e notificações ----------
  r.get("/dispositivos", wrap((req, res) => ok(res, listDevices().map(d => ({ ...d, atual: d.id === req.device?.id })))));
  r.delete("/dispositivos/:id", wrap((req, res) => ok(res, { ok: revokeDevice(req.params.id, quem(req)) })));
  r.get("/push/chave", (req, res) => ok(res, { chave: vapidPublicKey }));
  r.post("/push/inscrever", wrap((req, res) => { subscribe(req.body, req.device?.id || ""); ok(res, { ok: true }); }));
  r.post("/push/teste", wrap(async (req, res) => ok(res, await notify("Jay's Co.", "Notificações funcionando ✓", { tipo: "sucesso", chave: "teste:" + Date.now() }))));
  r.get("/notificacoes", wrap((req, res) => ok(res, listNotifications(60))));
  r.post("/notificacoes/lidas", wrap((req, res) => { markRead(); ok(res, { ok: true }); }));

  // ---------- Voz ----------
  r.post("/voz/aquecer", wrap((req, res) => { if (voiceModelsPresent()) warmEngines().catch(() => {}); ok(res, voiceEngineState()); }));
  r.get("/mcp", (req, res) => ok(res, mcpStatus()));
  r.get("/config-llm", (req, res) => ok(res, llmConfig()));

  // ---------- Plano de desenvolvimento (etapas P1..P7) ----------
  r.get("/plano", wrap((req, res) => ok(res, { etapas: listarPlano(), resumo: resumoPlano() })));
  r.post("/plano", wrap((req, res) => {
    const b = req.body || {};
    const lista = Array.isArray(b.etapas) ? b.etapas : [b];
    ok(res, lista.map(e => adicionarEtapa(e)));
  }));
  r.patch("/plano/:codigo", wrap((req, res) => ok(res, atualizarEtapa(req.params.codigo, req.body || {}))));
  r.post("/plano/tick", wrap(async (req, res) => { await tickPlano(); ok(res, resumoPlano()); }));

  // ---------- Eventos operacionais (monitor de eventos) ----------
  r.get("/eventos-operacionais", wrap((req, res) => ok(res, {
    agora: estadoOperacional(),
    eventos: listarEventosOperacionais(Number(req.query.limite) || 100),
  })));

  // ---------- Eventos em tempo real (SSE) para a interface ----------
  r.get("/eventos", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");
    res.write("retry: 3000\n\n");
    const send = (type, d) => res.write(`data: ${JSON.stringify({ type, ...(typeof d === "object" ? d : { valor: d }) })}\n\n`);
    const h = { task: d => send("task", d), task_done: d => send("task_done", { id: d.id, titulo: d.titulo, estado: d.estado }), approval: d => send("approval", d), notification: d => send("notification", d), emergencia: d => send("emergencia", { ativa: d }), automation: d => send("automation", d) };
    h.device_revoked = d => { if (d.id === req.device?.id) res.end(); };
    for (const [k, f] of Object.entries(h)) bus.on(k, f);
    const ping = setInterval(() => res.write(": ping\n\n"), 20000);
    const cleanup = () => { clearInterval(ping); for (const [k, f] of Object.entries(h)) bus.off(k, f); };
    req.on("close", cleanup); res.on("close", cleanup);
  });

  app.use("/api/gestor", r);
  return { nSkills };
}
