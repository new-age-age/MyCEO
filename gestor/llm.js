// ============================================================
// Gestor — cliente de modelo (formato OpenAI, via OmniRoute local)
// Nada de API paga: usa as chaves gratuitas já configuradas no OmniRoute
// (Gemini/NVIDIA). Cadeia de reserva com tempo-limite do 1º token, para a voz
// não travar quando um provedor demora.
// ============================================================

import { localVoiceHeaders, prepareVoiceModel } from "./local-voice.js";

let CFG = {
  baseUrl: "http://127.0.0.1:20128/v1",
  apiKey: "local-omniroute",
  modelos: ["gemini/gemini-3.5-flash", "gemini/gemini-3.1-flash-lite", "gratis"],
  modelosVoz: ["gemini/gemini-3.1-flash-lite", "gemini/gemini-3.5-flash", "gratis"],
  primeiroTokenMs: [9000, 12000, 60000],
  temperatura: 0.5,
  maxTokens: 1200,
};
export function configureLLM(c = {}) { CFG = { ...CFG, ...c }; }
export function llmConfig() { return { ...CFG, apiKey: CFG.apiKey ? "***" : "" }; }

let ultimoModelo = "";
// Disjuntor: modelo que falhou ou demorou vai para o fim da fila por 5 minutos
const penalidade = new Map(); // model -> timestamp até quando está penalizado
const PENA_MS = 5 * 60e3;
function ordenar(lista) {
  const agora = Date.now();
  const ok = lista.filter(m => !(penalidade.get(m) > agora));
  const ruins = lista.filter(m => penalidade.get(m) > agora);
  return [...ok, ...ruins];
}
export function modelHealth() { const a = Date.now(); return Object.fromEntries([...penalidade].map(([m, t]) => [m, t > a ? "penalizado " + Math.round((t - a) / 1000) + "s" : "ok"])); }
export const lastModel = () => ultimoModelo;
// usado pelo catálogo de modelos: modelo que falhou ou ficou lento no teste real vai para o fim da fila
export function penalizar(model, ms = PENA_MS) { penalidade.set(model, Date.now() + ms); }
export function modelosConfigurados() { return { texto: [...(CFG.modelos || [])], voz: [...(CFG.modelosVoz || [])], baseUrl: CFG.baseUrl }; }

