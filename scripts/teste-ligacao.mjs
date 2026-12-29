// Ligação: o Gestor atende falando, avisa por voz e não repete a saudação quando a rede cai.
import assert from "assert"; import fs from "fs"; import os from "os"; import path from "path"; import http from "http"; import WebSocket from "ws";
const dados = fs.mkdtempSync(path.join(os.tmpdir(), "jays-ligacao-"));
process.env.GESTOR_DATA_DIR = dados;
process.env.GESTOR_LLM_FAKE = "1";
const { db, audit, now } = await import("../gestor/db.js");
const { bus } = await import("../gestor/permissions.js");
const { MAIN, recentMessages } = await import("../gestor/memory.js");
const { attachVoice, saudacao } = await import("../gestor/voice.js");

const tarefa = (id, titulo, estado, extra = {}) => {
  const t = { id, titulo, estado, executor: "claude", objetivo: "x", criado: now(), finalizado: now(), atualizado: now(), ...extra };
  const k = Object.keys(t);
  db.prepare(`INSERT INTO tasks(${k}) VALUES(${k.map(() => "?")})`).run(...Object.values(t));
  return t;
};
const fimHa = ms => { db.exec("DELETE FROM audit"); audit("teste", "sessao_voz_fim"); db.prepare("UPDATE audit SET quando=?").run(now() - ms); };

// texto da saudação
assert.deepEqual(saudacao(), { texto: "Oi, aqui é o Gestor. Pode falar.", novidade: false });
tarefa("t1", "Afiliados", "nao_confirmada", { briefing: '{"leitura":true}' });
fimHa(3600000);
assert.match(saudacao().texto, /Desde a última ligação, o relatório Afiliados ficou pronto\. Pode falar/);
tarefa("t2", "Vídeo", "falhou", { finalizado: now() + 1000 });
assert.match(saudacao().texto, /a tarefa Vídeo terminou com problema, e mais 1 terminou\./);

// ligação de verdade: áudio da saudação, aviso falado e reconexão sem saudação
const srv = http.createServer().listen(0, "127.0.0.1");
await new Promise(r => srv.once("listening", r));
attachVoice(srv, { authenticate: () => ({ id: "t", nome: "teste" }) });
async function ligar() {
  const ws = new WebSocket(`ws://127.0.0.1:${srv.address().port}/ws/voz`), log = [];
  ws.on("message", (d, bin) => log.push(bin ? { type: "audio", epoch: d.readUInt32LE(0) } : JSON.parse(d)));
  await new Promise((r, x) => { ws.on("open", r); ws.on("error", x); });
  ws.send('{"type":"start"}');
  const esperar = async (pred, ms = 30000) => { for (const t = Date.now(); Date.now() - t < ms; await new Promise(r => setTimeout(r, 30))) { const m = log.find(pred); if (m) return m; } return null; };
  assert.ok(await esperar(m => m.type === "ready", 60000), "a voz não ficou pronta");
  return { ws, log, esperar };
}
let c = await ligar();
const oi = await c.esperar(m => m.type === "audio");
assert.ok(oi, "atendeu sem falar");
assert.match(c.log.find(m => m.type === "notice").text, /^Oi, aqui é o Gestor/);
assert.match(recentMessages(MAIN, 1)[0].texto, /Vídeo/, "a novidade contada fica no histórico");
await new Promise(r => setTimeout(r, 2500));
c.ws.send(JSON.stringify({ type: "playback_end", epoch: oi.epoch }));
bus.emit("task_done", { id: "t3", titulo: "Roteiro", estado: "concluida" });
const aviso = await c.esperar(m => m.type === "audio" && m.epoch > oi.epoch, 12000);
assert.ok(aviso, "aviso de tarefa não foi falado");
assert.ok(c.log.some(m => m.type === "notice" && m.text === "Aviso: a tarefa Roteiro foi concluída e verificada."));
c.ws.close();
await new Promise(r => setTimeout(r, 500));
c = await ligar();
assert.equal(await c.esperar(m => m.type === "notice" || m.type === "audio", 3000), null, "reconexão não repete a saudação");
c.ws.close();
console.log("ligação: saudação, aviso falado e reconexão OK");
srv.close(); db.close();
try { fs.rmSync(dados, { recursive: true, force: true }); } catch {}
process.exit(0);
