// ============================================================
// Gestor — MONITOR DE EVENTOS OPERACIONAIS
// Assina os eventos do barramento (gestor/permissions.js: bus) e os
// transforma em notificações (gestor/notify.js → push no celular + registro).
// - Toda notificação usa uma CHAVE de deduplicação: o mesmo evento não
//   notifica duas vezes em 10 min (a supressão de 10 min já é do notify.js;
//   aqui garantimos que a chave identifique o evento, não o texto).
// - Estados de SERVIÇO (Gestor, OmniRoute, Tailscale) só notificam na
//   MUDANÇA: ok→falha gera 1 aviso, falha→ok gera 1 aviso de recuperação.
// - Mantém um registro dos últimos eventos consultáveis em GET /eventos-operacionais
//   e um retrato "agora" do estado de agentes e serviços (estadoOperacional()).
// Este módulo NÃO substitui o monitor de capacidades (gestor/capacidades.js,
// ciclo de 3 min) — apenas escuta os eventos que o sistema já emite.
// ============================================================
import { db, now, audit } from "./db.js";
import { bus } from "./permissions.js";
import { notify } from "./notify.js";

db.exec(`CREATE TABLE IF NOT EXISTS eventos_operacionais (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL,
  texto TEXT DEFAULT '',
  chave TEXT DEFAULT '',
  criado INTEGER NOT NULL
);`);

const JANELA_DEDUP = 10 * 60e3; // mesmo evento não notifica 2× em 10 min
const LIMITE_REGISTRO = 500;

function registrar(tipo, titulo, texto = "", chave = "") {
  db.prepare("INSERT INTO eventos_operacionais(tipo,titulo,texto,chave,criado) VALUES(?,?,?,?,?)")
    .run(tipo, titulo, String(texto).slice(0, 400), String(chave).slice(0, 200), now());
  // casa de manutenção: mantém o registro enxuto
  db.prepare("DELETE FROM eventos_operacionais WHERE id NOT IN (SELECT id FROM eventos_operacionais ORDER BY id DESC LIMIT ?)").run(LIMITE_REGISTRO);
}

// Notifica com deduplicação pela chave (notify.js também suprime repetidas em 10 min).
async function avisar(tipo, titulo, texto, chave, opts = {}) {
  const rec = db.prepare("SELECT id, criado FROM eventos_operacionais WHERE tipo=? AND chave=? AND criado>? ORDER BY id DESC")
    .get(tipo, chave, now() - JANELA_DEDUP);
  registrar(tipo, titulo, texto, chave);
  if (rec) return { suprimida: true };
  audit("monitor-eventos", "notificacao", `${tipo}: ${titulo} ${String(texto).slice(0, 120)}`);
  return notify(titulo, String(texto).slice(0, 180), { tipo: opts.tipo || "info", chave: "ev:" + tipo + ":" + chave, push: opts.push !== false, url: "/#painel" });
}

export function listarEventosOperacionais(limite = 100) {
  return db.prepare("SELECT * FROM eventos_operacionais ORDER BY id DESC LIMIT ?").all(Math.min(300, limite || 100));
}

// ---------- Estado de serviços (só notifica na MUDANÇA) ----------
const SERVICOS = [
  {
    nome: "Gestor", teste: async () => ({ ok: true, detalhe: "este processo está rodando (o evento é avaliado dentro dele)" }),
  },
  {
    nome: "OmniRoute", teste: async () => {
      const porta = process.env.OMNIROUTE_PORTA || "20128";
      try {
        const r = await fetch(`http://127.0.0.1:${porta}/v1/models`, { headers: { authorization: "Bearer local-omniroute" }, signal: AbortSignal.timeout(4000) });
        return { ok: r.status > 0 && r.status < 500, detalhe: `porta ${porta} respondeu HTTP ${r.status}` };
      } catch (e) { return { ok: false, detalhe: `porta ${porta} não respondeu: ${String(e.message).slice(0, 100)}` }; }
    },
  },
  {
    nome: "Tailscale", teste: async () => {
      try {
        const { execFile } = await import("child_process");
        const r = await new Promise(res => execFile("C:\\Program Files\\Tailscale\\tailscale.exe", ["status", "--json"], { timeout: 8000, windowsHide: true }, (e, out) => {
          if (e) return res({ ok: false, detalhe: "tailscale não respondeu: " + String(e.message).slice(0, 80) });
          try { const st = JSON.parse(out); return res({ ok: st.BackendState === "Running", detalhe: "estado " + (st.BackendState || "?") }); }
          catch { return res({ ok: false, detalhe: "saída ilegível do tailscale" }); }
        }));
        return r;
      } catch (e) { return { ok: false, detalhe: String(e.message).slice(0, 100) }; }
    },
  },
];

// exportado para o teste (scripts/teste-notificacoes.mjs) simular um serviço que estava saudável
export const estadoServicos = new Map(); // nome → { ok, detalhe, desde }