// Uma tentativa num modelo: gerador de eventos brutos (lança erro se falhar)
async function* tentativa(model, { messages, tools, maxTokens, ctl }) {
  if(!/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(String(CFG.baseUrl)) || String(CFG.baseUrl).includes(":20128/")) throw Error("Rota legada ou externa indisponivel.");
  const body = { model, stream: true, messages, max_tokens: maxTokens || CFG.maxTokens, temperature: CFG.temperatura, reasoning_effort: "none" };
  if (tools?.length) body.tools = tools;
  const r = await fetch(CFG.baseUrl + "/chat/completions", {
    method: "POST", signal: ctl.signal,
    headers: { "content-type": "application/json", authorization: "Bearer " + CFG.apiKey },
    body: JSON.stringify(body),
  });
  if (!r.ok || !r.body) throw new Error(`modelo ${model} respondeu ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
  const dec = new TextDecoder();
  let buf = "";
  const calls = [];
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const p = line.slice(5).trim();
      if (!p || p === "[DONE]") continue;
      let j; try { j = JSON.parse(p); } catch { continue; }
      if (j.error) throw new Error(j.error.message || "erro do provedor");
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      if (d.content) yield { type: "text", delta: d.content };
      if (d.tool_calls) {
        yield { type: "progress" };
        for (const tc of d.tool_calls) {
          const idx = tc.index ?? calls.length;
          calls[idx] = calls[idx] || { id: tc.id || "call_" + idx, type: "function", function: { name: "", arguments: "" } };
          if (tc.id) calls[idx].id = tc.id;
          if (tc.function?.name) calls[idx].function.name += tc.function.name;
          if (tc.function?.arguments) calls[idx].function.arguments += tc.function.arguments;
        }
      }
    }
  }
  const fc = calls.filter(Boolean);
  if (fc.length) yield { type: "tool_calls", calls: fc };
  yield { type: "end" };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Stream com ferramentas e "hedging": se o 1º modelo não der o primeiro sinal em
// hedgeMs, o próximo da fila é acionado em paralelo; vence quem responder primeiro.
// Eventos: {type:"text",delta} | {type:"tool_calls",calls} | {type:"done",model}
// Segunda passada automática: se nenhum modelo deu sinal (cooldown/429 lento do OmniRoute + modelo
// travado consumiram o prazo), os que falharam ou estouraram o tempo já estão penalizados e vão para o
// fim da fila; uma nova passada começa pelos saudáveis. Incidente real em 05/12/2026: turno do chat
// perdido com "Nenhum modelo respondeu: tempo esgotado" enquanto 3 modelos estavam saudáveis.
export async function* streamChat(opts) {
  try {
    yield* streamChatPassada(opts);
  } catch (e) {
    const voz = opts.canal === "voz";
    if (opts.signal?.aborted || voz || opts._repetida || !/^Nenhum modelo respondeu/.test(e.message)) throw e;
    if (process.env.GESTOR_LOG_LLM) console.log(`[llm] segunda passada após: ${e.message}`);
    yield* streamChatPassada({ ...opts, _repetida: true });
  }
}

async function* streamChatPassada({ messages, tools, signal, maxTokens, modelos, canal }) {
  // MODO DE TESTE (só com a variável GESTOR_LLM_FAKE, usada pela instância de testes na porta 3778):
  // respostas roteirizadas para provar o comportamento do backend com um modelo que mente ou falha.
  if (process.env.GESTOR_LLM_FAKE && canal !== "fundo") { yield* respostaFalsa(); return; }
  if(vozLocalAtiva() && CFG.vozLocal.model==="jays-gemma4-e2b") {
    if(tools?.length)throw Error("Ferramentas gerais exigem roteamento local autorizado; rota legada desativada.");
    if(modelos?.some(m=>m!==CFG.vozLocal.model))throw Error("Modelo externo ou legado indisponivel.");
    const texto=await responderVozLocal(messages,signal,{max:Math.min(maxTokens||400,540)});
    yield {type:"text",delta:texto};yield {type:"done",model:CFG.vozLocal.model};return;
  }
  const lista = ordenar(modelos || (canal === "voz" ? CFG.modelosVoz : CFG.modelos));
  const hedgeMs = canal === "voz" ? (CFG.hedgeVozMs ?? 1200) : (CFG.hedgeMs ?? 6000);
  const limite = CFG.primeiroTokenMs?.[lista.length - 1] ?? 60000;
  const ativos = []; // { model, it, ctl, p }
  let prox = 0, ultimoErro = null;
  const abrir = () => {
    if (prox >= lista.length) return false;
    const model = lista[prox++];
    const ctl = new AbortController();
    const it = tentativa(model, { messages, tools, maxTokens, ctl });
    const a = { model, it, ctl };
    a.p = it.next().then(v => ({ a, v }), e => ({ a, e }));
    ativos.push(a);
    return true;
  };
  const onAbort = () => { ativos.forEach(a => a.ctl.abort()); vencedor?.ctl.abort(); };
  signal?.addEventListener("abort", onAbort);
  const t0 = Date.now();
  let vencedor = null, primeiro = null;
  let timerTotal;
  try {
    // voz: os N primeiros modelos já começam juntos. Medido (probe-ttft2, 3 repetições): o 1º token do mesmo modelo
    // gratuito varia de 0,4 s a 31 s sem relação com o tamanho do pedido; o mínimo de 3 ficou em 1,0–1,5 s.
    const iniciais = canal === "voz" ? Math.max(1, CFG.paralelosVoz ?? 3) : 1;
    for (let i = 0; i < iniciais; i++) abrir();
    while (!vencedor) {
      if (signal?.aborted) throw new Error("cancelado");
      if (!ativos.length && !abrir()) break;
      const espera = ativos.length < lista.length && prox < lista.length ? hedgeMs : Math.max(1000, limite - (Date.now() - t0));
      const r = await Promise.race([...ativos.map(a => a.p), sleep(espera).then(() => null)]);
      if (r === null) {
        if (!abrir() && Date.now() - t0 >= limite) { ultimoErro = new Error("tempo esgotado"); break; }
        continue;
      }
      const { a, v, e } = r;
      ativos.splice(ativos.indexOf(a), 1);
      if (e || v.done || v.value.type === "end") {
        ultimoErro = e || new Error(`modelo ${a.model} não respondeu nada`);
        penalidade.set(a.model, Date.now() + PENA_MS);
        if (process.env.GESTOR_LOG_LLM) console.log(`[llm] ${canal || "texto"} falhou ${a.model} em ${Date.now() - t0} ms: ${String(ultimoErro.message).slice(0, 80)}`);
        abrir(); // falhou: aciona o próximo da fila já, sem esperar o hedge
        continue;
      }
      vencedor = a; primeiro = v.value;
    }
    if (!vencedor) {
      if (signal?.aborted) throw new Error("cancelado");
      // quem ainda estava pendurado sem dar sinal também vai para o fim da fila
      for (const a of ativos) penalidade.set(a.model, Date.now() + PENA_MS);
      throw new Error("Nenhum modelo respondeu: " + (ultimoErro?.message || "?"));
    }
    // cancela os perdedores; modelo lento é penalizado
    for (const a of ativos) { a.ctl.abort(); penalidade.set(a.model, Date.now() + PENA_MS); }
    ativos.length = 0;
    timerTotal = setTimeout(() => vencedor.ctl.abort(), CFG.respostaTotalMs ?? 90000);
    timerTotal.unref?.();
    penalidade.delete(vencedor.model);
    ultimoModelo = vencedor.model;
    if (process.env.GESTOR_LOG_LLM) console.log(`[llm] ${canal || "texto"} venceu ${vencedor.model} 1º sinal ${Date.now() - t0} ms (${primeiro.type})`);
    if (primeiro.type !== "progress") yield primeiro;
    for (;;) {
      let timer;
      const next = vencedor.it.next();
      const { value, done } = await Promise.race([next, new Promise((_,reject) => { timer = setTimeout(() => { vencedor.ctl.abort(); reject(new Error("Modelo parou de responder durante a geracao")); }, CFG.inatividadeStreamMs ?? 20000); })]).finally(() => clearTimeout(timer));
      if (done || value.type === "end") break;
      if (value.type !== "progress") yield value;
    }
    yield { type: "done", model: vencedor.model };
  } catch (e) {
    if (signal?.aborted) throw new Error("cancelado");
    throw e;
  } finally {
    clearTimeout(timerTotal);
    if (vencedor) vencedor.ctl.abort();
    signal?.removeEventListener("abort", onAbort);
    for (const a of ativos) a.ctl.abort();
  }
}

async function* respostaFalsa() {
  const fs = await import("fs");
  const arq = process.env.GESTOR_LLM_FAKE;
  let fila = []; try { fila = JSON.parse(fs.readFileSync(arq, "utf8")); } catch {}
  const r = fila.shift() || { text: "(roteiro de teste vazio)" };
  fs.writeFileSync(arq, JSON.stringify(fila));
  if (r.falha) throw new Error(r.falha);
  if (r.text) for (const pedaco of r.text.match(/\S+\s*/g) || []) yield { type: "text", delta: pedaco };
  if (r.tool_calls) yield { type: "tool_calls", calls: r.tool_calls.map((c, i) => ({ id: "fake_" + Date.now() + "_" + i, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args || {}) } })) };
  yield { type: "done", model: "teste/roteiro" };
}

// Chamada simples (sem stream) para tarefas de fundo: resumos, extração, revisão
export async function complete({ messages, maxTokens = 800, json = false, signal, modelos }) {
  let txt = "";
  if(vozLocalAtiva() && CFG.vozLocal.model==="jays-gemma4-e2b") {
    if(modelos?.some(m=>m!==CFG.vozLocal.model))throw Error("Modelo externo ou legado indisponivel.");
    const compact=messages.map(m=>({...m,content:m.content.length>3800 ? m.content.slice(0,1500)+'\n…\n'+m.content.slice(-2200) : m.content}));
    txt=await responderVozLocal(compact,signal,{max:Math.min(maxTokens,540),json:json&&!messages[0].content.includes('lista vazia')});
  } else for await (const ev of streamChat({ messages, maxTokens, signal, modelos, canal: "fundo" })) if (ev.type === "text") txt += ev.delta;
  if (!json) return txt.trim();
  const m = txt.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  try { return JSON.parse(m ? m[0] : txt); } catch { return null; }
}

export function vozLocalAtiva() { return CFG.vozLocal?.enabled === true && !process.env.GESTOR_LLM_FAKE; }
export async function usarModeloLocalNoChat() {
  if (!vozLocalAtiva() || !CFG.vozLocal.binary) return false;
  if(CFG.vozLocal.model==="jays-gemma4-e2b")return true;
  try {
    const r = await fetch(CFG.baseUrl + "/models", {
      headers: { authorization: "Bearer " + CFG.apiKey },
      signal: AbortSignal.timeout(1500),
    });
    return !r.ok;
  } catch { return true; }
}
export function aquecerModeloVoz() {
  return vozLocalAtiva() ? prepareVoiceModel(CFG.vozLocal) : Promise.resolve();
}

import {reservar} from './local-voice.js';
export async function responderVozLocal(messages,signal,{max=200,delta,json=false}={}){
  const cfg=CFG.vozLocal;
  const soltar=reservar();
  try{
    signal?.throwIfAborted();
    await aquecerModeloVoz();
    signal?.throwIfAborted();
    const timeout=AbortSignal.timeout(115000);
    const r=await fetch(cfg.baseUrl+'/chat/completions',{
      method:'POST',signal:signal?AbortSignal.any([timeout,signal]):timeout,
      headers:{'content-type':'application/json',...(cfg.binary?localVoiceHeaders():{})},
      body:JSON.stringify({model:cfg.model,messages,stream:!!delta,temperature:0.18,max_tokens:max,
       ...(json?{response_format:{type:'json_object'}}:{})})
    });
    if(!r.ok)throw Error('Modelo local HTTP '+r.status);
    let text='',done=false;
    if(!delta)text=(await r.json()).choices?.[0]?.message?.content||'';
    else{
      let buf='';const decoder=new TextDecoder();
      for await(const chunk of r.body){
        buf+=decoder.decode(chunk,{stream:true});
        const lines=buf.split('\n');buf=lines.pop();
        for(const line of lines){
          if(!line.startsWith('data:'))continue;
          const data=line.slice(5).trim();
          if(data==='[DONE]'){done=true;continue}
          if(!data)continue;
          const item=JSON.parse(data);
          if(item.error)throw Error('Falha durante a geração local.');
          const choice=item.choices?.[0],part=choice?.delta?.content;
          if(part){text+=part;delta(part)}
          if(choice?.finish_reason)done=true;
        }
      }
      if(!done)throw Error('O modelo interrompeu a resposta.');
    }
    if(!text.trim())throw Error('O modelo local não retornou texto.');
    ultimoModelo=cfg.model;
    return text.trim();
  }finally{soltar()}
}

export async function selecionarFerramentaLocal(texto, defs, signal) {
  const cfg=CFG.vozLocal;
  if(!vozLocalAtiva() || !cfg?.binary || !/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(cfg.baseUrl))throw Error("Modelo local indisponivel");
  if(!Array.isArray(defs)||!defs.length||defs.length>5)throw Error("Ferramentas locais invalidas");
  const soltar=reservar();
  try {
    signal?.throwIfAborted();await aquecerModeloVoz();signal?.throwIfAborted();
    const timeout=AbortSignal.timeout(115000);
    const r=await fetch(cfg.baseUrl+"/chat/completions",{method:"POST",headers:{...localVoiceHeaders(),"content-type":"application/json"},signal:signal?AbortSignal.any([timeout,signal]):timeout,
      body:JSON.stringify({model:cfg.model,messages:[{role:"system",content:"Selecione uma unica ferramenta de consulta somente se a pessoa pediu dados atuais. Nao use ferramenta para perguntas conceituais ou pedidos de alteracao. Nunca invente resultados."},{role:"user",content:String(texto).slice(0,1000)}],tools:defs,tool_choice:"auto",stream:false,temperature:0.18,max_tokens:100})});
    if(!r.ok)throw Error("Consulta local HTTP "+r.status);
    const j=await r.json();const calls=j.choices?.[0]?.message?.tool_calls||[];
    if(calls.length!==1)return null;
    const f=calls[0].function;if(!defs.some(d=>d.function.name===f?.name))return null;
    let args;try{args=JSON.parse(f.arguments||"{}")}catch{return null}
    if(!args||Array.isArray(args)||typeof args!=="object"||Object.keys(args).length)return null;
    ultimoModelo=cfg.model;return [f.name,{}];
  }finally{soltar();}
}
