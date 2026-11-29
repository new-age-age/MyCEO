import painelFerramentas from "./painel-ferramentas.js";
// ============================================================
// Jay's Co., Ltd. — servidor local
//
// - Serve a interface (pasta /public)
// - CRUD de agentes com foto de perfil (agents.json + /public/avatars)
// - Chat "proxy": fala direto com o free-claude-code (formato Anthropic, SSE)
// - Tarefas "claude-cli": dispara `claude -p` com as variáveis do proxy
//   setadas (mesmo esquema do fcc-claude) — usado pelo Analista de Vídeo
// - Upload de arquivos (paperclip) + histórico de arquivos por agente
// - Status em tempo real de cada agente (pra tela do Escritório)
// ============================================================

import express from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import { spawn, execSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8"));
const AGENTS_FILE = path.join(__dirname, "agents.json");
const WORKSPACE = path.join(__dirname, "workspace"); // arquivos de cada agente
const AVATARS_DIR = path.join(__dirname, "public", "avatars");

fs.mkdirSync(WORKSPACE, { recursive: true });
fs.mkdirSync(AVATARS_DIR, { recursive: true });

const app = express();
app.use(express.json({ limit: "5mb" }));

// ============================================================
// SENHA DE ACESSO + DISPOSITIVOS (gestor/auth.js)
// A senha do config.json autoriza um aparelho novo; cada aparelho recebe um
// token próprio (revogável na aba Segurança). Se "senha" ficar vazio, o app
// funciona sem senha (só recomendável em localhost).
// ============================================================
import crypto from "crypto";
import { createAuth } from "./gestor/auth.js";
import { mountGestor } from "./gestor/index.js";
const SENHA = (CONFIG.senha || "").trim();
// token antigo (cookie de antes do Gestor) — aceito uma vez e convertido em token de dispositivo
const TOKEN = SENHA ? crypto.createHash("sha256").update("jays::" + SENHA).digest("hex") : "";
const auth = createAuth({ senha: SENHA, legacyToken: TOKEN });

// Saúde (sem login, só dados não sensíveis): usada pelo vigia independente e pela checagem pós-publicação
const INICIO = Date.now();
let VERSAO = "";
try { VERSAO = execSync("git rev-parse --short HEAD", { cwd: __dirname, windowsHide: true }).toString().trim(); } catch {}
app.get("/healthz", (req, res) => res.json({ ok: true, versao: VERSAO, uptimeS: Math.round((Date.now() - INICIO) / 1000) }));

app.post("/api/login", auth.loginRoute);
app.post("/api/logout", auth.logout);
// Guarda: tudo abaixo exige aparelho autorizado (exceto login, manifesto, ícones e service worker)
app.use(auth.middleware);
// Painel de ferramentas (antes ficava ANTES da senha = aberto sem login; agora protegido)
painelFerramentas(app);

// ATUALIZAÇÃO AUTOMÁTICA NO CELULAR: a interface sai sempre com a versão do git (commit) nos endereços
// dos arquivos (?v=<versão>) e no nome do cache do service worker. Cada publicação nova muda a versão,
// então iPhone/Android baixam a interface nova pelo MESMO endereço, sem reinstalar e sem perder login/dados.
const versionar = txt => txt.replace(/\?v=[\w.-]+/g, "?v=" + (VERSAO || "dev"));
app.get(["/", "/index.html"], (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.type("html").send(versionar(fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8")));
});
app.get("/sw.js", (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.type("application/javascript").send(versionar(fs.readFileSync(path.join(__dirname, "public", "sw.js"), "utf8")).replace(/const CACHE = "[^"]*";/, `const CACHE = "jays-ui-${VERSAO || "dev"}";`));
});
app.get("/versao", (req, res) => res.json({ versao: VERSAO }));

app.use(express.static(path.join(__dirname, "public"), { setHeaders: (res, p) => { if (p.endsWith(".mobileconfig")) res.setHeader("Content-Type", "application/x-apple-aspen-config"); } }));

// ---------- Helpers ----------
function loadAgents() { return JSON.parse(fs.readFileSync(AGENTS_FILE, "utf8")); }
function saveAgents(a) { fs.writeFileSync(AGENTS_FILE, JSON.stringify(a, null, 2), "utf8"); }
function agentDir(id) {
  const dir = path.join(WORKSPACE, id.replace(/[^a-z0-9_-]/gi, ""));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Status em memória (Escritório lê isso por polling)
const status = {}; // { agentId: { state:"idle"|"working", task:"", since:ts } }
function setStatus(id, state, task = "") {
  status[id] = { state, task, since: Date.now() };
}

// ---------- Upload de foto/arquivo ----------
const uploadAvatar = multer({ dest: AVATARS_DIR, limits: { fileSize: 8 * 1024 * 1024 } });
const uploadFile = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, agentDir(req.params.id)),
    filename: (req, file, cb) => {
      // mantém o nome original, evita sobrescrever
      const safe = Buffer.from(file.originalname, "latin1").toString("utf8").replace(/[\\/:*?"<>|]/g, "_");
      cb(null, Date.now() + "_" + safe);
    }
  }),
  limits: { fileSize: 500 * 1024 * 1024 } // vídeos até 500MB
});

// ---------- API: Agentes ----------
app.get("/api/agents", (req, res) => res.json(loadAgents()));

// Criar agente (com foto opcional)
app.post("/api/agents", uploadAvatar.single("foto"), (req, res) => {
  const { nome, funcao, skills, systemPrompt, engine } = req.body;
  if (!nome || !nome.trim()) return res.status(400).json({ error: "Nome é obrigatório" });

  const agents = loadAgents();
  const id = nome.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30) + "-" + Date.now().toString(36).slice(-4);

  let avatar = "/avatars/agente2.jpg"; // padrão se não enviar foto
  if (req.file) {
    const ext = (path.extname(req.file.originalname) || ".jpg").toLowerCase();
    const finalName = id + ext;
    fs.renameSync(req.file.path, path.join(AVATARS_DIR, finalName));
    avatar = "/avatars/" + finalName;
  }

  const novo = {
    id,
    nome: nome.trim(),
    funcao: (funcao || "").trim(),
    avatar,
    cor: "#2f7bff",
    engine: engine === "claude-cli" ? "claude-cli" : "proxy",
    skills: (skills || "").split(",").map(s => s.trim()).filter(Boolean),
    systemPrompt: systemPrompt || ""
  };
  agents.push(novo);
  saveAgents(agents);
  setStatus(id, "idle");
  res.json(novo);
});

// Editar agente (com troca de foto opcional)
app.put("/api/agents/:id", uploadAvatar.single("foto"), (req, res) => {
  const agents = loadAgents();
  const idx = agents.findIndex(a => a.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Agente não encontrado" });

  const { nome, funcao, skills, systemPrompt, engine } = req.body;
  if (nome !== undefined) agents[idx].nome = nome.trim() || agents[idx].nome;
  if (funcao !== undefined) agents[idx].funcao = funcao.trim();
  if (systemPrompt !== undefined) agents[idx].systemPrompt = systemPrompt;
  if (engine !== undefined) agents[idx].engine = engine === "claude-cli" ? "claude-cli" : "proxy";
  if (skills !== undefined)
    agents[idx].skills = skills.split(",").map(s => s.trim()).filter(Boolean);

  if (req.file) {
    const ext = (path.extname(req.file.originalname) || ".jpg").toLowerCase();
    const finalName = agents[idx].id + "_" + Date.now().toString(36) + ext;
    fs.renameSync(req.file.path, path.join(AVATARS_DIR, finalName));
    agents[idx].avatar = "/avatars/" + finalName;
  }

  saveAgents(agents);
  res.json(agents[idx]);
});

// Excluir agente (gestor é protegido)
app.delete("/api/agents/:id", (req, res) => {
  if (req.params.id === "gestor") return res.status(400).json({ error: "O Gestor não pode ser excluído" });
  const agents = loadAgents();
  const filtered = agents.filter(a => a.id !== req.params.id);
  if (filtered.length === agents.length) return res.status(404).json({ error: "Agente não encontrado" });
  saveAgents(filtered);
  delete status[req.params.id];
  res.json({ ok: true });
});

// ---------- API: Upload de arquivo pro agente (paperclip) ----------
app.post("/api/upload/:id", uploadFile.single("arquivo"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Nenhum arquivo enviado" });
  res.json({
    nome: req.file.filename,
    caminho: req.file.path, // caminho absoluto na máquina (usado pelo claude-cli)
    tamanho: req.file.size
  });
});

// ---------- API: Histórico de arquivos ----------
function listFiles(dir, agentId) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, agentId));
    else {
      const st = fs.statSync(full);
      out.push({
        agentId,
        nome: entry.name,
        rel: path.relative(WORKSPACE, full).split(path.sep).join("/"),
        tamanho: st.size,
        modificado: st.mtimeMs
      });
    }
  }
  return out;
}

