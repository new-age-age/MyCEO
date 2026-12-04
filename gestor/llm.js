// ============================================================
// Gestor — cliente de modelo (formato OpenAI, via OmniRoute local)
// Nada de API paga: usa as chaves gratuitas já configuradas no OmniRoute
// (Gemini/NVIDIA). Cadeia de reserva com tempo-limite do 1º token, para a voz
// não travar quando um provedor demora.
// ============================================================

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
  const onAbort = () => ativos.forEach(a => a.ctl.abort());
  signal?.addEventListener("abort", onAbort);
  const t0 = Date.now();
  let vencedor = null, primeiro = null;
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
    penalidade.delete(vencedor.model);
    ultimoModelo = vencedor.model;
    if (process.env.GESTOR_LOG_LLM) console.log(`[llm] ${canal || "texto"} venceu ${vencedor.model} 1º sinal ${Date.now() - t0} ms (${primeiro.type})`);
    if (primeiro.type !== "progress") yield primeiro;
    for (;;) {
      const { value, done } = await vencedor.it.next();
      if (done || value.type === "end") break;
      if (value.type !== "progress") yield value;
    }
    yield { type: "done", model: vencedor.model };
  } catch (e) {
    if (signal?.aborted) throw new Error("cancelado");
    throw e;
  } finally {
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
  for await (const ev of streamChat({ messages, maxTokens, signal, modelos, canal: "fundo" })) if (ev.type === "text") txt += ev.delta;
  if (!json) return txt.trim();
  const m = txt.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  try { return JSON.parse(m ? m[0] : txt); } catch { return null; }
}
