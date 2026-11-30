// ============================================================
// Gestor — banco de dados persistente (SQLite nativo do Node, sem dependência)
// Tudo que precisa sobreviver a reinicializações mora aqui:
// memória, conversas, projetos, tarefas, automações, permissões,
// aprovações, auditoria, dispositivos e inscrições de notificação.
// ============================================================
import { DatabaseSync } from "node:sqlite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// GESTOR_DATA_DIR: instância de testes usa um banco separado (nunca mistura teste com dados reais da CEO)
export const DATA_DIR = process.env.GESTOR_DATA_DIR || path.join(__dirname, "..", "data");
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "gestor.db"));
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000;");

db.exec(`
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  texto TEXT NOT NULL,
  categoria TEXT NOT NULL DEFAULT 'fato',      -- fato | preferencia | instrucao | decisao | problema | solucao | objetivo | autorizacao
  projeto TEXT DEFAULT '',
  importancia INTEGER NOT NULL DEFAULT 2,       -- 1 baixa .. 3 alta
  fixa INTEGER NOT NULL DEFAULT 0,              -- 1 = sempre entra no contexto
  confianca TEXT NOT NULL DEFAULT 'usuario',    -- usuario | auto | revisada
  origem TEXT DEFAULT '',
  criado INTEGER NOT NULL,
  atualizado INTEGER NOT NULL,
  usado INTEGER NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(texto, projeto, categoria, content='memories', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS mem_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, texto, projeto, categoria) VALUES (new.id, new.texto, new.projeto, new.categoria);
END;
CREATE TRIGGER IF NOT EXISTS mem_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, texto, projeto, categoria) VALUES ('delete', old.id, old.texto, old.projeto, old.categoria);
END;
CREATE TRIGGER IF NOT EXISTS mem_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, texto, projeto, categoria) VALUES ('delete', old.id, old.texto, old.projeto, old.categoria);
  INSERT INTO memories_fts(rowid, texto, projeto, categoria) VALUES (new.id, new.texto, new.projeto, new.categoria);
END;

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  canal TEXT NOT NULL DEFAULT 'texto',          -- voz | texto | automacao
  titulo TEXT DEFAULT '',
  resumo TEXT DEFAULT '',                       -- resumo rolante das mensagens antigas
  resumo_ate INTEGER NOT NULL DEFAULT 0,        -- id da última mensagem resumida
  criado INTEGER NOT NULL,
  atualizado INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversa TEXT NOT NULL,
  papel TEXT NOT NULL,                          -- user | assistant | evento
  texto TEXT NOT NULL,
  meta TEXT DEFAULT '{}',
  criado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversa, id);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(texto, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS msg_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, texto) VALUES (new.id, new.texto);
END;
CREATE TRIGGER IF NOT EXISTS msg_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, texto) VALUES ('delete', old.id, old.texto);
END;

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL UNIQUE,
  descricao TEXT DEFAULT '',
  caminho TEXT DEFAULT '',
  status TEXT DEFAULT 'SEM DADO',
  objetivo TEXT DEFAULT '',
  prioridade INTEGER NOT NULL DEFAULT 2,
  proximo_passo TEXT DEFAULT '',
  prazo TEXT DEFAULT '',
  atualizado INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  executor TEXT NOT NULL,                       -- claude | codex | powershell | gestor
  titulo TEXT NOT NULL,
  objetivo TEXT NOT NULL,
  diretorio TEXT DEFAULT '',
  projeto TEXT DEFAULT '',
  criterio TEXT DEFAULT '',                     -- critério de aceitação (texto)
  verificacao TEXT DEFAULT '',                  -- comando de verificação (PowerShell)
  estado TEXT NOT NULL DEFAULT 'fila',          -- fila | executando | verificando | concluida | falhou | cancelada | interrompida | aguardando
  progresso TEXT DEFAULT '',
  resultado TEXT DEFAULT '',
  veredito TEXT DEFAULT '',
  sessao_executor TEXT DEFAULT '',              -- session id do Claude Code / thread do Codex (para continuar)
  tentativas INTEGER NOT NULL DEFAULT 0,
  max_tentativas INTEGER NOT NULL DEFAULT 2,
  hash TEXT DEFAULT '',
  origem TEXT DEFAULT '',
  pid INTEGER DEFAULT 0,
  criado INTEGER NOT NULL,
  iniciado INTEGER DEFAULT 0,
  finalizado INTEGER DEFAULT 0,
  atualizado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_estado ON tasks(estado);
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task TEXT NOT NULL,
  tipo TEXT NOT NULL,
  texto TEXT NOT NULL,
  criado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tev ON task_events(task, id);

CREATE TABLE IF NOT EXISTS task_checkpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task TEXT NOT NULL,
  etapa TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'ok',            -- ok | interrompida | ...
  dados TEXT DEFAULT '',
  criado INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chk ON task_checkpoints(task, id);

CREATE TABLE IF NOT EXISTS task_progresso (
  task TEXT PRIMARY KEY,
  digital TEXT,
  checkpoints INTEGER,
  ultimo_real INTEGER,
  diagnosticado INTEGER DEFAULT 0,
  verificado INTEGER
);

CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  objetivo TEXT NOT NULL,
  agenda TEXT NOT NULL,                         -- JSON {tipo:"intervalo",minutos} | {tipo:"diario",hora:"08:30",dias:[1..7]}
  acao TEXT NOT NULL,                           -- JSON {tipo:"gestor"|"tarefa"|"powershell", ...}
  condicao TEXT DEFAULT '',
  permissoes TEXT DEFAULT '[]',
  ativa INTEGER NOT NULL DEFAULT 1,
  proxima INTEGER DEFAULT 0,
  ultima INTEGER DEFAULT 0,
  ultimo_status TEXT DEFAULT '',
  falhas_seguidas INTEGER NOT NULL DEFAULT 0,
  criado INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automacao TEXT NOT NULL,
  status TEXT NOT NULL,
  saida TEXT DEFAULT '',
  inicio INTEGER NOT NULL,
  fim INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS permissions (
  categoria TEXT PRIMARY KEY,
  politica TEXT NOT NULL,                       -- auto | perguntar | negar
  atualizado INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  categoria TEXT NOT NULL,
  resumo TEXT NOT NULL,
  ferramenta TEXT NOT NULL,
  args TEXT NOT NULL,
  contexto TEXT DEFAULT '{}',
  estado TEXT NOT NULL DEFAULT 'pendente',      -- pendente | aprovada | negada | expirada | executada
  resultado TEXT DEFAULT '',
  criado INTEGER NOT NULL,
  decidido INTEGER DEFAULT 0,
  decidido_por TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quando INTEGER NOT NULL,
  origem TEXT NOT NULL,
  acao TEXT NOT NULL,
  detalhe TEXT DEFAULT '',
  decisao TEXT DEFAULT '',
  resultado TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  agente TEXT DEFAULT '',
  criado INTEGER NOT NULL,
  visto INTEGER NOT NULL,
  ip TEXT DEFAULT '',
  revogado INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  device TEXT DEFAULT '',
  dados TEXT NOT NULL,
  criado INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titulo TEXT NOT NULL,
  texto TEXT NOT NULL,
  tipo TEXT DEFAULT 'info',
  chave TEXT DEFAULT '',
  lida INTEGER NOT NULL DEFAULT 0,
  criado INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  divisao TEXT NOT NULL,
  descricao TEXT NOT NULL,
  caminho TEXT NOT NULL,
  tamanho INTEGER NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS skills_fts USING fts5(id UNINDEXED, nome, divisao, descricao, corpo, tokenize='unicode61 remove_diacritics 2');
`);
// migrações: evidências estruturadas das tarefas (idempotente)
for (const [col, tipo] of [["evidencias", "TEXT DEFAULT ''"], ["ultima_atividade", "INTEGER DEFAULT 0"], ["codigo_retorno", "INTEGER"], ["briefing", "TEXT DEFAULT ''"], ["modelo", "TEXT DEFAULT 'gratis'"]]) {
  try { db.exec(`ALTER TABLE tasks ADD COLUMN ${col} ${tipo}`); } catch {}
}

