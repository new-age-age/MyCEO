import { randomUUID } from 'node:crypto';
import { db } from './db.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS meta_usos (
    id TEXT PRIMARY KEY,
    perfil TEXT NOT NULL,
    versao INTEGER NOT NULL,
    entrada TEXT NOT NULL,
    resposta TEXT,
    erro TEXT,
    contexto TEXT,
    criado INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS meta_usos_perfil ON meta_usos(perfil, criado DESC);
  CREATE TABLE IF NOT EXISTS meta_contextos (
    conversa TEXT PRIMARY KEY,
    dados TEXT NOT NULL,
    atualizado INTEGER NOT NULL
  );
`);

const gravarUso = db.prepare('INSERT INTO meta_usos VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const limparUsos = db.prepare(`
  DELETE FROM meta_usos WHERE perfil=? AND id IN (
    SELECT id FROM meta_usos WHERE perfil=? ORDER BY criado DESC, rowid DESC LIMIT -1 OFFSET 30
  )
`);
const ultimo = db.prepare('SELECT * FROM meta_usos WHERE perfil=? ORDER BY criado DESC, rowid DESC LIMIT 1');
const buscar = db.prepare('SELECT * FROM meta_usos WHERE perfil=? AND id=?');

export function registrarUso(perfil, entrada, resultado, contexto) {
  const id = randomUUID();
  gravarUso.run(id, perfil.id, perfil.versao, entrada, resultado.resposta ?? null,
    resultado.erro ?? null, contexto ? JSON.stringify(contexto) : null, Date.now());
  limparUsos.run(perfil.id, perfil.id);
  return id;
}

export function obterUso(perfil, id) {
  return id ? buscar.get(perfil, id) : ultimo.get(perfil);
}

export function usosRecentes() {
  return db.prepare(`
    SELECT id, perfil, versao, resposta, erro, criado FROM meta_usos
    WHERE rowid IN (SELECT MAX(rowid) FROM meta_usos GROUP BY perfil)
    ORDER BY criado DESC LIMIT 60
  `).all();
}

export function contextoMeta(conversa) {
  if (!conversa) return {};
  const row = db.prepare('SELECT dados, atualizado FROM meta_contextos WHERE conversa=?').get(conversa);
  if (!row || Date.now() - row.atualizado > 24 * 3600000) return {};
  return JSON.parse(row.dados);
}

export function salvarContexto(conversa, patch) {
  if (!conversa) return;
  const dados = { ...contextoMeta(conversa), ...patch };
  db.prepare(`
    INSERT INTO meta_contextos VALUES (?, ?, ?)
    ON CONFLICT(conversa) DO UPDATE SET dados=excluded.dados, atualizado=excluded.atualizado
  `).run(conversa, JSON.stringify(dados), Date.now());
}
