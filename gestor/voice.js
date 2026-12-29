import {controleDoDispositivo,listApprovals} from './permissions.js';
// ============================================================
// Gestor — conversa por voz em tempo real (pipeline em cascata, como o OpenLive)
// celular (mic, cancelamento de eco/ruído do aparelho) ⇄ WebSocket ⇄ PC
//   VAD + ASR em streaming (thread)  →  Gestor (modelo + ferramentas)  →  TTS Piper por frase
// Barge-in: ao detectar fala durante a resposta, abaixa o volume na hora e
// interrompe assim que surgem palavras (com filtro de eco da própria voz).
// ============================================================
import { Worker } from "worker_threads";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";
import { gestorTurn, consolidate } from "./brain.js";
import { aquecerConversa } from "./dialogo.js";
import { MAIN, addMessage } from "./memory.js";
import { soLeitura } from "./tasks.js";
import { releaseVoiceModel } from "./local-voice.js";
import { bus } from "./permissions.js";
import { audit, db, now } from "./db.js";

const require = createRequire(import.meta.url);
const sherpa = require("sherpa-onnx-node");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS = path.join(__dirname, "..", "models");

let CFG = { manterCarregadoMin: 60, fimSilencioMs: 750, velocidade: 1.05, voz: "pt_BR-faber-medium", threadsAsr: 3 };
export function configureVoice(c = {}) { CFG = { ...CFG, ...c }; }

// ---------- Motores (carregados sob demanda, liberados quando ociosos) ----------
let asrWorker = null, asrReady = null, asrReject = null, asrPronto = false, tts = null, ttsReady = null, ttsReject = null, unloadTimer = null;
const asrListeners = new Set();

export function voiceModelsPresent() {
  try {
    const d = fs.readdirSync(MODELS);
    return d.includes("silero_vad.onnx") && d.some(x => x.includes("parakeet")) && d.some(x => x.startsWith("vits-piper"));
  } catch { return false; }
}

export function warmEngines() {
  clearTimeout(unloadTimer);
  if (!asrReady) {
    asrPronto = false;
    const worker = new Worker(path.join(__dirname, "voice-asr-worker.js"), { workerData: { modelsDir: MODELS } });
    asrWorker = worker;
    let esteReject = null;
    const promessa = new Promise((res, rej) => {
      asrReject = rej; esteReject = rej;
      const onMsg = m => { if (m.type === "ready") { worker.off("message", onMsg); asrReject = null; asrPronto = true; res(m.ms); } else if (m.type === "error") rej(new Error(m.error)); };
      worker.on("message", onMsg);
      worker.on("error", e => { if (asrReady === promessa) asrReady = null; rej(e); });
    });
    asrReady = promessa;
    worker.on("message", m => { for (const l of asrListeners) l(m); });
    worker.on("exit", code => {
      // rejeita somente se esta promessa ainda for a atual (o worker pode ter sido descartado)
      if (asrReady === promessa && esteReject) {
        try { esteReject(new Error(`o reconhecimento de voz encerrou durante a carga (código ${code})`)); } catch {}
        asrWorker = null; asrReady = null; asrReject = null; asrPronto = false;
      }
    });
    worker.postMessage({ type: "load", cfg: { fimSilencioMs: Math.max(930,CFG.fimSilencioMs||0), fimPontuadoMs:700, threads: CFG.threadsAsr } });
  }
  if (!ttsReady) {
    // prefere o modelo fp32 (sem "-int8"): o int8 tem piso de ruído ~8 dB mais alto (chiado) e é 3x mais lento na CPU
    const ds = fs.readdirSync(MODELS).filter(d => d.startsWith("vits-piper")).sort((a, b) => a.includes("int8") - b.includes("int8"));
    const dir = ds.find(d => d.includes(CFG.voz)) || ds[0];
    const tdir = path.join(MODELS, dir);
    const onnx = fs.readdirSync(tdir).find(f => f.endsWith(".onnx"));
    ttsReady = new Promise((res, rej) => {
      ttsReject = rej;
      sherpa.OfflineTts.createAsync({ model: { vits: { model: path.join(tdir, onnx), tokens: path.join(tdir, "tokens.txt"), dataDir: path.join(tdir, "espeak-ng-data") }, numThreads: 2, provider: "cpu" }, maxNumSentences: 1 })
        .then(t => { ttsReject = null; tts = t; res(t); })
        .catch(e => { ttsReady = null; rej(e); });
    });
  }
  return Promise.all([asrReady, ttsReady]);
}

