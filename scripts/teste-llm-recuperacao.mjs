// Recuperação do cérebro quando os modelos gratuitos falham (05/12/2026).
// Servidor OpenAI-compatível FALSO local simula: 429 lento (cooldown do OmniRoute), modelo travado
// (nunca responde) e modelo instável (trava na 1ª chamada, responde na 2ª). Nada externo é chamado.
// Uso: node scripts/teste-llm-recuperacao.mjs
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-llmrec-"));
process.env.GESTOR_SEM_MONITOR = "1";
const chamadas = {};
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", d => b += d); req.on("end", () => {
    const { model } = JSON.parse(b);
    chamadas[model] = (chamadas[model] || 0) + 1;
    if (model === "frio") return setTimeout(() => { res.writeHead(429, { "content-type": "application/json" }); res.end('{"error":{"message":"All credentials are cooling down"}}'); }, 300);
    if (model === "travado" || (model === "instavel" && chamadas[model] === 1)) return; // nunca responde
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok-" + model } }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise(r => srv.listen(0, "127.0.0.1", r));
const { configureLLM, streamChat, modelHealth } = await import("../gestor/llm.js");
configureLLM({ baseUrl: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: "x", hedgeMs: 200, primeiroTokenMs: [1500, 1500, 1500] });

let falhas = 0;
const caso = async (nome, f) => { try { console.log("PASSOU", nome, "—", await f()); } catch (e) { falhas++; console.log("FALHOU", nome, "—", e.message); } };
const rodar = async modelos => { let t = ""; for await (const ev of streamChat({ messages: [{ role: "user", content: "oi" }], modelos })) if (ev.type === "text") t += ev.delta; return t; };

await caso("cooldown + instável: segunda passada recupera o turno", async () => {
  const t0 = Date.now();
  const t = await rodar(["frio", "instavel"]);
  if (t !== "ok-instavel") throw new Error("resposta: " + t);
  if (chamadas.instavel !== 2) throw new Error("instavel chamado " + chamadas.instavel + "x");
  return `respondeu "${t}" em ${Date.now() - t0} ms (instavel: 1ª travou, 2ª respondeu)`;
});

await caso("modelo travado sem sinal é penalizado", async () => {
  try { await rodar(["travado"]); } catch {}
  const h = modelHealth();
  if (!/penalizado/.test(h.travado || "")) throw new Error(JSON.stringify(h));
  return "travado: " + h.travado;
});

await caso("tudo fora do ar: erro claro depois de 2 passadas, sem laço", async () => {
  const antes = chamadas.travado || 0;
  let erro = "";
  try { await rodar(["travado", "frio"]); } catch (e) { erro = e.message; }
  if (!/^Nenhum modelo respondeu/.test(erro)) throw new Error("erro: " + erro);
  if ((chamadas.travado - antes) !== 2) throw new Error("travado chamado " + (chamadas.travado - antes) + "x (esperado 2 passadas)");
  return erro;
});

await caso("saudável na 1ª passada: sem chamada extra", async () => {
  const antes = { ...chamadas };
  const t = await rodar(["bom"]);
  if (t !== "ok-bom" || chamadas.bom - (antes.bom || 0) !== 1) throw new Error(t + " " + chamadas.bom);
  return "1 chamada";
});

srv.close();
console.log(falhas ? `${falhas} CASO(S) FALHARAM` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