app.get("/api/files/:id", (req, res) => {
  const id = req.params.id;
  let files = [];
  if (id === "gestor") {
    // Gestor vê os arquivos de toda a equipe
    for (const a of loadAgents()) files.push(...listFiles(path.join(WORKSPACE, a.id), a.id));
  } else {
    files = listFiles(path.join(WORKSPACE, id), id);
  }
  files.sort((a, b) => b.modificado - a.modificado);
  res.json(files);
});

// Download seguro (só dentro do workspace — bloqueia path traversal)
app.get("/api/download", (req, res) => {
  const rel = req.query.f || "";
  const full = path.resolve(WORKSPACE, rel);
  if (!full.startsWith(path.resolve(WORKSPACE))) return res.status(400).send("Caminho inválido");
  if (!fs.existsSync(full)) return res.status(404).send("Arquivo não encontrado");
  res.download(full);
});

// ---------- API: Status (Escritório em tempo real) ----------
app.get("/api/status", (req, res) => res.json(status));

// ---------- API: Chat via proxy (Gestor e agentes normais) ----------
app.post("/api/chat", async (req, res) => {
  const { agentId, messages } = req.body || {};
  const agent = loadAgents().find(a => a.id === agentId);
  if (!agent) return res.status(400).json({ error: "agentId inválido" });

  const lastMsg = messages[messages.length - 1]?.content || "";
  setStatus(agent.id, "working", lastMsg.slice(0, 70));

  try {
    const upstream = await fetch(`${CONFIG.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": CONFIG.apiKey,
        "authorization": `Bearer ${CONFIG.apiKey}`,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: CONFIG.model,
        max_tokens: CONFIG.maxTokens,
        system: agent.systemPrompt,
        messages,
        stream: true
      })
    });

    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text().catch(() => "");
      setStatus(agent.id, "idle");
      return res.status(502).json({ error: `Proxy respondeu ${upstream.status}`, detail: errText.slice(0, 400) });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: "Proxy fora do ar. Roda o iniciar-claude.bat e tenta de novo." });
    } else res.end();
  } finally {
    setStatus(agent.id, "idle");
  }
});

// ---------- API: Tarefa via Claude Code CLI (Analista de Vídeo) ----------
// Dispara `claude -p` com as variáveis do proxy (mesmo esquema do fcc-claude),
// prompt entra por stdin (evita problema de aspas no Windows),
// cwd = pasta do agente (arquivos gerados caem no histórico dele).
app.post("/api/task", (req, res) => {
  const { agentId, message, filePath } = req.body || {};
  const agent = loadAgents().find(a => a.id === agentId);
  if (!agent) return res.status(400).json({ error: "agentId inválido" });

  const cwd = agentDir(agent.id);
  setStatus(agent.id, "working", (message || "").slice(0, 70));

  // Prompt: instruções do agente + tarefa + arquivo anexado (se houver)
  let prompt = `[INSTRUÇÕES DO AGENTE]\n${agent.systemPrompt}\n\n[TAREFA]\n${message || ""}`;
  if (filePath) prompt += `\n\n[ARQUIVO ENVIADO PELO USUÁRIO]\n${filePath}`;

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");

  let proc;
  try {
    proc = spawn(CONFIG.claudeCommand, [
      "-p",
      "--output-format", "text",
      "--dangerously-skip-permissions" // necessário no modo não-interativo pra skill watch rodar ferramentas
    ], {
      cwd,
      shell: true, // no Windows o `claude` é um .cmd
      env: {
        ...process.env,
        ANTHROPIC_BASE_URL: CONFIG.baseUrl,
        ANTHROPIC_AUTH_TOKEN: CONFIG.apiKey,
        ANTHROPIC_API_KEY: CONFIG.apiKey
      }
    });
  } catch (err) {
    setStatus(agent.id, "idle");
    return res.end("⚠ Não consegui iniciar o Claude Code: " + err.message);
  }

  const timeout = setTimeout(() => {
    proc.kill();
    res.write("\n\n⚠ Tempo limite atingido (" + CONFIG.taskTimeoutMinutes + " min). Tarefa cancelada.");
  }, CONFIG.taskTimeoutMinutes * 60 * 1000);

  proc.stdin.on("error", () => {}); // evita crash se o processo morrer antes do stdin
  proc.stdin.write(prompt);
  proc.stdin.end();

  proc.stdout.on("data", chunk => res.write(chunk));
  proc.stderr.on("data", chunk => {
    const t = chunk.toString();
    // erros reais vão pro chat; ruído de progresso é ignorado
    if (/error|not found|não|failed/i.test(t)) res.write("\n[erro] " + t);
  });

  proc.on("error", err => {
    clearTimeout(timeout);
    setStatus(agent.id, "idle");
    if (err.code === "ENOENT") {
      res.end("⚠ Comando '" + CONFIG.claudeCommand + "' não encontrado. O Claude Code está instalado nesse PC?");
    } else {
      res.end("⚠ Erro ao rodar o Claude Code: " + err.message);
    }
  });

  proc.on("close", code => {
    clearTimeout(timeout);
    setStatus(agent.id, "idle");
    if (code !== 0 && code !== null) res.write("\n\n[processo terminou com código " + code + "]");
    res.end();
  });

  // se o navegador fechar/cancelar no meio, mata o processo
  // (res "close" + writableEnded=false = cliente desconectou de verdade)
  res.on("close", () => {
    if (!res.writableEnded) {
      try { proc.kill(); } catch {}
      setStatus(agent.id, "idle");
    }
  });
});

// ---------- Start ----------
for (const a of loadAgents()) setStatus(a.id, "idle");
// Por padrão escuta só no próprio PC (127.0.0.1). O celular chega pelo Tailscale
// (tailscale serve → HTTPS dentro da sua rede privada). Para liberar na rede local,
// defina "host": "0.0.0.0" no config.json.
const HOST = CONFIG.host || "127.0.0.1";
const PORT = Number(process.env.JAYS_PORT) || CONFIG.port;
const server = app.listen(PORT, HOST, () => {
  console.log(`\n  Jay's Co., Ltd. rodando em  http://localhost:${PORT}`);
  console.log(`  Proxy: ${CONFIG.baseUrl}  |  Modelo: ${CONFIG.model}`);
  console.log(`  Claude CLI: ${CONFIG.claudeCommand} (Analista de Vídeo)`);
  console.log(SENHA ? `  🔒 Senha de acesso ATIVADA (tokens por aparelho)` : `  ⚠ Sem senha (defina "senha" no config.json antes de expor na internet)`);
  console.log(`  Escutando em ${HOST}:${PORT}`);
  console.log("");
});
mountGestor(app, server, { config: CONFIG, auth });

// Encerramento seguro: fecha conexões e deixa tarefas em estado recuperável
function encerrar(sig) {
  console.log("  Encerrando (" + sig + ")...");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on("SIGINT", () => encerrar("SIGINT"));
process.on("SIGTERM", () => encerrar("SIGTERM"));
process.on("uncaughtException", e => { console.error("  [erro não tratado]", e); });
process.on("unhandledRejection", e => { console.error("  [promessa rejeitada]", e); });