// Garante que a carga dos motores nunca fique presa: ou fica pronta dentro do
// limite, ou rejeita e descarta o que não carregou (a próxima tentativa recomeça do zero).
export function prepararComLimite(ms = Number(process.env.GESTOR_VOZ_PREPARO_MS || 60000)) {
  let pronto = false;
  const carga = warmEngines().then(() => { pronto = true; });
  const s = Math.max(1, Math.round(ms / 1000));
  let timer = null;
  return Promise.race([
    carga,
    new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error(`a voz demorou mais de ${s} s para carregar`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    clearTimeout(timer);
    if (pronto) return;
    // ainda pendente depois do limite: descarta o que não carregou,
    // para que a próxima tentativa recomece do zero
    if (asrReady && !asrPronto) {
      try { asrWorker?.terminate(); } catch {}
      asrWorker = null; asrReady = null; asrReject = null;
    }
    if (ttsReady && !tts) {
      tts = null; ttsReady = null; ttsReject = null;
    }
  });
}
function scheduleUnload() {
  clearTimeout(unloadTimer);
  unloadTimer = setTimeout(() => {
    if (activeSession) return;
    try { asrWorker?.terminate(); } catch {}
    asrWorker = null; asrReady = null; asrPronto = false; tts = null; ttsReady = null;
    global.gc?.();
    audit("sistema", "voz_descarregada", "motores de voz liberados por ociosidade");
  }, CFG.manterCarregadoMin * 60e3);
  unloadTimer.unref?.();
}
// Função de TESTE: encerra o worker de reconhecimento como se ele tivesse caído.
export async function _testeMatarAsr() {
  const w = asrWorker;
  if (!w) return { morto: false };
  await w.terminate();
  // o handler de exit limpa o estado; garante caso o worker já estivesse pronto
  if (asrWorker === w) { asrWorker = null; asrReady = null; asrReject = null; asrPronto = false; }
  return { morto: true };
}
export function voiceEngineState() { return { asr: !!asrWorker, tts: !!tts, sessao: !!activeSession }; }

// ---------- Texto → fala ----------
function limparParaFala(t) {
  return String(t)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, "o link")
    .replace(/[*_#`>|~]/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ").trim();
}
async function synth(texto) {
  await ttsReady;
  const a = await tts.generateAsync({ text: texto, sid: 0, speed: CFG.velocidade });
  const s = a.samples, out = new Int16Array(s.length);
  for (let i = 0; i < s.length; i++) { const v = Math.max(-1, Math.min(1, s[i])); out[i] = v < 0 ? v * 32768 : v * 32767; }
  limparBordas(out, a.sampleRate);
  return { pcm: out, sampleRate: a.sampleRate };
}
// O Piper deixa um chiado baixo (~-45 dBFS) no silêncio antes/depois da frase.
// Zera esse trecho e faz uma rampa de 10 ms até o início/fim do som (sem cortar a voz).
function limparBordas(pcm, sr) {
  const lim = 32768 * Math.pow(10, -40 / 20), rampa = Math.max(1, Math.round(sr * 0.01));
  let ini = 0; while (ini < pcm.length && Math.abs(pcm[ini]) < lim) ini++;
  let fim = pcm.length; while (fim > ini && Math.abs(pcm[fim - 1]) < lim) fim--;
  if (ini >= fim) { pcm.fill(0); return; }
  const a0 = Math.max(0, ini - rampa), b0 = Math.min(pcm.length, fim + rampa);
  for (let i = 0; i < a0; i++) pcm[i] = 0;
  for (let i = a0; i < ini; i++) pcm[i] = Math.round(pcm[i] * (i - a0) / rampa);
  for (let i = fim; i < b0; i++) pcm[i] = Math.round(pcm[i] * (b0 - i) / rampa);
  for (let i = b0; i < pcm.length; i++) pcm[i] = 0;
}

// Divide o texto em frases para falar enquanto o modelo ainda escreve
function cortarFrase(buf, primeira) {
  const re = /([.!?…]+["')\]]?\s+|\n+|[:;]\s+)/g;
  let m, corte = -1;
  while ((m = re.exec(buf))) { if (m.index + m[0].length >= (primeira ? 4 : 28)) { corte = m.index + m[0].length; break; } }
  if (corte >= 0) return corte;
  // sem fim de frase ainda: corta numa vírgula (cedo na 1ª frase, para começar a falar logo)
  const minVirg = primeira ? 25 : 60;
  const v = buf.indexOf(", ", minVirg);
  if (v > 0 && v < 150) return v + 2;
  const maxLen = primeira ? 90 : 150;
  if (buf.length > maxLen) { const e = buf.lastIndexOf(" ", maxLen); if (e > 30) return e + 1; }
  return -1;
}

const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(w => w.length > 2);
// parcial do ASR parecido com o que o Gestor está falando = eco do alto-falante
function pareceEco(parcial, falado) {
  const p = norm(parcial); if (!p.length) return true;
  const f = new Set(norm(falado));
  const comuns = p.filter(w => f.has(w)).length;
  return comuns / p.length >= 0.6;
}

// ---------- O que o Gestor conta por conta própria ----------
const DESFECHOS = "'concluida','nao_confirmada','falhou'";
function contarTarefa(t) {
  const nome = String(t.titulo).slice(0, 80);
  if (t.estado === "concluida") return `a tarefa ${nome} foi concluída e verificada`;
  if (t.estado === "nao_confirmada") return soLeitura(t) ? `o relatório ${nome} ficou pronto` : `a tarefa ${nome} terminou, mas sem confirmação`;
  return `a tarefa ${nome} terminou com problema`;
}
// Ao atender: novidades desde a última ligação. Vazio quando é só uma reconexão.
export function saudacao() {
  const fim = db.prepare("SELECT max(quando) q FROM audit WHERE acao='sessao_voz_fim'").get().q || 0;
  if (now() - fim < 60000) return { texto: "", novidade: false };
  const feitas = db.prepare(`SELECT * FROM tasks WHERE estado IN (${DESFECHOS}) AND finalizado>? ORDER BY finalizado DESC`).all(Math.max(fim, now() - 86400000));
  const pendentes = listApprovals().length;
  const partes = ["Oi, aqui é o Gestor."];
  if (feitas.length) partes.push(`Desde a última ligação, ${contarTarefa(feitas[0])}${feitas.length > 1 ? `, e mais ${feitas.length - 1} ${feitas.length > 2 ? "terminaram" : "terminou"}` : ""}.`);
  if (pendentes) partes.push(pendentes > 1 ? `Há ${pendentes} autorizações esperando você na tela.` : "Há uma autorização esperando você na tela.");
  partes.push("Pode falar.");
  return { texto: partes.join(" "), novidade: partes.length > 2 };
}

// ---------- Sessão ----------
let activeSession = null;

class VoiceSession {
  constructor(ws, info) {
    this.ws = ws; this.info = info;
    this.epoch = 0; this.turnCtl = null; this.state = "preparando";
    this.falandoTexto = ""; this.tocando = false; this.ducked = false; this.duckTimer = null;
    this.ttsChain = Promise.resolve(); this.ultimaAtividade = Date.now(); this.avisos = [];
    this.metr = {};
    this.onAsr = m => this.handleAsr(m);
    asrListeners.add(this.onAsr);
    this.onBus = (tipo, d) => this.handleBus(tipo, d);
    this.busHandlers = {
      task_done: d => this.onBus("task", d),
      approval: d => this.onBus("approval", d),
      emergencia: on => this.onBus("emergencia", on),
      device_revoked: d => { if (d.id === this.info.device?.id) { this.close("dispositivo revogado"); try { this.ws.close(4003, "revogado"); } catch {} } },
    };
    for (const [k, f] of Object.entries(this.busHandlers)) bus.on(k, f);
    this.idleTimer = setInterval(() => this.falarAvisos(), 1200);
  }
  send(o) { try { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); } catch {} }
  setState(s, info) { this.state = s; this.send({ type: "state", state: s, info }); }

  async start() {
    if (this.started) return;
    this.started = true;
    this.setState("preparando");
    const t0 = Date.now();
    const oi = saudacao();
    if (oi.novidade) addMessage(MAIN, "assistant", oi.texto, { canal: "voz", aviso: true });
    aquecerConversa(MAIN).catch(()=>{});
    try { await prepararComLimite(); } catch (e) { this.send({ type: "error", error: "Falha ao carregar a voz: " + e.message }); this.setState("ouvindo"); return; }
    if (this.closed) return;
    asrWorker.postMessage({ type: "reset" });

    this.ultimaAtividade=Date.now();
    this.send({ type: "ready", ms: Date.now() - t0 });
    this.setState("ouvindo");
    if (oi.texto) this.anunciar(oi.texto);
  }

  // fala por iniciativa própria (saudação e avisos); a pessoa pode interromper como em qualquer resposta
  anunciar(texto, tela = texto) {
    const epoch = ++this.epoch;
    this.ultimaAtividade = Date.now();
    this.falandoTexto = ""; this.metr = {};
    this.send({ type: "notice", text: tela });
    for (const f of texto.split(/(?<=[.!?])\s+/)) this.falar(f, epoch);
  }

  audio(buf) {
    if (!asrWorker) {
      // o reconhecimento caiu no meio da sessão: recarrega sem derrubar a conversa
      if (!this.recarregando) {
        this.recarregando = true;
        audit("sistema", "voz_asr_recarregar", "worker de reconhecimento ausente durante a sessão");
        prepararComLimite()
          .then(() => { asrWorker?.postMessage({ type: "reset" }); asrWorker?.postMessage({ type: "cfg", cfg: { gestorFalando: this.tocando } }); })
          .catch(e => this.send({ type: "error", error: "Falha ao recarregar o reconhecimento: " + e.message }))
          .finally(() => { this.recarregando = false; });
      }
      return;
    }
    // copia o ArrayBuffer (transferível para a thread)
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    asrWorker.postMessage({ type: "audio", pcm: ab, t: Date.now() }, [ab]);
  }

  ocupado() { return !!this.turnCtl || this.tocando; }
  // avisa a thread de ASR se o Gestor está falando (portão de eco com limiar maior)
  setTocando(v) {
    v = !!v;
    if (this.tocando === v) return;
    this.tocando = v;
    try { asrWorker?.postMessage({ type: "cfg", cfg: { gestorFalando: v } }); } catch {}
  }

  handleAsr(m) {
    if (m.type === "speech_start") {
      this.ultimaAtividade = Date.now();
      this.metr.inicioFala = Date.now();
      try { asrWorker?.postMessage({ type: "cfg", cfg: { ocupado: this.ocupado() } }); } catch {} // liga os parciais de interrupção
      if (this.ocupado()) { this.ducked = true; this.send({ type: "duck" }); clearTimeout(this.duckTimer); this.duckTimer = setTimeout(() => this.unduck(), 1800); }
      else this.setState("ouvindo", "fala");
    } else if (m.type === "partial") {
      if (process.env.GESTOR_LOG_LLM) console.log(`[asr] parcial marco=${m.marco} decode=${m.dms} ms ocupado=${this.ocupado()} t=${Date.now() - (this.metr.inicioFala || Date.now())} ms "${m.text}"`);
      this.ultimaAtividade = Date.now();
      if (this.ocupado()) {
        if (pareceEco(m.text, this.falandoTexto)) return;
        if (m.text.replace(/[^\p{L}]/gu, "").length >= 3) this.interromper("fala da CEO");
      }
      if (!m.cedo) this.send({ type: "partial", text: m.text }); // parcial de 0,6 s só serve para interrupção
    } else if (m.type === "noise") {
      this.unduck();
    } else if (m.type === "final") {
      this.ultimaAtividade = Date.now();
      if (this.ocupado()) {
        if (pareceEco(m.text, this.falandoTexto)) { this.unduck(); return; }
        this.interromper("fala da CEO");
      }
      this.metr = { fimFala: Date.now(), asrMs: m.procMs, falaMs: Math.round(m.falaMs) };
      if (process.env.GESTOR_LOG_LLM) console.log(`[asr] final proc=${m.procMs} ms fila=${m.atrasoMs} ms fala=${Math.round(m.falaMs)} ms "${m.text}"`);
      this.turno(m.text);
    } else if (m.type === "error") this.send({ type: "error", error: m.error });
  }
  unduck() { if (this.ducked) { this.ducked = false; this.send({ type: "unduck" }); } }

  interromper(motivo) {
    this.epoch++;
    try { this.turnCtl?.abort(); } catch {}
    this.turnCtl = null; this.setTocando(false); this.ducked = false;
    this.ttsChain = Promise.resolve();
    this.send({ type: "stop_audio", epoch: this.epoch, motivo });
    this.setState("ouvindo");
  }

  falar(texto, epoch) {
    const t = limparParaFala(texto);
    if (!t) return;
    this.ttsChain = this.ttsChain.then(async () => {
      if (epoch !== this.epoch) return;
      const t0 = Date.now();
      // Voz do navegador (Web Speech API, voz local gratuita do sistema): envia só o texto da frase
      if (this.ttsNavegador) {
        if (this.metr.fimFala && !this.metr.primeiroAudio) {
          this.metr.primeiroAudio = Date.now() - this.metr.fimFala;
          this.send({ type: "metrics", ...this.metr, ttsMs: 0 });
        }
        this.falandoTexto = (this.falandoTexto + " " + t).slice(-600);
        this.setTocando(true);
        if (this.state !== "falando") this.setState("falando");
        this.send({ type: "say", epoch, text: t });
        return;
      }
      const { pcm, sampleRate } = await synth(t);
      if (epoch !== this.epoch) return;
      if (this.metr.fimFala && !this.metr.primeiroAudio) {
        this.metr.primeiroAudio = Date.now() - this.metr.fimFala;
        this.send({ type: "metrics", ...this.metr, ttsMs: Date.now() - t0 });
      }
      this.falandoTexto = (this.falandoTexto + " " + t).slice(-600);
      this.setTocando(true);
      if (this.state !== "falando") this.setState("falando");
      const head = Buffer.alloc(8);
      head.writeUInt32LE(epoch, 0); head.writeUInt32LE(sampleRate, 4);
      try { this.ws.send(Buffer.concat([head, Buffer.from(pcm.buffer)])); } catch {}
    }).catch(e => this.send({ type: "error", error: "TTS: " + e.message }));
  }

  async turno(texto, { canal = "voz" } = {}) {
    this.ultimaAtividade=Date.now();
    const epoch = ++this.epoch;
    const ctl = new AbortController();
    this.turnCtl = ctl;
    this.falandoTexto = "";
    this.send({ type: "user", text: texto });
    this.setState("processando");
    let buf = "", primeira = true, completo = "";
    // se o modelo demorar, uma fala curta evita silêncio constrangedor
    const espera = setTimeout(()=>{if(epoch===this.epoch&&!completo)this.setState("processando","Preparando a resposta local");},3000);
    try {
      const r = await gestorTurn(texto, {
        canal, signal: ctl.signal, confirmarControle:controleDoDispositivo(this.info.device), dispositivo:this.info.device?.id,
        onText: d => {
          if (epoch !== this.epoch) return;
          if (this.metr.fimFala && !this.metr.primeiroTexto) this.metr.primeiroTexto = Date.now() - this.metr.fimFala;
          buf += d; completo += d;
          this.send({ type: "assistant_delta", text: d });
          let c;
          while ((c = cortarFrase(buf, primeira)) > 0) { this.falar(buf.slice(0, c), epoch); buf = buf.slice(c); primeira = false; }
        },
        onState: (s, info) => {
          if (epoch !== this.epoch) return;
          if (s === "executando") this.setState("executando", info);
          else if (s === "autorizacao") this.setState("autorizacao", info);
          else if (s === "competencias") this.send({ type: "skills", skills: info.map(x=>x.nome||x) });
        },
      });
      if (epoch !== this.epoch) return;
      if (buf.trim()) this.falar(buf, epoch);
      if (!completo && r.texto) { this.send({ type: "assistant_delta", text: r.texto }); this.falar(r.texto, epoch); }
      this.send({ type: "assistant_done", text: r.texto, ferramentas: r.ferramentas, skills: r.skills, ms: r.ms });
    } catch (e) {
      if (epoch === this.epoch && !ctl.signal.aborted) {
        const msg = "Desculpe, tive um problema para responder: " + e.message.slice(0, 120);
        this.send({ type: "error", error: e.message });
        this.falar(msg, epoch);
      }
    } finally {
      clearTimeout(espera);
      if (this.turnCtl === ctl) this.turnCtl = null;
      if (epoch === this.epoch) await this.ttsChain;
      if (epoch === this.epoch && !this.tocando) this.setState("ouvindo");
    }
  }

  // cliente avisa quando terminou de tocar tudo
  playbackEnded(epoch) {
    if (epoch !== this.epoch) return;
    if (this.turnCtl) { this.setTocando(false); this.setState("processando"); return; }
    this.setTocando(false); this.falandoTexto = "";
    this.ultimaAtividade = Date.now();
    this.setState("ouvindo");
  }

  handleBus(tipo, d) {
    if (tipo === "task") {
      const fala = `Aviso: ${contarTarefa(d)}.`;
      this.avisos.push({ fala, tela: d.estado === "falhou" ? `${fala} ${String(d.veredito || "").replace(/^REPROVADO:\s*/, "").slice(0, 140)}` : fala });
    }
    if (tipo === "approval") {
      this.send({ type: "approval", ...d });
      // no meio de um pedido, a própria resposta já fala da autorização
      if (!this.turnCtl) this.avisos.push({ fala: `Preciso da sua autorização: ${String(d.resumo).slice(0, 120)}. Confira na tela.` });
    }
    if (tipo === "emergencia") this.send({ type: "emergencia", ativa: d });
  }
  falarAvisos() {
    if (this.started && !this.ocupado() && this.state==="ouvindo" && Date.now()-this.ultimaAtividade>300000){this.send({type:"idle_end"});this.close("silencio");this.ws.close(1000);return;}
    if (!this.avisos.length || this.ocupado() || this.state !== "ouvindo") return;
    if (Date.now() - this.ultimaAtividade < 2500) return;
    const { fala, tela } = this.avisos.shift();
    addMessage(MAIN, "assistant", fala, { canal: "voz", aviso: true });
    this.anunciar(fala, tela);
  }

  close(motivo = "fim") {
    if (this.closed) return;
    this.closed = true;
    try { this.turnCtl?.abort(); } catch {}
    asrListeners.delete(this.onAsr);
    for (const [k, f] of Object.entries(this.busHandlers)) bus.off(k, f);
    clearInterval(this.idleTimer);
    if (activeSession === this) { activeSession = null; releaseVoiceModel(); }
    audit("ceo:voz", "sessao_voz_fim", motivo);
    consolidate().catch(() => {});
    scheduleUnload();
  }
}

// ---------- WebSocket ----------
export function attachVoice(server, { authenticate }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (!req.url.startsWith("/ws/voz")) return;
    const dev = authenticate(req);
    if (!dev) { socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n"); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => {
      if (activeSession) { activeSession.send({ type: "taken", motivo: "outro aparelho iniciou a conversa" }); try { activeSession.ws.close(4001, "substituida"); } catch {} activeSession.close("substituida"); }
      const s = new VoiceSession(ws, { device: dev });
      activeSession = s;
      audit("ceo:voz", "sessao_voz_inicio", dev.nome || "");
      ws.isAlive = true;
      ws.on("pong", () => (ws.isAlive = true));
      ws.on("message", (data, isBinary) => {
        if (s.closed) return;
        if (isBinary) { if (s.started) s.audio(data); return; }
        let m; try { m = JSON.parse(data.toString()); } catch { return; }
        if (m.type === "start") { s.ttsNavegador = m.tts === "navegador"; s.start(); }
        else if (m.type === "playback_end") s.playbackEnded(m.epoch);
        else if (m.type === "interrupt") s.interromper("botão");
        else if (s.started && m.type === "text" && m.text) { if (s.ocupado()) s.interromper("texto"); s.turno(String(m.text).slice(0, 4000), { canal: "voz" }); }
        else if (m.type === "ping") s.send({ type: "pong", t: m.t });
        // somente na instância de TESTE (GESTOR_VOZ_TESTE=1): derruba o worker ASR para provar a recuperação
        else if (m.type === "_teste_matar_asr" && process.env.GESTOR_VOZ_TESTE === "1") _testeMatarAsr().then(r => s.send({ type: "_teste_asr_morto", ...r }));
      });
      ws.on("close", () => s.close("desconectou"));
      ws.on("error", () => s.close("erro"));
    });
  });
  // heartbeat: detecta conexões mortas (celular perdeu sinal)
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { try { ws.terminate(); } catch {} continue; }
      ws.isAlive = false; try { ws.ping(); } catch {}
    }
  }, 15000).unref();
  return wss;
}

