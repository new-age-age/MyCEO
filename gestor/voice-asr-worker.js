// ============================================================
// Thread de reconhecimento de fala (não bloqueia o servidor)
// Silero VAD (início/fim da fala) + NVIDIA Parakeet TDT 0.6B v3 (pt) via sherpa-onnx.
// Medido neste PC (i5-6400): frase de 3 s transcrita em ~0,7–1,0 s, com pontuação.
// (O Nemotron streaming ficava ~1,2 s atrás do tempo real nesta CPU e foi substituído.)
// Parciais: decodifica o trecho já falado em 0,6 s / 1,8 s / 3,2 s, para confirmar
// interrupções e mostrar o texto ao vivo sem pesar a CPU.
// ============================================================
import { parentPort, workerData } from "worker_threads";
import { createRequire } from "module";
import fs from "fs";
import path from "path";
const require = createRequire(import.meta.url);
const sherpa = require("sherpa-onnx-node");

const M = workerData.modelsDir;
const SR = 16000, WIN = 512;
let vad = null, asr = null;
let cfg = { fimSilencioMs: 750, maxFalaS: 30, threads: 3, limiar: 0.5, gestorFalando: false, portaoEcoDb: -38 };
// Enquanto o Gestor fala, o eco residual do alto-falante (já reduzido pelo
// echoCancellation do aparelho) chega fraco: janelas abaixo de portaoEcoDb não
// podem INICIAR uma fala (limiar maior do VAD). Fala forte da CEO passa → barge-in.
function rmsJanela(w) { let s = 0; for (let i = 0; i < w.length; i++) s += w[i] * w[i]; return Math.sqrt(s / w.length); }
const MARCOS_PARCIAL = [0.5, 0.62, 0.75, 0.9, 2.6]; // segundos de fala (inclui 0,4 s de pré-rolagem); o 1º confirma o barge-in cedo

function load() {
  const t0 = Date.now();
  vad = new sherpa.Vad({ sileroVad: { model: path.join(M, "silero_vad.onnx"), threshold: cfg.limiar, minSilenceDuration: 0.1, minSpeechDuration: 0.15, windowSize: WIN, maxSpeechDuration: 30 }, sampleRate: SR, numThreads: 1, provider: "cpu", debug: false }, 30);
  const dir = fs.readdirSync(M).find(d => d.includes("parakeet"));
  const d = path.join(M, dir);
  asr = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SR, featureDim: 80 },
    modelConfig: { transducer: { encoder: path.join(d, "encoder.int8.onnx"), decoder: path.join(d, "decoder.int8.onnx"), joiner: path.join(d, "joiner.int8.onnx") }, tokens: path.join(d, "tokens.txt"), modelType: "nemo_transducer", numThreads: cfg.threads, provider: "cpu" },
  });
  return Date.now() - t0;
}

const PRE = Math.round(SR * 0.4), PAD = new Float32Array(Math.round(SR * 0.25)), PAD_PARCIAL = new Float32Array(Math.round(SR * 0.1));
let falando = false, chunks = [], amostras = 0, silencioMs = 0, marco = 0;
// decodificação antecipada: no início do silêncio já transcreve o trecho; se a fala não
// voltar até fimSilencioMs, o resultado é reaproveitado (economiza ~0,5–0,8 s por turno)
let antecipado = null; // { amostras, texto, ms }
let ultimoT = 0; // instante (main thread) do último bloco de áudio recebido: mede o atraso da fila
const ANTECIPA_MS = 150;
let preroll = new Float32Array(0), resto = new Float32Array(0);

function juntar(lista, n, pad = PAD) { const out = new Float32Array(n + pad.length * 2); let o = pad.length; for (const c of lista) { out.set(c, o); o += c.length; } return out; }
function decodificar(samples) {
  const s = asr.createStream();
  s.acceptWaveform({ sampleRate: SR, samples });
  asr.decode(s);
  return asr.getResult(s).text.trim();
}
function pushPreroll(w) {
  const all = new Float32Array(preroll.length + w.length); all.set(preroll); all.set(w, preroll.length);
  preroll = all.length > PRE ? all.slice(all.length - PRE) : all;
}

