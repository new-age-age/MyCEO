// ============================================================
// Gestor — memória permanente
// - Fatos/preferências/instruções/decisões com busca FTS5 (BM25)
// - Projetos da empresa
// - Conversas com resumo rolante (o modelo nunca recebe o histórico inteiro)
// Ideia de "nível de confiança" (usuario/auto/revisada) adaptada do OpenJarvis:
// fatos extraídos automaticamente não viram instrução permanente sem revisão.
// ============================================================
import { db, now, ftsQuery, uid } from "./db.js";

// ---------- Fatos ----------
export function addMemory({ texto, categoria = "fato", projeto = "", importancia = 2, fixa = 0, confianca = "usuario", origem = "" }) {
  texto = String(texto || "").trim();
  if (!texto) throw new Error("texto vazio");
  // dedupe simples: mesmo texto normalizado → atualiza
  const norm = texto.toLowerCase().replace(/\s+/g, " ");
  const dup = db.prepare("SELECT id FROM memories WHERE lower(texto)=?").get(norm);
  if (dup) {
    db.prepare("UPDATE memories SET importancia=max(importancia,?), atualizado=? WHERE id=?").run(importancia, now(), dup.id);
    return { id: dup.id, duplicada: true };
  }
  // instrução permanente vinda de extração automática NÃO fica fixa sem revisão
  if (confianca === "auto" && (categoria === "instrucao" || categoria === "autorizacao")) fixa = 0;
  const r = db.prepare(`INSERT INTO memories(texto,categoria,projeto,importancia,fixa,confianca,origem,criado,atualizado)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(texto, categoria, projeto || "", importancia, fixa ? 1 : 0, confianca, origem, now(), now());
  return { id: Number(r.lastInsertRowid) };
}

export function updateMemory(id, campos) {
  const m = db.prepare("SELECT * FROM memories WHERE id=?").get(id);
  if (!m) throw new Error("memória não encontrada");
  const v = { ...m, ...campos };
  db.prepare("UPDATE memories SET texto=?,categoria=?,projeto=?,importancia=?,fixa=?,confianca=?,atualizado=? WHERE id=?")
    .run(v.texto, v.categoria, v.projeto || "", v.importancia, v.fixa ? 1 : 0, campos.confianca || (m.confianca === "auto" ? "revisada" : m.confianca), now(), id);
  return db.prepare("SELECT * FROM memories WHERE id=?").get(id);
}

export function deleteMemory(id) {
  return db.prepare("DELETE FROM memories WHERE id=?").run(id).changes > 0;
}

export function listMemories({ q = "", categoria = "", limite = 200 } = {}) {
  if (q) {
    const fq = ftsQuery(q);
    if (!fq) return [];
    return db.prepare(`SELECT m.* FROM memories_fts f JOIN memories m ON m.id=f.rowid WHERE memories_fts MATCH ? ${categoria ? "AND m.categoria=?" : ""} ORDER BY bm25(memories_fts) LIMIT ?`)
      .all(...[fq, ...(categoria ? [categoria] : []), limite]);
  }
  return db.prepare(`SELECT * FROM memories ${categoria ? "WHERE categoria=?" : ""} ORDER BY fixa DESC, importancia DESC, atualizado DESC LIMIT ?`)
    .all(...[...(categoria ? [categoria] : []), limite]);
}

// Recuperação seletiva para o contexto de um turno
export function recall(texto, limite = 8) {
  const fixas = db.prepare("SELECT * FROM memories WHERE fixa=1 ORDER BY importancia DESC, atualizado DESC LIMIT 15").all();
  let relevantes = [];
  const fq = ftsQuery(texto);
  if (fq) {
    try {
      relevantes = db.prepare(`SELECT m.*, bm25(memories_fts) AS score FROM memories_fts f JOIN memories m ON m.id=f.rowid
        WHERE memories_fts MATCH ? AND m.fixa=0 ORDER BY score - (m.importancia * 0.6) LIMIT ?`).all(fq, limite);
    } catch { relevantes = []; }
  }
  // completa com as mais recentes importantes se a busca trouxe pouco
  if (relevantes.length < 3) {
    const extra = db.prepare("SELECT * FROM memories WHERE fixa=0 AND importancia>=3 ORDER BY atualizado DESC LIMIT ?").all(5);
    for (const e of extra) if (!relevantes.find(r => r.id === e.id)) relevantes.push(e);
  }
  const ids = [...fixas, ...relevantes].map(m => m.id);
  if (ids.length) db.prepare(`UPDATE memories SET usado=usado+1 WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
  return { fixas, relevantes };
}

// ---------- Projetos ----------
export function upsertProject(p) {
  const nome = String(p.nome || "").trim();
  if (!nome) throw new Error("nome do projeto obrigatório");
  const ex = db.prepare("SELECT * FROM projects WHERE lower(nome)=lower(?)").get(nome);
  const v = { descricao: "", caminho: "", status: "SEM DADO", objetivo: "", prioridade: 2, proximo_passo: "", prazo: "", ...(ex || {}), ...Object.fromEntries(Object.entries(p).filter(([, x]) => x !== undefined && x !== null)) };
  if (ex) {
    db.prepare("UPDATE projects SET descricao=?,caminho=?,status=?,objetivo=?,prioridade=?,proximo_passo=?,prazo=?,atualizado=? WHERE id=?")
      .run(v.descricao, v.caminho, v.status, v.objetivo, Number(v.prioridade) || 2, v.proximo_passo, v.prazo, now(), ex.id);
  } else {
    db.prepare("INSERT INTO projects(nome,descricao,caminho,status,objetivo,prioridade,proximo_passo,prazo,atualizado) VALUES(?,?,?,?,?,?,?,?,?)")
      .run(nome, v.descricao, v.caminho, v.status, v.objetivo, Number(v.prioridade) || 2, v.proximo_passo, v.prazo, now());
  }
  return db.prepare("SELECT * FROM projects WHERE lower(nome)=lower(?)").get(nome);
}
export function listProjects() {
  return db.prepare("SELECT * FROM projects ORDER BY prioridade DESC, atualizado DESC").all();
}
export function deleteProject(nome) {
  return db.prepare("DELETE FROM projects WHERE lower(nome)=lower(?)").run(nome).changes > 0;
}

// ---------- Conversas ----------
export function getOrCreateConversation(id, canal = "texto") {
  let c = id ? db.prepare("SELECT * FROM conversations WHERE id=?").get(id) : null;
  if (!c) {
    id = id || uid("c_");
    db.prepare("INSERT INTO conversations(id,canal,criado,atualizado) VALUES(?,?,?,?)").run(id, canal, now(), now());
    c = db.prepare("SELECT * FROM conversations WHERE id=?").get(id);
  }
  return c;
}
// A conversa "principal" é única e contínua: voz e texto compartilham o mesmo fio,
// assim o Gestor nunca perde o contexto ao trocar de canal ou de aparelho.
export const MAIN = "principal";
export function mainConversation() { return getOrCreateConversation(MAIN, "misto"); }

export function addMessage(conversa, papel, texto, meta = {}) {
  const r = db.prepare("INSERT INTO messages(conversa,papel,texto,meta,criado) VALUES(?,?,?,?,?)")
    .run(conversa, papel, String(texto), JSON.stringify(meta), now());
  db.prepare("UPDATE conversations SET atualizado=? WHERE id=?").run(now(), conversa);
  return Number(r.lastInsertRowid);
}
export function recentMessages(conversa, n = 14) {
  return db.prepare("SELECT * FROM messages WHERE conversa=? ORDER BY id DESC LIMIT ?").all(conversa, n).reverse();
}
export function messagesAfter(conversa, afterId, limit = 500) {
  return db.prepare("SELECT * FROM messages WHERE conversa=? AND id>? ORDER BY id LIMIT ?").all(conversa, afterId, limit);
}
export function searchHistory(q, limite = 6) {
  const fq = ftsQuery(q);
  if (!fq) return [];
  try {
    return db.prepare(`SELECT m.id, m.papel, m.texto, m.criado FROM messages_fts f JOIN messages m ON m.id=f.rowid
      WHERE messages_fts MATCH ? ORDER BY bm25(messages_fts) LIMIT ?`).all(fq, limite);
  } catch { return []; }
}
export function setSummary(conversa, resumo, ateId) {
  db.prepare("UPDATE conversations SET resumo=?, resumo_ate=? WHERE id=?").run(resumo, ateId, conversa);
}

// Semente inicial: projetos conhecidos neste PC (status real fica "SEM DADO" até o Gestor verificar)
export function seedIfEmpty(seed) {
  const n = db.prepare("SELECT count(*) AS n FROM projects").get().n;
  if (n === 0) for (const p of seed.projetos || []) upsertProject(p);
  const m = db.prepare("SELECT count(*) AS n FROM memories").get().n;
  if (m === 0) for (const f of seed.memorias || []) addMemory(f);
}