// Teste real do motor de voz (catálogo de capacidades): carrega os modelos e sintetiza uma frase,
// medindo duração, tempo de síntese e sinais de chiado/saturação (amostras no limite = clipping).
export async function testeSintese(texto = "Teste de voz do Gestor da Jays Co.") {
  const t0 = Date.now();
  await warmEngines();
  const tCarga = Date.now() - t0;
  const t1 = Date.now();
  const { pcm, sampleRate } = await synth(texto);
  const tSint = Date.now() - t1;
  let pico = 0, soma = 0, clip = 0;
  for (const v of pcm) { const a = Math.abs(v); if (a > pico) pico = a; soma += v * v; if (a >= 32700) clip++; }
  const rms = Math.sqrt(soma / Math.max(1, pcm.length));
  if (!activeSession) scheduleUnload();
  return { amostras: pcm.length, taxa: sampleRate, duracaoS: +(pcm.length / sampleRate).toFixed(2), carregarMs: tCarga, sintetizarMs: tSint, picoDbfs: +(20 * Math.log10(pico / 32768 || 1e-9)).toFixed(1), rmsDbfs: +(20 * Math.log10(rms / 32768 || 1e-9)).toFixed(1), amostrasSaturadas: clip, asrCarregado: !!asrWorker };
}
