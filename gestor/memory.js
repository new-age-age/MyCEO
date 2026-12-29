// ============================================================
// Gestor — memória permanente
// - Fatos/preferências/instruções/decisões com busca FTS5 (BM25)
// - Projetos da empresa
// - Conversas com resumo rolante (o modelo nunca recebe o histórico inteiro)
// Ideia de "nível de confiança" (usuario/auto/revisada) adaptada do OpenJarvis:
// fatos extraídos automaticamente não viram instrução permanente sem revisão.
// ============================================================
import { db, now, ftsQuery, uid, getSetting, setSetting } from "./db.js";

// ---------- Categorias ----------
// O que o sistema sabe classificar e recuperar. Nenhuma memória fora desta
// lista é gravada (a categoria chega sempre normalizada).
export const CATEGORIAS = [
  "fato", "preferencia", "instrucao", "decisao", "projeto",
  "problema", "solucao", "erro_solucao", "objetivo", "autorizacao",
];
//_memória_: decisão + solução de erro (o par que vira aprendizado permanente)
const CATEGORIAS_DECISAO = ["decisao", "erro_solucao"];

export function normalizarCategoria(c) {
  let s = String(c || "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  s = s.replace(/[^a-z_]/g, "_").replace(/^_+|_+$/g, "");
  if (CATEGORIAS.includes(s)) return s;
  const alias = { solucao_erro: "erro_solucao", erro: "problema", fact: "fato", preference: "preferencia", instruction: "instrucao", decision: "decisao", project: "projeto", objetivo_memoria: "objetivo" };
  return alias[s] || "fato";
}

// ---------- Fatos ----------
export function addMemory({ texto, categoria = "fato", projeto = "", importancia = 2, fixa = 0, confianca = "usuario", origem = "" }) {
  texto = String(texto || "").trim();
  if (!texto) throw new Error("texto vazio");
  categoria = normalizarCategoria(categoria);
  // dedupe simples: mesmo texto normalizado → atualiza
  const norm = texto.toLowerCase().replace(/\s+/g, " ");
  const dup=db.prepare("SELECT id FROM memories WHERE projeto=? AND categoria=? AND (lower(texto)=? OR texto=?)").get(projeto||"",categoria,norm,texto);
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

// ---------- API de alto nível (categorias garantidas) ----------
// Preferência da CEO: entra na memória como 'preferencia' e volta em toda
// consulta sobre o assunto (importancia alta + busca textual).
export function registrarPreferencia({ texto, projeto = "", origem = "", importancia = 3, fixa = 0 }) {
  return addMemory({ texto: String(texto || "").trim(), categoria: "preferencia", projeto, importancia, fixa, confianca: "usuario", origem });
}
// Decisão: fica no grupo de decisões recentes, sempre presente no contexto.
export function registrarDecisao({ texto, projeto = "", origem = "", importancia = 3, fixa = 0, confianca = "usuario" }) {
  return addMemory({ texto: String(texto || "").trim(), categoria: "decisao", projeto, importancia, fixa, confianca, origem });
}
// Erro + solução (aprendizado permanente): só entra com a solução à mão.
export function registrarErroSolucao({ erro, solucao, projeto = "", tarefa = "", origem = "", importancia = 3 }) {
  const e = String(erro || "").trim(), s = String(solucao || "").trim();
  if (!e || !s) throw new Error("erro e solução são obrigatórios");
  const texto = `Erro: ${e} — Solução: ${s}${tarefa ? ` (tarefa ${tarefa})` : ""}`;
  return addMemory({ texto, categoria: "erro_solucao", projeto, importancia, fixa: 0, confianca: "revisada", origem });
}
// Fato durável ligado a um projeto.
export function registrarProjeto({ texto, projeto = "", origem = "", importancia = 2 }) {
  return addMemory({ texto: String(texto || "").trim(), categoria: "projeto", projeto, importancia, fixa: 0, confianca: "usuario", origem });
}

// ---------- Detecção automática de diretivas da CEO ----------
// "sempre"/"nunca" → instrução permanente (entra SEMPRE no contexto)
// "prefiro"/"não quero" → preferência (entra por relevância e por importância)
const RX_DIRETIVA = /(?:\b(sempre|nunca|nunca\s+mais|n[ãa]o\s+(?:quero|prefiro|fa[çc]o|gosto)|prefiro|preferimos|gosto\s+(?:mais|mais\s+de)|de\s+agora\s+em\s+diante)\b)/i;
const RX_PREFERENCIA = /(?:\b(prefiro|preferimos|gosto\s+(?:mais|mais\s+de)|n[ãa]o\s+(?:quero|prefiro|gosto)|de\s+agora\s+em\s+diante)\b)/i;

export function detectarDiretivas(texto) {
  const t = String(texto || "");
  if (!t.trim() || t.includes("?")) return [];
  const out = [];
  for (const bruta of t.split(/[\n;]+|(?<=[.!?])\s+/)) {
    const frase = bruta.trim();
    if (frase.length < 12 || frase.length > 400) continue;
    if (!RX_DIRETIVA.test(frase)) continue;
    const ehPreferencia = RX_PREFERENCIA.test(frase) && !/\b(sempre|nunca)\b/i.test(frase);
    out.push({
      categoria: ehPreferencia ? "preferencia" : "instrucao",
      texto: frase,
      fixa: ehPreferencia ? 0 : 1,
      importancia: ehPreferencia ? 3 : 3,
    });
  }
  return out.slice(0, 3);
}

// Grava automaticamente as diretivas declaradas pela CEO (sem depender do modelo)
// e devolve quantas foram registradas.
export function registrarDiretivas(texto, { projeto = "", origem = "" } = {}) {
  let n = 0;
  for (const d of detectarDiretivas(texto)) {
    try {
      const prefixo = d.categoria === "preferencia" ? "Preferência declarada pela CEO: " : "Instrução permanente da CEO: ";
      addMemory({ texto: prefixo + d.texto, categoria: d.categoria, projeto, importancia: d.importancia, fixa: d.fixa, confianca: "usuario", origem: origem || "auto:diretiva" });
      n++;
    } catch {}
  }
  return n;
}

// ---------- Detecção automática de decisões ----------
const RX_DECISAO = /\b(decidid[oa]s?|decidimos|ficou\s+decidido|foi\s+decidido|adotad[oa]s?|adotamos|vamos\s+(?:usar|adotar|seguir)|optei\s+por|escolhemos|passamos\s+a\s+usar|mudamos\s+para|o\s+gestor\s+vai\s+usar)\b/i;

export function detectarDecisoes(texto) {
  const t = String(texto || "");
  if (!t.trim() || t.includes("?")) return [];
  const out = [];
  for (const bruta of t.split(/[\n;]+|(?<=[.!?])\s+/)) {
    const frase = bruta.trim();
    if (frase.length < 12 || frase.length > 400) continue;
    if (!RX_DECISAO.test(frase)) continue;
    out.push({ texto: frase, categoria: "decisao", importancia: 3, fixa: 0 });
  }
  return out.slice(0, 2);
}

// Grava automaticamente as decisões declaradas pela CEO.
export function registrarDecisoes(texto, { projeto = "", origem = "" } = {}) {
  let n = 0;
  for (const d of detectarDecisoes(texto)) {
    try {
      addMemory({ texto: "Decisão da CEO: " + d.texto, categoria: "decisao", projeto, importancia: d.importancia, fixa: 0, confianca: "usuario", origem: origem || "auto:decisao" });
      n++;
    } catch {}
  }
  return n;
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

// Recuperação seletiva para o contexto de um turno.
// O contexto de QUALQUER conversa nova leva: fixas + relevantes (busca por
// texto) + decisões recentes + memórias do projeto em foco.
export function recall(texto, limite = 8, { projeto = "", limiteDecisoes = 6, limiteProjeto = 6 } = {}) {
  const fixas = db.prepare("SELECT * FROM memories WHERE fixa=1 ORDER BY importancia DESC, atualizado DESC LIMIT 15").all();
  let relevantes = [];
  const fq = ftsQuery(texto);
  if (fq) {
    try {
      relevantes = db.prepare(`SELECT m.*, bm25(memories_fts) AS score FROM memories_fts f JOIN memories m ON m.id=f.rowid
        WHERE memories_fts MATCH ? AND m.fixa=0 ORDER BY score - (m.importancia * 0.6) LIMIT ?`).all(fq, limite);
    } catch { relevantes = []; }
  }
  // decisões recentes (o que já foi decidido não se redecide a cada conversa)
  const decisoes = db.prepare(`SELECT * FROM memories WHERE categoria IN (${CATEGORIAS_DECISAO.map(() => "?").join(",")})
    ORDER BY importancia DESC, atualizado DESC LIMIT ?`).all(...CATEGORIAS_DECISAO, limiteDecisoes);
  // memórias do projeto citado no assunto/na conversa
  let doProjeto = [];
  const p = String(projeto || "").trim();
  if (p) {
    doProjeto = db.prepare(`SELECT * FROM memories WHERE projeto=? AND fixa=0 AND categoria NOT IN (${CATEGORIAS_DECISAO.map(() => "?").join(",")})
      ORDER BY importancia DESC, atualizado DESC LIMIT ?`).all(p, ...CATEGORIAS_DECISAO, limiteProjeto);
  }
  // completa com as mais recentes importantes se a busca trouxe pouco
  if (relevantes.length < 3) {
    const extra = db.prepare("SELECT * FROM memories WHERE fixa=0 AND importancia>=3 ORDER BY atualizado DESC LIMIT ?").all(5);
    for (const e of extra) if (!relevantes.find(r => r.id === e.id)) relevantes.push(e);
  }
  const ids = [...new Set([...fixas, ...relevantes, ...decisoes, ...doProjeto].map(m => m.id))];
  if (ids.length) db.prepare(`UPDATE memories SET usado=usado+1 WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
  return { fixas, relevantes, decisoes, doProjeto };
}

// Só as decisões (usado no teste e no painel)
export function listDecisoes(limite = 20) {
  return db.prepare(`SELECT * FROM memories WHERE categoria IN (${CATEGORIAS_DECISAO.map(() => "?").join(",")})
    ORDER BY atualizado DESC LIMIT ?`).all(...CATEGORIAS_DECISAO, limite);
}

// Descobre de qual projeto a fala trata (nome do projeto citado no texto).
// Só casa por palavra EXATA (o termo precisa aparecer como palavra inteira),
// senão "app" puxaria o projeto errado e o contexto vinha contaminado.
export function detectarProjeto(texto) {
  const t = String(texto || "").toLowerCase();
  if (!t.trim()) return "";
  const palavras = new Set(t.split(/[^a-z0-9áàâãéêíóôõúüç]+/i).filter(Boolean));
  const achados = [];
  const candidatos = [...listProjects().map(p => p.nome)];
  // nomes de projeto citados nas memórias também contam (projeto ainda não cadastrado)
  for (const m of db.prepare("SELECT DISTINCT projeto FROM memories WHERE projeto<>''").all()) candidatos.push(m.projeto);
  for (const nome of [...new Set(candidatos)]) {
    const n = String(nome || "").toLowerCase();
    if (!n) continue;
    // casa o nome inteiro como palavra exata
    const tokens = n.split(/[^a-z0-9áàâãéêíóôõúüç]+/i).filter(Boolean);
    if (tokens.length && tokens.every(tk => palavras.has(tk)) && tokens.length >= 2) { achados.push({ nome, peso: n.length }); continue; }
    // casa uma palavra significativa do nome
    const partes = tokens.filter(x => x.length > 3 && !["jay", "co", "ltd", "app", "the"].includes(x));
    for (const parte of partes) if (palavras.has(parte)) { achados.push({ nome, peso: parte.length }); break; }
  }
  achados.sort((a, b) => b.peso - a.peso);
  return achados[0]?.nome || "";
}

// ---------- Aprendizado de erro → solução ----------
// Quando uma tarefa que JÁ FALHOU é concluída com verificação aprovada, o
// par erro/solução vira memória permanente (categoria erro_solucao): o mesmo
// erro não se repete porque a solução já está no contexto.
export function registrarAprendizadoTarefa(tarefa) {
  const t = tarefa || {};
  const estado = String(t.estado || "");
  const tentativas = Number(t.tentativas || 0);
  if(estado!=="concluida" || !/^APROVADO\b/iu.test(String(t.veredito||'').trim()))return null;
  const anterior=t.id && db.prepare(`SELECT texto FROM task_events WHERE task=?
    AND tipo IN ('estado','revisao') AND (texto LIKE '%REPROVADO%' OR texto LIKE '%falhou%')
    ORDER BY id DESC LIMIT 1`).get(t.id);
  if(!anterior && tentativas<2)return null;
  const solucao=String(t.resultado||'').trim().slice(0,900);
  if(!solucao || !t.id)return null;
  const erro=String(anterior?.texto||'Nova tentativa após execução sem confirmação').slice(0,600);
  return registrarErroSolucao({erro,solucao,projeto:String(t.projeto||''),tarefa:t.id,origem:'tarefa:'+t.id});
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
      WHERE messages_fts MATCH ? AND m.conversa NOT GLOB 'empresa_*' AND m.conversa NOT GLOB 'auto_*' AND m.conversa<>'direcao_empresas' ORDER BY bm25(messages_fts) LIMIT ?`).all(fq, limite);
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

// A fila guarda referências. Nunca copia falas nem reprocessa o histórico de rotinas.
db.exec(`CREATE TABLE IF NOT EXISTS manutencao_memoria(
  conversa TEXT PRIMARY KEY, ate INTEGER NOT NULL, tentativas INTEGER NOT NULL DEFAULT 0,
  proxima INTEGER NOT NULL DEFAULT 0, erro TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS revisao_memoria(
  conversa TEXT NOT NULL, ate INTEGER NOT NULL, motivo TEXT NOT NULL, criado INTEGER NOT NULL,
  PRIMARY KEY(conversa,ate)
);`);
export function solicitarManutencao(conversa) {
  if(/^(auto_|empresa_|direcao_empresas$)/.test(conversa))return;
  const ate=db.prepare("SELECT MAX(id) id FROM messages WHERE conversa=?").get(conversa).id;
  if(!ate)return;
  db.prepare(`INSERT INTO manutencao_memoria(conversa,ate) VALUES(?,?)
    ON CONFLICT(conversa) DO UPDATE SET ate=max(ate,excluded.ate),proxima=CASE WHEN tentativas=0 THEN 0 ELSE proxima END`).run(conversa,ate);
}
export function loteFatos(conversa,chave,ate,fatos) {
  db.exec("SAVEPOINT lote_fatos");
  try {
    if(Number(getSetting(chave,0))>=ate){db.exec("RELEASE lote_fatos");return 0}
    let n=0;
    for(const f of fatos) {
      const r=addMemory({...f,confianca:'auto',origem:'extracao:'+conversa});
      if(!r.duplicada)n++;
    }
    setSetting(chave,ate);
    db.exec("RELEASE lote_fatos");
    return n;
  }catch(e){db.exec("ROLLBACK TO lote_fatos; RELEASE lote_fatos");throw e}
}