// Um ciclo de checagem (chamado pelo iniciarMonitorEventos, a cada 2 min).
// Só notifica na MUDANÇA de estado; a 1ª checagem apenas registra o estado inicial.
export async function checarServicos() {
  const rel = {};
  for (const s of SERVICOS) {
    let r;
    try { r = await s.teste(); } catch (e) { r = { ok: false, detalhe: "erro: " + e.message }; }
    const antes = estadoServicos.get(s.nome);
    rel[s.nome] = { ok: !!r.ok, detalhe: String(r.detalhe || "").slice(0, 200) };
    if (!antes) { estadoServicos.set(s.nome, { ...rel[s.nome], desde: now() }); continue; } // estado inicial: sem notificação
    if (antes.ok === rel[s.nome].ok) { if (rel[s.nome].ok === false) antes.detalhe = rel[s.nome].detalhe; continue; }
    estadoServicos.set(s.nome, { ...rel[s.nome], desde: now() });
    if (antes.ok && !rel[s.nome].ok) {
      await avisar("servico", `Serviço fora do ar: ${s.nome}`, `${s.nome} parou de responder (${rel[s.nome].detalhe})`, "servico:" + s.nome, { tipo: "erro" });
    } else if (!antes.ok && rel[s.nome].ok) {
      await avisar("servico", `Serviço recuperado: ${s.nome}`, `${s.nome} voltou a responder (${rel[s.nome].detalhe})`, "servico:" + s.nome + ":ok", { tipo: "sucesso" });
    }
  }
  return rel;
}

// ---------- Estado de agentes ----------
export function estadoAgentes() {
  // executor ativo agora (por executor) e último resultado de cada um
  const ativos = db.prepare(`SELECT executor, COUNT(*) n FROM tasks WHERE estado IN ('enviada','recebida','executando','verificando') GROUP BY executor`).all();
  const mapaAtivos = Object.fromEntries(ativos.map(a => [a.executor, a.n]));
  const out = [];
  for (const nome of ["claude", "claude_gratis", "codex"]) {
    const fim = db.prepare(`SELECT finalizado FROM tasks WHERE executor=? AND estado IN ('concluida','falhou','nao_confirmada') ORDER BY finalizado DESC LIMIT 1`).get(nome);
    const lim = db.prepare(`SELECT criado FROM eventos_operacionais WHERE tipo='limite' ORDER BY id DESC LIMIT 1`).get();
    out.push({
      agente: nome,
      tarefasAtivas: mapaAtivos[nome] || 0,
      ultimoFim: fim?.finalizado || 0,
      limiteRecente: lim && lim.criado > now() - 60 * 60e3 ? lim.criado : 0,
    });
  }
  return out;
}

export function estadoOperacional() {
  const serv = {};
  for (const s of SERVICOS) {
    const e = estadoServicos.get(s.nome);
    serv[s.nome] = e ? { ok: e.ok, detalhe: e.detalhe, desde: e.desde } : { ok: null, detalhe: "ainda não verificado", desde: 0 };
  }
  return { agentes: estadoAgentes(), servicos: serv, hora: new Date().toISOString() };
}

// ---------- Assinatura dos eventos de tarefas ----------
export function iniciarMonitorEventos() {
  if (iniciarMonitorEventos._ligado) return;
  iniciarMonitorEventos._ligado = true;

  // tarefa criada/entrou na fila de execução → "iniciada"
  bus.on("task", d => {
    if (d?.tipo === "criada") avisar("tarefa", "Tarefa iniciada", `${d.texto || d.id}`, "task:ini:" + d.id, { tipo: "info" });
  });

  // tarefa chegou a um estado final (concluída / falhou / bloqueada / cancelada ...)
  bus.on("task_done", d => {
    if (!d?.id) return;
    const t = d; // task_done carrega a linha completa da tarefa
    const concluida = t.estado === "concluida";
    const titulo = concluida ? "Tarefa concluída" : t.estado === "bloqueada" ? "Tarefa bloqueada (exige você)" : `Tarefa ${t.estado}`;
    const texto = `${t.titulo || t.id}: ${String(t.veredito || t.progresso || t.estado).slice(0, 120)}`;
    avisar("tarefa", titulo, texto, "task:fim:" + t.id + ":" + (t.tentativas ?? ""), { tipo: concluida ? "sucesso" : t.estado === "bloqueada" ? "autorizacao" : "erro" });
  });

  // autorização pendente → exige o usuário
  bus.on("approval", d => {
    if (!d?.id) return;
    avisar("bloqueio", "Exige sua autorização", `${d.categoria}: ${String(d.resumo || "").slice(0, 140)}`, "aprov:" + d.id, { tipo: "autorizacao" });
  });

  // emergência ligada/desligada
  bus.on("emergencia", ativa => {
    if (ativa) avisar("sistema", "EMERGÊNCIA ativada", "Todas as tarefas foram canceladas e as ferramentas bloqueadas.", "emerg:on", { tipo: "erro" });
    else avisar("sistema", "Emergência liberada", "O Gestor voltou a operar normalmente.", "emerg:off", { tipo: "sucesso" });
  });

  // limite de modelo / recuperação: o tasks.js já chama notify() com chave "limite:...".
  // Registramos esses avisos no nosso registro (para o painel) espionando a tabela
  // notifications depois — mais simples: escutamos o bus "notification" que o notify emite.
  bus.on("notification", d => {
    if (!d?.titulo) return;
    const limite = /limite do (Claude Pro|modelo|Codex)/i.test(d.titulo + " " + d.texto);
    const recuperado = /resolvido|recuperad|voltou a responder/i.test(d.titulo + " " + d.texto);
    if (limite) registrar("limite", d.titulo, d.texto, String(d.chave || "").replace(/^limite:/, ""));
    else if (recuperado) registrar("recuperacao", d.titulo, d.texto, String(d.chave || "").replace(/^monitor:/, ""));
  });

  // primeira checagem de serviços já registra o estado inicial; depois, a cada 2 min
  checarServicos().catch(() => {});
  const timer = setInterval(() => checarServicos().catch(() => {}), 2 * 60e3);
  timer.unref();
}
