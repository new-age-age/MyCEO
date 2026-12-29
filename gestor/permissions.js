// ============================================================
// Gestor — permissões por categoria, aprovações e botão de emergência
// Política: auto (executa sozinho) | perguntar (pede autorização) | negar
// Categorias "sempre_perguntar" não podem virar auto: pagamentos, contratações,
// publicação, segurança crítica, exclusão permanente, compartilhamento externo.
// ============================================================
import { EventEmitter } from "events";
import { db, now, uid, audit, getSetting, setSetting } from "./db.js";

export const bus = new EventEmitter();
bus.setMaxListeners(50);

export const CATEGORIAS = {
  memoria:        { nome: "Ler e gravar memória", padrao: "auto" },
  leitura:        { nome: "Ler arquivos e pastas", padrao: "auto" },
  escrita:        { nome: "Criar e editar arquivos", padrao: "auto" },
  comandos:       { nome: "Executar comandos (PowerShell) que alteram o sistema", padrao: "auto" },
  comandos_risco: { nome: "Comandos de alto risco (destrutivos/segurança)", padrao: "perguntar", sempre: true },
  aplicativos:    { nome: "Abrir/fechar aplicativos e páginas", padrao: "auto" },
  processos:      { nome: "Encerrar processos", padrao: "perguntar" },
  interface:      { nome: "Controlar mouse, teclado e ver a tela", padrao: "auto" },
  executores:     { nome: "Enviar tarefas ao Claude Code / Codex", padrao: "auto" },
  executores_alteracao: { nome: "Claude Code / Codex: alterar arquivos e rodar comandos", padrao: "perguntar" },
  automacoes:     { nome: "Criar e alterar automações", padrao: "auto" },
  instalacao:     { nome: "Instalar ferramentas", padrao: "perguntar" },
  exclusao:       { nome: "Excluir arquivos (vai para a Lixeira)", padrao: "perguntar", sempre: true },
  externo:        { nome: "Enviar/compartilhar informações para fora do PC", padrao: "perguntar", sempre: true },
  financeiro:     { nome: "Pagamentos, contratações e despesas", padrao: "perguntar", sempre: true },
  publicacao:     { nome: "Publicar produtos ou conteúdo", padrao: "perguntar", sempre: true },
  seguranca:      { nome: "Alterações críticas de segurança", padrao: "perguntar", sempre: true },
};

export function getPolicies() {
  const rows = Object.fromEntries(db.prepare("SELECT categoria, politica FROM permissions").all().map(r => [r.categoria, r.politica]));
  return Object.entries(CATEGORIAS).map(([id, c]) => ({ id, nome: c.nome, politica: rows[id] || c.padrao, fixa: !!c.sempre }));
}
export function setPolicy(categoria, politica, quem = "usuario") {
  const c = CATEGORIAS[categoria];
  if (!c) throw new Error("categoria desconhecida");
  if (!["auto", "perguntar", "negar"].includes(politica)) throw new Error("política inválida");
  if (c.sempre && politica === "auto") throw new Error("Essa categoria sempre exige autorização");
  db.prepare("INSERT INTO permissions(categoria,politica,atualizado) VALUES(?,?,?) ON CONFLICT(categoria) DO UPDATE SET politica=excluded.politica, atualizado=max(atualizado+1,excluded.atualizado)")
    .run(categoria, politica, now());
  audit(quem, "permissao_alterada", categoria, politica);
}

// ---------- Emergência ----------
export function emergencyActive() { return !!getSetting("emergencia", false); }
export function setEmergency(on, quem = "usuario") {
  setSetting("emergencia", !!on);
  audit(quem, on ? "EMERGENCIA_ATIVADA" : "emergencia_desativada");
  bus.emit("emergencia", !!on);
}

// Decide o que fazer com uma ação. ctx.tainted = turno leu conteúdo suspeito.
export function decide(categoria, ctx = {}) {
  if (emergencyActive()) return "negar";
  const pol = getPolicies().find(p => p.id === categoria)?.politica || "perguntar";
  if (pol === "negar") return "negar";
  if (ctx.origem === "automacao" && !ctx.autorizada && !(ctx.permitidas || []).includes(categoria)
      && !["memoria", "leitura"].includes(categoria)) return "negar";
  if (pol === "auto" && ctx.tainted && ["escrita", "comandos", "exclusao", "externo", "executores", "automacoes", "interface"].includes(categoria)) return "perguntar";
  return pol;
}