export const now = () => Date.now();

export function getSetting(k, def = null) {
  const r = db.prepare("SELECT valor FROM settings WHERE chave=?").get(k);
  if (!r) return def;
  try { return JSON.parse(r.valor); } catch { return r.valor; }
}
export function setSetting(k, v) {
  db.prepare("INSERT INTO settings(chave,valor) VALUES(?,?) ON CONFLICT(chave) DO UPDATE SET valor=excluded.valor").run(k, JSON.stringify(v));
}

export function audit(origem, acao, detalhe = "", decisao = "", resultado = "") {
  db.prepare("INSERT INTO audit(quando,origem,acao,detalhe,decisao,resultado) VALUES(?,?,?,?,?,?)")
    .run(now(), String(origem).slice(0, 60), String(acao).slice(0, 80), String(detalhe).slice(0, 2000), String(decisao).slice(0, 40), String(resultado).slice(0, 2000));
}

export function uid(prefix = "") {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Transforma texto livre em consulta FTS5 segura (OR entre termos relevantes)
const STOP = new Set("a o os as de da do das dos e é em um uma uns umas para pra por com sem que se no na nos nas ao aos à às me mim meu minha meus minhas eu você voce ele ela isso esse essa este esta isto aquilo lá la aí ai já ja não nao sim mas mais menos muito pouco como quando onde qual quais quem tem ter tá ta está esta estou vou vai foi ser sou são sao seu sua seus suas nosso nossa gestor favor por pode poderia quero queria preciso the and of to in is it on for".split(" "));
export function ftsQuery(text, max = 12) {
  const words = String(text || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
  const uniq = [...new Set(words)].slice(0, max);
  if (!uniq.length) return null;
  return uniq.map(w => `"${w}"*`).join(" OR ");
}