function fim(motivo) {
  const t0 = Date.now();
  const falaMs = (amostras / SR) * 1000;
  const texto = antecipado ? antecipado.texto : decodificar(juntar(chunks, amostras));
  const procMs = antecipado ? antecipado.ms : Date.now() - t0;
  antecipado = null;
  falando = false; chunks = []; amostras = 0; silencioMs = 0; marco = 0; preroll = new Float32Array(0);
  vad.clear?.();
  if (texto.replace(/[^\p{L}\p{N}]/gu, "").length >= 2) parentPort.postMessage({ type: "final", text: texto, falaMs, procMs, motivo, atrasoMs: ultimoT ? Date.now() - ultimoT : 0 });
  else parentPort.postMessage({ type: "noise" });
}

function onAudio(int16) {
  if (!asr) return;
  const f = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) f[i] = int16[i] / 32768;
  const all = new Float32Array(resto.length + f.length); all.set(resto); all.set(f, resto.length);
  let off = 0;
  for (; off + WIN <= all.length; off += WIN) {
    let w = all.slice(off, off + WIN);
    if (!falando && cfg.gestorFalando && rmsJanela(w) < Math.pow(10, cfg.portaoEcoDb / 20)) w = new Float32Array(WIN); // eco atenuado
    vad.acceptWaveform(w);
    const det = vad.isDetected();
    while (!vad.isEmpty()) vad.pop();
    if (!falando) {
      if (!det) { pushPreroll(w); continue; }
      falando = true; chunks = [preroll]; amostras = preroll.length; silencioMs = 0; marco = 0;
      parentPort.postMessage({ type: "speech_start" });
    }
    chunks.push(w); amostras += w.length;
    silencioMs = det ? 0 : silencioMs + (WIN / SR) * 1000;
    if (det) antecipado = null;
    else if (!antecipado && silencioMs >= ANTECIPA_MS && silencioMs < cfg.fimSilencioMs) { const ta = Date.now(); antecipado = { texto: decodificar(juntar(chunks, amostras)), ms: 0 }; antecipado.ms = Date.now() - ta; }
    // frase já fechada com pontuação na decodificação antecipada: encerra mais cedo (fimPontuadoMs)
    const limSil = antecipado && /[.?!…]$/.test(antecipado.texto) && antecipado.texto.split(/\s+/).length >= 3 ? Math.min(cfg.fimSilencioMs, cfg.fimPontuadoMs ?? 450) : cfg.fimSilencioMs;
    if (silencioMs >= limSil) { fim("silencio"); continue; }
    if (amostras / SR >= cfg.maxFalaS) { fim("longa"); continue; }
    // marcos 1–4 só confirmam interrupção: com o Gestor livre são pulados (não atrasam o fim da fala)
    while (marco < 4 && !cfg.ocupado && !cfg.gestorFalando && amostras / SR >= MARCOS_PARCIAL[marco]) marco++;
    if (marco < MARCOS_PARCIAL.length && amostras / SR >= MARCOS_PARCIAL[marco]) {
      marco++;
      const tp = Date.now(); const t = decodificar(juntar(chunks, amostras, PAD_PARCIAL)); const dms = Date.now() - tp;
      if (t) parentPort.postMessage({ type: "partial", text: t, cedo: marco <= 4, marco, dms });
    }
  }
  resto = all.slice(off);
}

parentPort.on("message", m => {
  try {
    if (m.type === "load") { if (m.cfg) cfg = { ...cfg, ...m.cfg }; const ms = asr ? 0 : load(); parentPort.postMessage({ type: "ready", ms }); }
    else if (m.type === "audio") { if (m.t) ultimoT = m.t; onAudio(new Int16Array(m.pcm)); }
    else if (m.type === "reset") { antecipado = null; falando = false; chunks = []; amostras = 0; silencioMs = 0; preroll = new Float32Array(0); resto = new Float32Array(0); vad?.clear?.(); }
    else if (m.type === "cfg") cfg = { ...cfg, ...m.cfg };
  } catch (e) { parentPort.postMessage({ type: "error", error: e.message }); }
});
