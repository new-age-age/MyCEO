// ============================================================
// Teste REAL da conversa por voz completa (P1-VOZ-METRICAS)
// Sobe o servidor de teste (porta 3781, cópia do banco em pasta temporária,
// GESTOR_SEM_MONITOR=1), faz login, abre /ws/voz e fala com o Gestor usando
// áudio PCM 16 kHz gerado pelo próprio Piper local. Tudo gratuito e local
// (Silero VAD, Parakeet ASR, Piper TTS; modelo de linguagem do combo gratuito).
//
// Fase 1 (respostas roteirizadas GESTOR_LLM_FAKE, para medir só a voz):
//  (a) reconhecimento: ≥ 80% das palavras-chave de cada frase no texto transcrito;
//  (c) ruído do áudio de resposta: pico ≤ -1 dBFS, 0 amostras saturadas,
//      RMS do silêncio inicial/final ≤ -50 dBFS (sem chiado);
//  (d) barge-in: fala durante a resposta → stop_audio em ≤ 700 ms e nenhum
//      áudio da resposta interrompida enviado depois;
//  (e) 15 turnos seguidos sem erro, latência (mediana dos 3 últimos) ≤ 1,5x a
//      dos 3 primeiros, memória do servidor +≤ 150 MB;
//  (f) recuperação: worker ASR derrubado no meio da sessão → a mesma sessão se
//      recupera e a sessão seguinte funciona;
//  (g) eco: portão de eco (VAD com limiar maior) ignora eco fraco enquanto o
//      Gestor fala, sem bloquear o barge-in; cliente pede AEC/NS/AGC.
// Fase 2 (modelo gratuito REAL, ferramentas bloqueadas pela emergência no banco temporário):
//  (b) latência fim-da-fala → 1º áudio de resposta; meta mediana ≤ 3,5 s.
// Grava evidencias/resultado-voz-conversa.json. Código 0 só se todos passarem.
// ============================================================
import { spawn, spawnSync, execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import WebSocket from "ws";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTA = Number(process.env.PORTA_TESTE_VOZ || 3781);
const BASE = `http://127.0.0.1:${PORTA}`;
const SR = 16000;
const EVID = path.join(RAIZ, "evidencias", "resultado-voz-conversa.json");
const LIMITE_TOTAL_MS = 20 * 60e3;
const t0Geral = Date.now();
setTimeout(() => { console.error("ERRO: limite total de 20 min"); finalizar(1, "limite de tempo"); }, LIMITE_TOTAL_MS).unref();

const itens = [];
const medidas = {};
const conf = (item, ok, extra = "") => { itens.push({ item, ok: !!ok, extra }); console.log(`${ok ? "PASSOU" : "FALHOU"} — ${item}${extra ? " (" + extra + ")" : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mediana = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
const db = v => +(20 * Math.log10(v || 1e-9)).toFixed(1);

// ---------- Piper local: gera a "fala da CEO" em 16 kHz ----------
async function carregarPiper() {
  const require = createRequire(path.join(RAIZ, "package.json"));
  const sherpa = require("sherpa-onnx-node");
  const M = path.join(RAIZ, "models");
  const dir = fs.readdirSync(M).filter(d => d.startsWith("vits-piper")).sort((a, b) => a.includes("int8") - b.includes("int8"))[0];
  const tts = await sherpa.OfflineTts.createAsync({
    model: { vits: { model: path.join(M, dir, fs.readdirSync(path.join(M, dir)).find(f => f.endsWith(".onnx"))), tokens: path.join(M, dir, "tokens.txt"), dataDir: path.join(M, dir, "espeak-ng-data") }, numThreads: 2, provider: "cpu" },
    maxNumSentences: 1,
  });
  const cache = new Map();
  return async texto => {
    if (cache.has(texto)) return cache.get(texto);
    const a = await tts.generateAsync({ text: texto, sid: 0, speed: 1.0 });
    const rs = new sherpa.LinearResampler(a.sampleRate, SR);
    const out = rs.resample(Float32Array.from(a.samples));
    const pcm = new Int16Array(out.length);
    for (let i = 0; i < out.length; i++) { const v = Math.max(-1, Math.min(1, out[i] * 0.8)); pcm[i] = v < 0 ? v * 32768 : v * 32767; }
    cache.set(texto, pcm);
    return pcm;
  };
}

// análise de um trecho de áudio de resposta (PCM16)
function analisar(pcm) {
  let pico = 0, clip = 0;
  for (const v of pcm) { const a = Math.abs(v); if (a > pico) pico = a; if (a >= 32700) clip++; }
  const lim = 32768 * Math.pow(10, -40 / 20);           // início/fim do som
  let ini = 0; while (ini < pcm.length && Math.abs(pcm[ini]) < lim) ini++;
  let fim = pcm.length; while (fim > 0 && Math.abs(pcm[fim - 1]) < lim) fim--;
  const rms = (a, b) => { if (b - a < 160) return null; let s = 0; for (let i = a; i < b; i++) s += pcm[i] * pcm[i]; return db(Math.sqrt(s / (b - a)) / 32768); }; // ≥ 10 ms
  return { picoDb: db(pico / 32768), clip, rmsIni: rms(0, ini), rmsFim: rms(fim, pcm.length) };
}

// ---------- servidor de teste ----------
let srv = null, dados = null, logSrv = "";
async function iniciarServidor({ fake, emergencia }) {
  dados = fs.mkdtempSync(path.join(os.tmpdir(), "jays-voz-conversa-"));
  const origem = process.env.JAYS_DB_ORIGEM && fs.existsSync(process.env.JAYS_DB_ORIGEM) ? process.env.JAYS_DB_ORIGEM : path.join(RAIZ, "data", "gestor.db");
  const destino = path.join(dados, "gestor.db").replace(/\\/g, "/");
  if (fs.existsSync(origem)) spawnSync(process.execPath, ["-e", `new (require("node:sqlite").DatabaseSync)(${JSON.stringify(origem)},{readOnly:true}).exec("VACUUM INTO '${destino}'")`], { encoding: "utf8" });
  if (emergencia && fs.existsSync(destino)) {
    // modelo REAL sem efeitos colaterais: ferramentas bloqueadas pela emergência (só no banco temporário)
    spawnSync(process.execPath, ["-e", `const d=new (require("node:sqlite").DatabaseSync)(${JSON.stringify(destino)});d.prepare("INSERT INTO settings(chave,valor) VALUES('emergencia','true') ON CONFLICT(chave) DO UPDATE SET valor='true'").run()`], { encoding: "utf8" });
  }
  const env = { ...process.env, JAYS_PORT: String(PORTA), GESTOR_DATA_DIR: dados, GESTOR_SEM_MONITOR: "1", GESTOR_VOZ_TESTE: "1", GESTOR_LOG_LLM: "1" };
  delete env.GESTOR_LLM_FAKE;
  if (fake) env.GESTOR_LLM_FAKE = path.join(dados, "roteiro-llm.json");
  logSrv = "";
  srv = spawn(process.execPath, ["server.js"], { cwd: RAIZ, env, windowsHide: true });
  srv.stdout.on("data", d => logSrv += d); srv.stderr.on("data", d => logSrv += d);
  const t = Date.now();
  for (;;) {
    if (Date.now() - t > 40000) throw new Error("servidor não subiu: " + logSrv.slice(-400));
    try { if ((await fetch(BASE + "/healthz")).ok) break; } catch {}
    await sleep(500);
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"));
  const lg = await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ senha: cfg.senha, aparelho: "Teste de conversa por voz" }) });
  const cookie = (lg.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw new Error("login falhou: " + lg.status);
  return cookie;
}
async function pararServidor() {
  if (srv) { try { execFileSync("taskkill", ["/pid", String(srv.pid), "/t", "/f"], { stdio: "ignore" }); } catch { try { srv.kill(); } catch {} } srv = null; }
  await sleep(800);
  if (dados) { try { fs.rmSync(dados, { recursive: true, force: true }); } catch {} dados = null; }
}
function memoriaServidorMB() {
  try {
    const o = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${srv.pid}).WorkingSet64`], { encoding: "utf8" });
    return Math.round(Number(o.trim()) / 1048576);
  } catch { return NaN; }
}
const roteiro = textos => fs.writeFileSync(path.join(dados, "roteiro-llm.json"), JSON.stringify(textos.map(text => ({ text }))));

