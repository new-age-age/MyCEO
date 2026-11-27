// ============================================================
// Gestor — cliente MCP (Model Context Protocol) via stdio, sem dependências
// Configure em config.json → "mcpServers": { "nome": { "command": "...", "args": [...], "enabled": true } }
// Ferramentas aparecem para o Gestor como mcp_<servidor>_<ferramenta>.
// Só inicia servidores habilitados (economia de RAM).
// ============================================================
import { spawn } from "child_process";
import { cleanEnv } from "./pc.js";

const servers = new Map(); // nome -> { proc, tools, pending, nextId, buf }

function send(s, method, params) {
  return new Promise((resolve, reject) => {
    const id = s.nextId++;
    s.pending.set(id, { resolve, reject });
    s.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => { if (s.pending.has(id)) { s.pending.delete(id); reject(new Error("MCP: tempo esgotado em " + method)); } }, 60000);
  });
}

async function startServer(nome, cfg) {
  const proc = spawn(cfg.command, cfg.args || [], { env: cleanEnv(cfg.env || {}), shell: process.platform === "win32", windowsHide: true });
  const s = { proc, tools: [], pending: new Map(), nextId: 1, buf: "" };
  proc.stdout.on("data", d => {
    s.buf += d.toString("utf8");
    let i;
    while ((i = s.buf.indexOf("\n")) >= 0) {
      const line = s.buf.slice(0, i).trim(); s.buf = s.buf.slice(i + 1);
      if (!line) continue;
      try {
        const m = JSON.parse(line);
        if (m.id && s.pending.has(m.id)) { const p = s.pending.get(m.id); s.pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
      } catch {}
    }
  });
  proc.on("exit", () => servers.delete(nome));
  proc.stdin.on("error", () => {});
  await send(s, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jays-gestor", version: "1.0" } });
  s.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const r = await send(s, "tools/list", {});
  s.tools = (r?.tools || []).slice(0, 40);
  servers.set(nome, s);
  return s.tools.length;
}

export async function initMCP(config = {}) {
  const out = {};
  for (const [nome, cfg] of Object.entries(config || {})) {
    if (!cfg?.enabled) continue;
    try { out[nome] = await startServer(nome, cfg); } catch (e) { out[nome] = "erro: " + e.message; }
  }
  return out;
}

const safe = s => String(s).replace(/[^a-zA-Z0-9_]/g, "_");
export function mcpTools() {
  const defs = [];
  for (const [nome, s] of servers) for (const t of s.tools) {
    defs.push({ type: "function", function: { name: ("mcp_" + safe(nome) + "_" + safe(t.name)).slice(0, 64), description: `[MCP ${nome}] ${(t.description || "").slice(0, 300)}`, parameters: t.inputSchema || { type: "object", properties: {} } } });
  }
  return defs;
}

export async function mcpCall(fullName, args) {
  for (const [nome, s] of servers) for (const t of s.tools) {
    if (("mcp_" + safe(nome) + "_" + safe(t.name)).slice(0, 64) === fullName) {
      const r = await send(s, "tools/call", { name: t.name, arguments: args || {} });
      return (r?.content || []).map(c => c.type === "text" ? c.text : `[${c.type}]`).join("\n").slice(0, 20000);
    }
  }
  throw new Error("ferramenta MCP não encontrada: " + fullName);
}

export function mcpStatus() { return [...servers.entries()].map(([n, s]) => ({ nome: n, ferramentas: s.tools.length })); }
export function stopMCP() { for (const s of servers.values()) try { s.proc.kill(); } catch {} }