// A identidade vem do middleware HTTP ou da conexão de voz autenticada.
// Recusar sessões revogadas e identificadores informais de modo sem senha.
export function controleDoDispositivo(device) {
  const id = device?.id;
  return () => !!(id && id !== 'local' && db.prepare(
    'SELECT 1 FROM devices WHERE id=? AND revogado=0'
  ).get(id));
}

const prazo = 24 * 3600e3;
function expirar() {
  db.prepare("UPDATE approvals SET estado='expirada' WHERE estado='pendente' AND criado<=?").run(now()-prazo);
}
// A identidade do pedido e o conteúdo exibido são imutáveis. Para alterar
// parâmetros, valor, destino ou escopo, criar outro pedido com outro ID.
db.exec(`CREATE TRIGGER IF NOT EXISTS jays_pedido_imutavel
  BEFORE UPDATE OF id, categoria, resumo, ferramenta, args, contexto, criado ON approvals
  BEGIN SELECT RAISE(ABORT,'Pedido alterado. Solicite nova autorização.'); END;`);

export function versaoPolitica(categoria,ferramenta){
  const cats=[categoria];
  if(ferramenta==='automacao_criar'||ferramenta==='automacao_alterar')cats.push('automacoes','comandos','executores');
  return cats.map(c=>c+'@'+(db.prepare('SELECT atualizado FROM permissions WHERE categoria=?').get(c)?.atualizado||0)).join('|');
}
export function createApproval({ categoria, resumo, ferramenta, args, contexto = {} }) {
  expirar();
  const payload=JSON.stringify(args), escopo=JSON.stringify({...contexto,politica:versaoPolitica(categoria,ferramenta)});
  const dup = db.prepare("SELECT id FROM approvals WHERE estado='pendente' AND categoria=? AND ferramenta=? AND args=? AND contexto=?")
    .get(categoria,ferramenta,payload,escopo);
  if (dup) return dup.id;
  const id = uid("ap_");
  db.prepare("INSERT INTO approvals(id,categoria,resumo,ferramenta,args,contexto,criado) VALUES(?,?,?,?,?,?,?)")
    .run(id,categoria,resumo,ferramenta,payload,escopo,now());
  audit(contexto.origem || "gestor", "autorizacao_pedida", id+' '+ferramenta, "pendente");
  bus.emit("approval", {id,categoria,resumo,ferramenta});
  return id;
}
export function listApprovals(estado = "pendente") {
  expirar();
  return db.prepare(`SELECT * FROM approvals ${estado ? "WHERE estado=?" : ""} ORDER BY criado DESC LIMIT 50`).all(...(estado ? [estado] : []));
}
export function getApproval(id) { expirar(); return db.prepare("SELECT * FROM approvals WHERE id=?").get(id); }
export function markApproval(id, estado, quem = "usuario", resultado = "") {
  if(!['aprovada','negada','executada','falhou','indeterminada'].includes(estado))throw Error('Estado de autorização desconhecido.');
  const decidir=estado==='aprovada'||estado==='negada';
  if(estado==='negada'){
    const ap=getApproval(id);
    if(!ap||(JSON.parse(ap.contexto||'{}').empresa||'direcao')!=='direcao')throw Error('Pedido fora do escopo da direção.');
  }
  const instante=now();
  const row=db.prepare(`UPDATE approvals SET estado=?,decidido=?,decidido_por=?,resultado=?
    WHERE id=? AND estado=? AND (0=? OR criado>?) RETURNING *`)
    .get(estado,instante,quem,String(resultado).slice(0,4000),id,decidir?'pendente':'aprovada',Number(decidir),instante-prazo);
  if(!row)throw Error('Pedido inexistente, expirado ou já decidido.');
  audit(quem,"autorizacao_"+estado,id);
  return row;
}