// ---------- cliente de voz (simula o celular) ----------
function abrirWs(cookie) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORTA}/ws/voz`, { headers: { cookie } });
    ws.log = [];                                          // {t, m} ou {t, bin:{epoch, sr, pcm}}
    ws.on("message", (d, bin) => {
      if (bin) { const b = Buffer.from(d); ws.log.push({ t: Date.now(), bin: { epoch: b.readUInt32LE(0), sr: b.readUInt32LE(4), pcm: new Int16Array(b.buffer.slice(b.byteOffset + 8, b.byteOffset + b.length)) } }); return; }
      try { ws.log.push({ t: Date.now(), m: JSON.parse(d.toString()) }); } catch {}
    });
    ws.esperar = async (pred, desde = 0, ms = 60000) => {
      const t = Date.now();
      for (;;) {
        for (let i = desde; i < ws.log.length; i++) if (ws.log[i].m && pred(ws.log[i].m)) return { ...ws.log[i], i };
        if (Date.now() - t > ms) throw new Error("tempo esgotado esperando mensagem do Gestor");
        if (ws.readyState > 1) throw new Error("conexão de voz fechada");
        await sleep(20);
      }
    };
    ws.on("open", () => res(ws));
    ws.on("error", rej);
  });
}
// envia a fala em tempo real (blocos de 40 ms) + silêncio final; devolve o instante do fim da voz
async function falar(ws, pcm, { silencioMs = 1300, aoComecar } = {}) {
  const n = Math.round(SR * 0.04);
  const lim = 32768 * Math.pow(10, -40 / 20);
  let ultimo = pcm.length - 1; while (ultimo > 0 && Math.abs(pcm[ultimo]) < lim) ultimo--;
  let primeiro = 0; while (primeiro < pcm.length && Math.abs(pcm[primeiro]) < lim) primeiro++;
  const todo = new Int16Array(pcm.length + Math.round(SR * silencioMs / 1000)); todo.set(pcm);
  const inicio = Date.now();
  let tFimVoz = 0, tIniVoz = 0;
  for (let o = 0, k = 0; o < todo.length; o += n, k++) {
    if (ws.readyState !== 1) break;
    const alvo = inicio + k * 40; const d = alvo - Date.now(); if (d > 0) await sleep(d);
    ws.send(Buffer.from(todo.buffer, o * 2, Math.min(n, todo.length - o) * 2), { binary: true });
    if (!tIniVoz && o + n > primeiro) { tIniVoz = Date.now(); aoComecar?.(tIniVoz); }
    if (!tFimVoz && o + n > ultimo) tFimVoz = Date.now() + Math.round(((ultimo - o) / SR) * 1000);
  }
  return { tIniVoz, tFimVoz };
}
// turno completo como o celular faz: fala, recebe texto/áudio, avisa fim da reprodução
async function turno(ws, frase, piper) {
  const desde = ws.log.length;
  const pcm = await piper(frase);
  const { tFimVoz } = await falar(ws, pcm);
  const user = await ws.esperar(m => m.type === "user", desde, 30000);
  const done = await ws.esperar(m => m.type === "assistant_done" || m.type === "error", desde, 90000);
  if (done.m.type === "error") {
    // deixa o aviso falado do erro terminar e libera a sessão, para não vazar áudio no turno seguinte
    for (let t = Date.now(); Date.now() - t < 15000; await sleep(100)) { const ult = [...ws.log].reverse().find(e => e.bin); if (!ult || Date.now() - ult.t > 1500) break; }
    const ep = ws.log.slice(desde).filter(e => e.bin).map(e => e.bin.epoch);
    if (ep.length) ws.send(JSON.stringify({ type: "playback_end", epoch: Math.max(...ep) }));
    await ws.esperar(m => m.type === "state" && m.state === "ouvindo", desde, 5000).catch(() => {});
    throw new Error("erro no turno: " + done.m.error);
  }
  // aguarda o fim do envio de áudio (1,2 s sem binários)
  for (let t = Date.now(); ; ) {
    const ult = [...ws.log].reverse().find(e => e.bin);
    if (ult && ult.t > tFimVoz && Date.now() - ult.t > 1200 && Date.now() - done.t > 1200) break;
    if (Date.now() - t > 60000) throw new Error("sem áudio de resposta");
    await sleep(50);
  }
  const bins = ws.log.slice(desde).filter(e => e.bin && e.t >= user.t); // só o áudio deste turno
  const met = ws.log.slice(desde).find(e => e.m?.type === "metrics")?.m || {};
  const epoch = Math.max(...bins.map(b => b.bin.epoch));
  ws.send(JSON.stringify({ type: "playback_end", epoch }));
  await ws.esperar(m => m.type === "state" && m.state === "ouvindo", desde, 5000).catch(() => {});
  return { transcrito: user.m.text, latMs: bins[0].t - tFimVoz, servidor: met, bins, resposta: done.m.text };
}
function acertoChaves(transcrito, chaves) {
  const sing = w => w.replace(/s$/, ""); // singular e plural contam como a mesma palavra (venda = vendas)
  const t = new Set(norm(transcrito).map(sing));
  return chaves.filter(c => t.has(sing(c))).length / chaves.length;
}

let codigo = 1;
async function finalizar(c, erro) {
  codigo = c;
  try { await pararServidor(); } catch {}
  const r = { quando: new Date().toISOString(), duracaoS: Math.round((Date.now() - t0Geral) / 1000), todosPassaram: c === 0, itens, medidas, ...(erro ? { erro } : {}) };
  fs.writeFileSync(EVID, JSON.stringify(r, null, 2));
  console.log("Evidência gravada em", EVID);
  console.log(c === 0 ? "RESULTADO: TODOS OS ITENS PASSARAM" : "RESULTADO: FALHOU");
  process.exit(c);
}

// ================================ main ================================
try {
  const piper = await carregarPiper();
  const FRASES = [
    { frase: "Bom dia, tudo certo com o projeto de hoje?", chaves: ["bom", "dia", "tudo", "certo", "projeto", "hoje"] },
    { frase: "Qual é a próxima reunião da equipe?", chaves: ["qual", "proxima", "reuniao", "equipe"] },
    { frase: "O relatório de vendas já está pronto?", chaves: ["relatorio", "vendas", "esta", "pronto"] },
    { frase: "Lembre de ligar para o fornecedor amanhã.", chaves: ["lembre", "ligar", "fornecedor", "amanha"] },
    { frase: "Quantas tarefas estão abertas agora?", chaves: ["quantas", "tarefas", "estao", "abertas", "agora"] },
  ];
  const RESP = "Certo, já anotei. Está tudo em ordem por aqui.";

  // ===================== FASE 1: voz com respostas roteirizadas =====================
  console.log("Fase 1: servidor de teste com respostas roteirizadas na porta", PORTA);
  let cookie = await iniciarServidor({ fake: true });
  roteiro(Array(80).fill(RESP));
  let ws = await abrirWs(cookie);
  ws.send(JSON.stringify({ type: "start" }));
  const ready = await ws.esperar(m => m.type === "ready" || m.type === "error", 0, 120000);
  if (ready.m.type === "error") throw new Error(ready.m.error);
  medidas.preparoVozMs = ready.m.ms;
  console.log("Sessão de voz pronta em", ready.m.ms, "ms");

  // (a) + (c): 5 frases
  const acertos = [], analises = [];
  for (const f of FRASES) {
    const r = await turno(ws, f.frase, piper);
    const ac = acertoChaves(r.transcrito, f.chaves);
    acertos.push({ frase: f.frase, transcrito: r.transcrito, acerto: +ac.toFixed(2) });
    for (const b of r.bins) analises.push(analisar(b.bin.pcm));
    console.log(`  "${f.frase}" → "${r.transcrito}" (${Math.round(ac * 100)}%, 1º áudio em ${r.latMs} ms)`);
  }
  medidas.reconhecimento = acertos;
  conf("(a) reconhecimento ≥ 80% das palavras-chave em cada frase", acertos.every(a => a.acerto >= 0.8), acertos.map(a => Math.round(a.acerto * 100) + "%").join(", "));
  const pior = { picoDb: Math.max(...analises.map(a => a.picoDb)), clip: analises.reduce((s, a) => s + a.clip, 0), rmsSilencio: Math.max(...analises.flatMap(a => [a.rmsIni, a.rmsFim]).filter(v => v !== null)) };
  medidas.ruido = { trechos: analises.length, ...pior };
  conf("(c) ruído: pico ≤ -1 dBFS, 0 saturadas, silêncio ≤ -50 dBFS", pior.picoDb <= -1 && pior.clip === 0 && pior.rmsSilencio <= -50, `pico ${pior.picoDb} dBFS, saturadas ${pior.clip}, silêncio ${pior.rmsSilencio} dBFS em ${analises.length} trechos`);

  // (g) eco: o próprio áudio do Gestor devolvido FRACO ao microfone enquanto ele fala não dispara fala
  {
    roteiro(["Vou ler o resumo completo. Primeiro, as vendas cresceram neste mês. Segundo, a equipe concluiu as entregas. Terceiro, não há pendências urgentes. Quarto, o caixa está estável."]);
    const desde = ws.log.length;
    await falar(ws, await piper("Me dê o resumo do mês."));
    const b1 = await (async () => { for (let t = Date.now(); Date.now() - t < 30000; await sleep(20)) { const e = ws.log.slice(desde).find(e => e.bin); if (e) return e; } throw new Error("sem resposta para o teste de eco"); })();
    // eco: o áudio de resposta reamostrado para 16 kHz e atenuado ~30 dB (residual após o AEC do aparelho)
    const src = b1.bin.pcm, fator = b1.bin.sr / SR, eco = new Int16Array(Math.floor(src.length / fator));
    for (let i = 0; i < eco.length; i++) eco[i] = src[Math.floor(i * fator)] * 0.03;
    const dEco = ws.log.length;
    await falar(ws, eco, { silencioMs: 300 });
    const disparou = ws.log.slice(dEco).some(e => e.m && (e.m.type === "duck" || e.m.type === "stop_audio" || e.m.type === "user"));
    const picoEco = db(Math.max(...eco.map(Math.abs)) / 32768);
    medidas.eco = { picoEcoDbfs: picoEco, disparouFala: disparou };
    conf("(g) eco fraco do alto-falante é ignorado enquanto o Gestor fala", !disparou, `eco com pico ${picoEco} dBFS; disparou=${disparou}`);
    // (d) barge-in: a CEO fala por cima (voz normal) → para o áudio
    let tIni = 0;
    const dB = ws.log.length;
    const pInt = falar(ws, await piper("Espera, para um pouco, quero perguntar outra coisa."), { aoComecar: t => (tIni = t) });
    const stop = await ws.esperar(m => m.type === "stop_audio", dB, 15000).catch(() => null);
    await pInt;
    const bargeMs = stop ? stop.t - tIni : null;
    medidas.parciaisBargeIn = (logSrv.match(/\[asr\] parcial[^\r\n]*ocupado=true[^\r\n]*/g) || []).slice(-6);
    for (const l of medidas.parciaisBargeIn) console.log("  " + l);
    const epocaVelha = stop ? stop.m.epoch - 1 : -1;
    await sleep(1500);
    const vazou = stop ? ws.log.slice(stop.i).filter(e => e.bin && e.bin.epoch <= epocaVelha && e.t > stop.t + 50).length : -1;
    const duck = ws.log.slice(dB).find(e => e.m?.type === "duck");
    medidas.bargeIn = { stopAudioMs: bargeMs, duckMs: duck ? duck.t - tIni : null, audioVelhoDepoisDoStop: vazou };
    conf("(d) barge-in para o áudio em ≤ 700 ms sem vazar áudio da resposta interrompida", bargeMs !== null && bargeMs <= 700 && vazou === 0, `stop_audio em ${bargeMs} ms; volume reduzido em ${medidas.bargeIn.duckMs} ms; áudio velho depois=${vazou}`);
    // a fala de interrupção vira um turno normal: espera concluir e libera o estado
    const done = await ws.esperar(m => m.type === "assistant_done", dB, 60000).catch(() => null);
    await sleep(1500);
    const bins = ws.log.slice(dB).filter(e => e.bin);
    if (bins.length) ws.send(JSON.stringify({ type: "playback_end", epoch: Math.max(...bins.map(b => b.bin.epoch)) }));
    await sleep(500);
    medidas.bargeIn.turnoDepois = done ? "respondido" : "sem resposta";
  }

  // (e) conversa longa: 15 turnos
  {
    roteiro(Array(40).fill(RESP));
    global.gc?.();
    const mem0 = memoriaServidorMB();
    const lats = [];
    let erros = 0;
    for (let i = 0; i < 15; i++) {
      try { const r = await turno(ws, FRASES[i % FRASES.length].frase, piper); lats.push(r.latMs); }
      catch (e) { erros++; console.log("  erro no turno", i + 1, e.message); }
    }
    const mem1 = memoriaServidorMB();
    const ini = mediana(lats.slice(0, 3)), fim = mediana(lats.slice(-3));
    medidas.conversaLonga = { turnos: 15, erros, latenciasMs: lats, medianaInicioMs: ini, medianaFimMs: fim, primeiroMs: lats[0], ultimoMs: lats.at(-1), memoriaInicioMB: mem0, memoriaFimMB: mem1, crescimentoMB: mem1 - mem0, medianaPipelineMs: mediana(lats) };
    conf("(e) 15 turnos sem erro, latência final ≤ 1,5x a inicial, memória +≤ 150 MB", erros === 0 && lats.length === 15 && fim <= ini * 1.5 && mem1 - mem0 <= 150, `erros ${erros}; mediana início ${ini} ms → fim ${fim} ms; memória ${mem0} → ${mem1} MB`);
  }

  // (f) recuperação após o worker ASR cair
  {
    const dK = ws.log.length;
    ws.send(JSON.stringify({ type: "_teste_matar_asr" }));
    const morto = await ws.esperar(m => m.type === "_teste_asr_morto", dK, 15000);
    // mesma sessão: o próximo áudio dispara a recarga; depois a CEO fala de novo
    await falar(ws, new Int16Array(SR * 0.5), { silencioMs: 0 });
    let mesma = null;
    for (let t = Date.now(); Date.now() - t < 60000 && !mesma; ) {
      await sleep(3000);
      try { mesma = await turno(ws, FRASES[0].frase, piper); } catch (e) { console.log("  mesma sessão ainda recarregando:", e.message); }
    }
    ws.close(); await sleep(500);
    // sessão seguinte
    ws = await abrirWs(cookie);
    ws.send(JSON.stringify({ type: "start" }));
    const rd = await ws.esperar(m => m.type === "ready" || m.type === "error", 0, 120000);
    let seguinte = null;
    if (rd.m.type === "ready") seguinte = await turno(ws, FRASES[2].frase, piper).catch(e => ({ erro: e.message }));
    const okSeg = seguinte && !seguinte.erro && acertoChaves(seguinte.transcrito, FRASES[2].chaves) >= 0.8 && seguinte.bins.length > 0;
    const okMesma = mesma && acertoChaves(mesma.transcrito, FRASES[0].chaves) >= 0.8;
    medidas.recuperacao = { workerDerrubado: morto.m.morto, mesmaSessao: mesma ? mesma.transcrito : null, sessaoSeguinte: seguinte?.transcrito ?? seguinte?.erro ?? rd.m.error };
    conf("(f) recuperação: ASR derrubado → mesma sessão e sessão seguinte funcionam", morto.m.morto && okMesma && okSeg, `mesma sessão: "${medidas.recuperacao.mesmaSessao}"; seguinte: "${medidas.recuperacao.sessaoSeguinte}"`);
    ws.close();
  }

  // eco no cliente: getUserMedia com AEC/NS/AGC e atenuação ao falar por cima
  {
    const cli = fs.readFileSync(path.join(RAIZ, "public", "voice.js"), "utf8");
    const aec = /echoCancellation:\s*true/.test(cli) && /noiseSuppression:\s*true/.test(cli) && /autoGainControl:\s*true/.test(cli);
    const duckCli = /case "duck"[^\n]*setTargetAtTime\(0\.\d+/.test(cli);
    conf("(g) cliente pede echoCancellation, noiseSuppression e autoGainControl e baixa o volume no barge-in", aec && duckCli);
  }
  await pararServidor();

  // ===================== FASE 2: latência com o modelo gratuito REAL =====================
  console.log("Fase 2: modelo gratuito real (ferramentas bloqueadas por emergência no banco temporário)");
  cookie = await iniciarServidor({ fake: false, emergencia: true });
  ws = await abrirWs(cookie);
  ws.send(JSON.stringify({ type: "start" }));
  const rd2 = await ws.esperar(m => m.type === "ready" || m.type === "error", 0, 120000);
  if (rd2.m.type === "error") throw new Error(rd2.m.error);
  const reais = [];
  for (const f of [FRASES[0], FRASES[1], FRASES[3]]) {
    try {
      const r = await turno(ws, f.frase, piper);
      reais.push({ frase: f.frase, latMs: r.latMs, servidorPrimeiroAudioMs: r.servidor.primeiroAudio, primeiroTextoMs: r.servidor.primeiroTexto, asrMs: r.servidor.asrMs, resposta: String(r.resposta || "").slice(0, 120) });
      console.log(`  real: 1º áudio ${r.latMs} ms após o fim da fala (servidor: ${r.servidor.primeiroAudio} ms após o reconhecimento; 1º token ${r.servidor.primeiroTexto} ms)`);
    } catch (e) { reais.push({ frase: f.frase, erro: e.message }); console.log("  erro:", e.message); }
  }
  ws.close();
  const latReal = reais.filter(r => r.latMs !== undefined).map(r => r.latMs);
  medidas.latenciaReal = { turnos: reais, medianaMs: mediana(latReal), metaMs: 3500, llm: (logSrv.match(/\[llm\][^\r\n]*/g) || []).slice(-20) };
  medidas.latenciaReal.asr = (logSrv.match(/\[asr\] final[^\r\n]*/g) || []).slice(-6);
  for (const l of [...medidas.latenciaReal.asr, ...medidas.latenciaReal.llm]) console.log("  " + l);
  conf("(b) latência fim-da-fala → 1º áudio (modelo gratuito real): mediana ≤ 3,5 s", latReal.length === 3 && mediana(latReal) <= 3500, `mediana ${mediana(latReal)} ms; turnos ${latReal.join(", ")} ms`);

  await finalizar(itens.every(i => i.ok) ? 0 : 1);
} catch (e) {
  console.error("ERRO:", e.message);
  if (logSrv) console.error("log do servidor (fim):", logSrv.slice(-600));
  itens.push({ item: "fluxo completo", ok: false, extra: e.message });
  await finalizar(1, e.message);
}
