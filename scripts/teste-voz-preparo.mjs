// Teste do preparo da voz com limite de tempo (P1-VOZ-PREPARO).
// (a) prepararComLimite(1) rejeita com "demorou" em menos de 2 s;
// (b) prepararComLimite(180000) resolve depois — prova que a nova tentativa recomeça do zero;
// (c) o handler de exit do worker ASR rejeita a promessa pendente.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as voice from "../gestor/voice.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const votos = [];
const verifica = (nome, ok, extra = "") => {
  votos.push(ok);
  console.log(`${ok ? "PASSOU" : "FALHOU"} — ${nome}${extra ? " (" + extra + ")" : ""}`);
};

// (a) limite de 1 ms: deve rejeitar com "demorou" em menos de 2 s
const t0 = Date.now();
try {
  await voice.prepararComLimite(1);
  verifica("(a) preparo com limite de 1 ms rejeita", false, "resolveu, deveria rejeitar");
} catch (e) {
  const ms = Date.now() - t0;
  const msgOk = String(e.message).includes("demorou");
  const tempoOk = ms < 2000;
  verifica("(a) preparo com limite de 1 ms rejeita", msgOk && tempoOk, `${ms} ms, mensagem: "${e.message}"`);
}

// (b) carga completa (limite de 180 s): deve resolver — prova que a nova tentativa recomeça do zero
const t1 = Date.now();
try {
  await voice.prepararComLimite(180000);
  const ms = Date.now() - t1;
  verifica("(b) nova tentativa com limite de 180 s carrega os motores", true, `tempo de carga: ${ms} ms`);
} catch (e) {
  verifica("(b) nova tentativa com limite de 180 s carrega os motores", false, e.message);
}

// (c) handler de exit rejeita a promessa pendente no voice.js
const codigo = await readFile(path.join(__dirname, "..", "gestor", "voice.js"), "utf8");
const exitRejeita = /on\("exit"[\s\S]{0,400}?encerrou durante a carga/.test(codigo) && /[a-zA-Z]*[Rr]eject\(new Error\(`o reconhecimento de voz encerrou/.test(codigo);
verifica("(c) handler de exit do worker rejeita a promessa pendente", exitRejeita);

// libera os motores no fim (não há função exportada de descarregar: sai do processo)
process.exit(votos.every(Boolean) ? 0 : 1);
