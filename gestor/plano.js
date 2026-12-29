// ============================================================
// Gestor — PLANO DE DESENVOLVIMENTO no banco do próprio Gestor
// As etapas (P1..P7) vivem na tabela "plano". Um supervisor interno
// (tickPlano) inicia sozinho a próxima etapa executável, acompanha
// executores (autodev/createTask), registra conclusão/falha e segue
// para a seguinte — sem depender de nenhuma sessão externa do Claude.
// Tipos de etapa:
//  - autodev  → alteração do próprio app via iniciarAlteracao (uma por vez)
//  - tarefa   → createTask com executor/objetivo/criterio/verificacao (até 2 em paralelo)
//  - usuario  → depende de ação pessoal da CEO: nunca é executada, só conferida
// ============================================================
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { db, now, audit, getSetting } from "./db.js";
import { emergencyActive } from "./permissions.js";
import { runPS } from "./pc.js";
import { iniciarAlteracao, getAutodev } from "./autodev.js";
import { createTask, getTask } from "./tasks.js";
import { notify } from "./notify.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUB = path.join(RAIZ, "data", "publicacao.json");

export function lerPublicacao() {
  try { return JSON.parse(fs.readFileSync(PUB, "utf8")); } catch { return null; }
}

const TIPOS = ["autodev", "tarefa", "usuario"];
const ESTADOS = ["pendente", "executando", "concluida", "aguardando_usuario", "bloqueada", "cancelada"];
const CAMPOS_DEF = ["titulo", "fase", "prioridade", "depende", "tipo", "executor", "objetivo", "criterio", "verificacao", "max_tentativas", "projeto", "diretorio", "agente", "ao_concluir"];

db.exec(`CREATE TABLE IF NOT EXISTS plano (
  codigo TEXT PRIMARY KEY,
  titulo TEXT,
  fase TEXT DEFAULT '',
  prioridade INTEGER DEFAULT 50,
  depende TEXT DEFAULT '[]',
  tipo TEXT NOT NULL,
  executor TEXT DEFAULT 'claude_gratis',
  objetivo TEXT DEFAULT '',
  criterio TEXT DEFAULT '',
  verificacao TEXT DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'pendente',
  ref TEXT DEFAULT '',
  tentativas INTEGER DEFAULT 0,
  max_tentativas INTEGER DEFAULT 3,
  motivo TEXT DEFAULT '',
  evidencia TEXT DEFAULT '',
  criado INTEGER,
  atualizado INTEGER,
  concluido INTEGER DEFAULT 0
);`);

// Etapas de projetos (não só do próprio app): pasta de trabalho, projeto e agente especialista.
// Etapas antigas ficam com '' e continuam funcionando como antes.
for (const col of ["projeto", "diretorio", "agente", "ao_concluir"]) {
  try { db.exec(`ALTER TABLE plano ADD COLUMN ${col} TEXT DEFAULT ''`); } catch {}
}

const linha = codigo =>db.prepare("SELECT * FROM plano WHERE codigo=?").get(codigo);
const upd = (codigo, campos) => {
  const keys = Object.keys(campos);
  db.prepare(`UPDATE plano SET ${keys.map(k => k + "=?").join(",")}, atualizado=? WHERE codigo=?`).run(...keys.map(k => campos[k]), now(), codigo);
};

function mudarEstado(codigo, novo, campos = {}, motivo = "") {
  const e = linha(codigo);
  if (!e) throw new Error("etapa não encontrada: " + codigo);
  if (e.estado !== novo) {
    upd(codigo, { ...campos, estado: novo, motivo: String(motivo || e.motivo || "").slice(0, 1000) });
    if (novo === "concluida") upd(codigo, { concluido: now() });
    if (["pendente", "executando", "aguardando_usuario", "bloqueada", "cancelada"].includes(novo) && novo !== "concluida") upd(codigo, { concluido: 0 });
    audit("plano", "etapa_" + novo, `${codigo} (${e.tipo}): ${e.estado} → ${novo}${motivo ? " — " + String(motivo).slice(0, 200) : ""}`);
  } else if (Object.keys(campos).length) {
    upd(codigo, campos);
  }
  return linha(codigo);
}

export function listarPlano() {
  return db.prepare("SELECT * FROM plano ORDER BY prioridade, criado").all();
}
export function obterEtapa(codigo) { return linha(codigo); }

// Insere ou, se já existir, atualiza só os campos de definição. Se a etapa está
// executando/concluída, não mexe em estado/ref/tentativas (nunca reinicia o que está andando).
export function adicionarEtapa(e = {}) {
  const codigo = String(e.codigo || "").trim();
  if (!codigo) throw new Error("etapa sem código");
  const tipo = String(e.tipo || "tarefa");
  if (!TIPOS.includes(tipo)) throw new Error(`tipo inválido "${tipo}" (use ${TIPOS.join(", ")})`);
  let depende = e.depende ?? [];
  if (typeof depende === "string") { try { depende = JSON.parse(depende || "[]"); } catch { depende = String(depende).split(",").map(s => s.trim()).filter(Boolean); } }
  if (!Array.isArray(depende)) depende = [];
  const def = {
    titulo: String(e.titulo || "").slice(0, 200),
    fase: String(e.fase || "").slice(0, 60),
    prioridade: Number.isFinite(+e.prioridade) ? Math.round(+e.prioridade) : 50,
    depende: JSON.stringify(depende),
    tipo,
    executor: String(e.executor || "claude_gratis").slice(0, 30),
    objetivo: String(e.objetivo || "").slice(0, 8000),
    criterio: String(e.criterio || "").slice(0, 4000),
    verificacao: String(e.verificacao || "").slice(0, 2000),
    max_tentativas: Math.max(1, Math.round(+e.max_tentativas || 3)),
    projeto: String(e.projeto || "").slice(0, 120),
    diretorio: String(e.diretorio || "").slice(0, 400),
    agente: String(e.agente || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 60),
    ao_concluir: typeof e.ao_concluir === "string" ? e.ao_concluir.slice(0, 1000) : e.ao_concluir ? JSON.stringify(e.ao_concluir).slice(0, 1000) : "",
  };
  if (def.diretorio && !fs.existsSync(def.diretorio)) throw new Error("diretório da etapa não existe: " + def.diretorio);
  const existente = linha(codigo);
  if (!existente) {
    db.prepare(`INSERT INTO plano(codigo,${CAMPOS_DEF.join(",")},estado,criado,atualizado) VALUES(?,${CAMPOS_DEF.map(() => "?").join(",")},'pendente',?,?)`)
      .run(codigo, ...CAMPOS_DEF.map(k => def[k]), now(), now());
    audit("plano", "etapa_adicionada", `${codigo} (${tipo}, prioridade ${def.prioridade})`);
  } else {
    const protegida = ["executando", "concluida"].includes(existente.estado);
    upd(codigo, { ...def }); // definição sempre atualizável
    audit("plano", "etapa_atualizada", `${codigo} (${protegida ? "só definição; estado " + existente.estado + " preservado" : "definição e estado"})`);
  }
  return linha(codigo);
}

// Qualidade mínima de uma etapa criada pelo Gestor (ferramenta/importação), antes de gravar.
// Etapa 'tarefa' precisa de instrução, critério e verificação objetiva; 'usuario' é só decisão,
// aprovação ou ação pessoal da CEO — trabalho executável marcado como 'usuario' trava o projeto.
const VERBO_TRABALHO = /^\s*(criar|crie|escrever|escreva|desenvolver|desenvolva|implementar|implemente|construir|construa|pesquisar|pesquise|gerar|gere|programar|codificar|testar|teste|analisar|analise|baixar|baixe|coletar|colete|definir os perfis|redigir)\b/i;
export function validarEtapa(e = {}) {
  const p = [];
  const tipo = e.tipo || "tarefa";
  if (!String(e.codigo || "").trim()) p.push("sem código");
  if (tipo === "tarefa") {
    if (String(e.objetivo || "").trim().length < 40) p.push("objetivo ausente ou curto demais (escreva a instrução completa e autossuficiente)");
    if (!String(e.criterio || "").trim()) p.push("sem critério de aceitação");
    if (!String(e.verificacao || "").trim()) p.push("sem comando de verificação objetiva");
  }
  if (tipo === "usuario" && VERBO_TRABALHO.test(String(e.objetivo || e.titulo || "")) && !/aprova|autoriz|decis|decid|login|senha|escolh/i.test(String(e.objetivo || "") + " " + String(e.titulo || "")))
    p.push("parece trabalho executável marcado como 'usuario' (só decisões, aprovações e ações pessoais da CEO são 'usuario'); use tipo tarefa");
  return p;
}

// Etapas que o supervisor pode iniciar agora (pendentes, dependências concluídas, não 'usuario').
export function executaveisAgora(projeto = "") {
  const concl = new Set(db.prepare("SELECT codigo FROM plano WHERE estado='concluida'").all().map(r => r.codigo));
  return db.prepare("SELECT * FROM plano WHERE estado IN ('pendente','executando')").all()
    .filter(e => (!projeto || String(e.projeto).toLowerCase() === String(projeto).toLowerCase()) && e.tipo !== "usuario")
    .filter(e => !suspensa(e))
    .filter(e => e.estado === 'executando' || executorDisponivel(e))
    .filter(e => e.estado === "executando" || dependenciasConcluidas(e, concl));
}

// Importa um plano inteiro de um arquivo JSON produzido por um executor (planejamento delegado).
// Tudo ou nada: valida todas as etapas e dependências antes de gravar qualquer uma.
// Problemas de um plano inteiro (função pura: usada pela importação e por scripts/validar-plano.mjs).
// diretorio: se informado, confere que cada agente citado tem perfil em <diretorio>/agentes/<id>.md.
export function problemasPlano(lista, { existentes = [], diretorio = "" } = {}) {
  if (!Array.isArray(lista) || !lista.length) return ["o arquivo precisa conter uma lista JSON de etapas (ou {etapas:[...]})"];
  const codigos = lista.map(e => String(e.codigo || "").trim());
  const conhecidos = new Set([...codigos, ...existentes]);
  const problemas = [];
  const vistos = new Set();
  for (const c of codigos) { if (vistos.has(c)) problemas.push(`código repetido: ${c}`); vistos.add(c); }
  for (const e of lista) {
    const deps = Array.isArray(e.depende) ? e.depende : String(e.depende || "").split(",").map(s => s.trim()).filter(Boolean);
    for (const d of deps) if (!conhecidos.has(d)) problemas.push(`${e.codigo}: depende de "${d}", que não existe`);
    if (e.tipo && !["tarefa", "usuario"].includes(e.tipo)) problemas.push(`${e.codigo}: tipo "${e.tipo}" inválido`);
    for (const x of validarEtapa(e)) problemas.push(`${e.codigo || "?"}: ${x}`);
    if (diretorio && e.agente && !fs.existsSync(path.join(diretorio, "agentes", String(e.agente).replace(/[^a-zA-Z0-9_-]/g, "") + ".md")))
      problemas.push(`${e.codigo}: agente "${e.agente}" sem perfil em agentes/${e.agente}.md`);
  }
  // ciclo de dependências impede o plano de andar
  const grafo = new Map(lista.map(e => [String(e.codigo), Array.isArray(e.depende) ? e.depende : String(e.depende || "").split(",").map(s => s.trim()).filter(Boolean)]));
  const estado = new Map();
  const visita = c => { if (estado.get(c) === 1) return true; if (estado.get(c) === 2 || !grafo.has(c)) return false; estado.set(c, 1); const r = grafo.get(c).some(visita); estado.set(c, 2); return r; };
  for (const c of grafo.keys()) if (visita(c)) { problemas.push(`ciclo de dependências envolvendo ${c}`); break; }
  return problemas;
}

export function importarPlano(lista, { projeto = "", diretorio = "" } = {}) {
  const problemas = problemasPlano(lista, { existentes: listarPlano().map(e => e.codigo) });
  if (problemas.length) throw new Error("plano recusado, nada gravado:\n- " + problemas.slice(0, 40).join("\n- "));
  return lista.map(e => adicionarEtapa({ ...e, tipo: e.tipo || "tarefa", projeto: e.projeto || projeto, diretorio: e.diretorio || diretorio }));
}

export function atualizarEtapa(codigo, campos = {}) {
  const e = linha(codigo);
  if (!e) throw new Error("etapa não encontrada: " + codigo);
  const permitidos = {};
  if (campos.estado !== undefined) {
    if (!ESTADOS.includes(campos.estado)) throw new Error(`estado inválido "${campos.estado}" (use ${ESTADOS.join(", ")})`);
    permitidos.estado = campos.estado;
  }
  if (campos.prioridade !== undefined) permitidos.prioridade = Math.round(+campos.prioridade || 50);
  if (campos.depende !== undefined) {
    let d = campos.depende;
    if (typeof d === "string") { try { d = JSON.parse(d || "[]"); } catch { d = String(d).split(",").map(s => s.trim()).filter(Boolean); } }
    if (!Array.isArray(d)) throw new Error("depende deve ser uma lista de códigos");
    permitidos.depende = JSON.stringify(d);
  }
  if (campos.motivo !== undefined) permitidos.motivo = String(campos.motivo).slice(0, 1000);
  if (Object.keys(permitidos).length) upd(codigo, permitidos);
  const novo = linha(codigo);
  if (novo.estado !== e.estado) audit("plano", "etapa_" + novo.estado, `${codigo}: ${e.estado} → ${novo.estado} (atualização manual)`, "", String(novo.motivo || "").slice(0, 200));
  return novo;
}

function suspensa(etapa) { const lista=getSetting("plano_suspenso_homologacao",[]);return Array.isArray(lista)&&lista.includes(etapa.codigo); }
function executorDisponivel(etapa) {
  if(suspensa(etapa))return false;
  return etapa.executor !== "claude_gratis";
}

function dependenciasConcluidas(etapa, concluidos) {
  try {
    const deps = JSON.parse(etapa.depende || "[]");
    return Array.isArray(deps) && deps.every(codigo => concluidos.has(codigo));
  } catch {
    return false;
  }
}

// Próxima etapa executável: pendente de menor prioridade numérica, depois a mais
// antiga, com TODAS as dependências concluídas. Tipo 'usuario' nunca é escolhida.
// 'excluir' = códigos a ignorar (ex.: etapa que acabou de falhar neste tick).
export function proximaEtapa({ tipo = "", excluir = [] } = {}) {
  const concluidos = new Set(db.prepare("SELECT codigo FROM plano WHERE estado='concluida'").all().map(r => r.codigo));
  const fora = new Set(excluir);
  for (const e of db.prepare("SELECT * FROM plano WHERE estado='pendente' ORDER BY prioridade, criado").all()) {
    if (e.tipo === "usuario") continue;
    if (tipo && e.tipo !== tipo) continue;
    if (fora.has(e.codigo) || !executorDisponivel(e)) continue;
    if (dependenciasConcluidas(e, concluidos)) return e;
  }
  return null;
}

export function resumoPlano() {
  const etapas = listarPlano();
  const por_estado = {};
  for (const e of etapas) por_estado[e.estado] = (por_estado[e.estado] || 0) + 1;
  const total = etapas.length;
  const concluidas = por_estado.concluida || 0;
  const canceladas = por_estado.cancelada || 0;
  const base = total - canceladas;
  return { total, por_estado, percentual_concluido: base > 0 ? concluidas / base : 0 };
}

// ---------- supervisor ----------
let emTick = false; // proteção contra ticks sobrepostos
let timerPlano = null;

// Falha de execução: conta tentativa; abaixo do máximo volta a pendente (ref-limpa),
// no máximo fica bloqueada e avisa a CEO.
function registrarFalha(e, motivo, reprovadasNesteTick = null, dep = null) {
  const tent = (e.tentativas || 0) + 1;
  if (reprovadasNesteTick) reprovadasNesteTick.add(e.codigo);
  if (tent < e.max_tentativas) {
    mudarEstado(e.codigo, "pendente", { tentativas: tent, ref: "" }, `${motivo} (tentativa ${tent}/${e.max_tentativas})`);
  } else {
    mudarEstado(e.codigo, "bloqueada", { tentativas: tent, ref: "" }, motivo);
    (dep?.notify || notify)("Etapa do plano bloqueada", `${e.codigo} (${e.titulo || e.tipo}): ${String(motivo).slice(0, 160)}`, { tipo: "erro", chave: "plano:" + e.codigo + ":bloqueada" }).catch(() => {});
  }
}

// Confirmação própria da etapa (verificação independente do que o executor fez)
async function verificacaoPropria(e, dep) {
  const r = await dep.runPS(e.verificacao, { timeoutMs: 60000 });
  return { r, passou: r.codigo === 0 };
}

const DEP_REAL = { iniciarAlteracao, getAutodev, createTask, getTask, runPS, lerPublicacao, notify, emergencyActive };

export async function tickPlano(overrides = {}) {
  if (emTick) return { ocupado: true };
  emTick = true;
  const dep = { ...DEP_REAL, ...overrides }; // dependências injetáveis, só valem neste tick
  try {
    if (dep.emergencyActive()) return { emergencia: true };
    const reprovadasNesteTick = new Set(); // falharam neste tick: não reiniciam no mesmo tick
    {
      for (const e of db.prepare("SELECT * FROM plano WHERE estado='pendente' AND tipo<>'usuario' AND executor='claude_gratis'").all()) {
      if(suspensa(e))continue;
        mudarEstado(e.codigo, "bloqueada", {}, "Executor Claude gratuito indisponível no modo local. Revisar o executor antes de retomar.");
      }
    }
    const concluidos = new Set(db.prepare("SELECT codigo FROM plano WHERE estado='concluida'").all().map(e => e.codigo));

    // (b) etapas 'usuario' (e qualquer etapa 'aguardando_usuario') com verificação: roda a verificação;
    //     código 0 => concluída com evidência. 'usuario' sem verificação fica aguardando a CEO.
    for (const e of db.prepare("SELECT * FROM plano WHERE estado IN ('pendente','aguardando_usuario') AND (tipo='usuario' OR estado='aguardando_usuario')").all()) {
      if(suspensa(e))continue;
      try {
        if (!dependenciasConcluidas(e, concluidos)) continue;
        if (!e.verificacao) {
          if (e.estado !== "aguardando_usuario") mudarEstado(e.codigo, "aguardando_usuario", {}, "depende de ação pessoal do usuário");
          continue;
        }
        const r = await dep.runPS(e.verificacao, { timeoutMs: 60000 });
        if (r.codigo === 0) {
          mudarEstado(e.codigo, "concluida", { evidencia: String(r.saida || "").slice(0, 2000) }, "verificação confirmou");
          concluidos.add(e.codigo);
          dep.notify("Etapa do plano concluída", `${e.codigo} (${e.titulo || e.tipo})`, { tipo: "sucesso", chave: "plano:" + e.codigo + ":ok" }).catch(() => {});
        } else if (e.tipo === "usuario") {
          mudarEstado(e.codigo, "aguardando_usuario", { motivo: "verificação ainda não confirma a ação do usuário" });
        }
      } catch (err) { audit("plano", "tick_erro", `${e.codigo}: ${err.message}`); }
    }

    // (c) etapas em execução: confere o executor
    for (const e of db.prepare("SELECT * FROM plano WHERE estado='executando'").all()) {
      if(suspensa(e))continue;
      try {
        if (e.tipo === "tarefa") {
          const t = e.ref ? dep.getTask(e.ref) : null;
          if (!t || ["interrompida", "bloqueada"].includes(t.estado)) {
            const motivo = t ? "Tarefa interrompida ou bloqueada. Revisar antes de retomar." : "Referência da tarefa ausente. Revisar antes de retomar.";
            mudarEstado(e.codigo, "bloqueada", {}, motivo);
            continue;
          }
          if (t.estado === "concluida") {
            if (e.verificacao) {
              const v = await verificacaoPropria(e, dep);
              if (!v.passou) { registrarFalha(e, `executor concluiu, mas a verificação da etapa falhou: ${String(v.r.erro || v.r.saida).slice(0, 200)}`, reprovadasNesteTick, dep); continue; }
            }
            mudarEstado(e.codigo, "concluida", { evidencia: String(t.resultado || t.veredito || "").slice(0, 2000) }, "tarefa concluída e validada");
            executarAoConcluir(e, dep);
            dep.notify("Etapa do plano concluída", `${e.codigo} (${e.titulo || e.tipo})`, { tipo: "sucesso", chave: "plano:" + e.codigo + ":ok" }).catch(() => {});
          } else if (["falhou", "cancelada", "nao_confirmada"].includes(t.estado)) {
            registrarFalha(e, `tarefa ${t.estado}: ${String(t.veredito || t.resultado || t.progresso || "").slice(0, 200)}`, reprovadasNesteTick, dep);
          }
        } else if (e.tipo === "autodev") {
          const a = e.ref ? dep.getAutodev(e.ref) : null;
          if (!a) {
            mudarEstado(e.codigo, "bloqueada", {}, "Referência da alteração ausente. Revisar antes de retomar.");
            continue;
          }
          const pub = dep.lerPublicacao();
          const revertida = a.estado === "revertida" || (pub && pub.id === e.ref && pub.revertida);
          const t = a.tarefa ? dep.getTask(a.tarefa) : null;
          if (a.estado === "bloqueada" || (a.estado === "desenvolvendo" && (!t || ["interrompida", "bloqueada"].includes(t.estado)))) {
            mudarEstado(e.codigo, "bloqueada", {}, "Alteração interrompida ou sem executor ativo. Revisar antes de retomar.");
            continue;
          }
          if (revertida) {
            mudarEstado(e.codigo, "bloqueada", { ref: "" }, "publicação do app foi revertida pelo vigia/pedido");
            dep.notify("Etapa do plano bloqueada", `${e.codigo}: a publicação do app foi revertida`, { tipo: "erro", chave: "plano:" + e.codigo + ":revertida" }).catch(() => {});
          } else if (a.estado === "publicada" && pub && pub.id === e.ref && pub.validada === true) {
            if (e.verificacao) {
              const v = await verificacaoPropria(e, dep);
              if (!v.passou) { registrarFalha(e, `app publicado, mas a verificação da etapa falhou: ${String(v.r.erro || v.r.saida).slice(0, 200)}`, reprovadasNesteTick, dep); continue; }
            }
            mudarEstado(e.codigo, "concluida", { evidencia: `publicação ${e.ref} validada no ar` }, "alteração do app publicada e validada");
            dep.notify("Etapa do plano concluída", `${e.codigo} (${e.titulo || e.tipo})`, { tipo: "sucesso", chave: "plano:" + e.codigo + ":ok" }).catch(() => {});
          } else if (a.estado === "falhou" || ["falhou", "cancelada", "nao_confirmada"].includes(t?.estado || "")) {
            registrarFalha(e, `alteração do app ${a.estado || t?.estado}: ${String(a.detalhe || t?.veredito || "").slice(0, 200)}`, reprovadasNesteTick, dep);
          }
        }
      } catch (err) { audit("plano", "tick_erro", `${e.codigo}: ${err.message}`); }
    }

    // (d) nunca deixar a fila parada: inicia a próxima etapa executável.
    // Etapas que acabaram de falhar neste tick esperam o próximo (sem tentativa instantânea).
    const executando = () => db.prepare("SELECT * FROM plano WHERE estado='executando'").all().filter(e=>!suspensa(e));
    const proxima = tipo => proximaEtapa({ tipo, excluir: [...reprovadasNesteTick] });
    if (!executando().some(x => x.tipo === "autodev")) {
      const p = proxima("autodev");
      if (p) await iniciarEtapa(p, dep, reprovadasNesteTick);
    }
    for (let i = executando().filter(x => x.tipo === "tarefa").length; i < 2; i++) {
      const p = proxima("tarefa");
      if (!p) break;
      await iniciarEtapa(p, dep, reprovadasNesteTick);
    }
    return resumoPlano();
  } finally {
    emTick = false;
  }
}

// Ação declarada na etapa para quando ela for aprovada. Hoje: {"importar": "<json>", projeto, diretorio}
// = planejamento delegado — o plano produzido pelo executor entra sozinho no supervisor.
function executarAoConcluir(e, dep) {
  if (!e.ao_concluir) return;
  let a; try { a = JSON.parse(e.ao_concluir); } catch { return; }
  if (!a.importar) return;
  try {
    let lista = JSON.parse(fs.readFileSync(a.importar, "utf8"));
    if (lista && !Array.isArray(lista)) lista = lista.etapas;
    const g = importarPlano(lista, { projeto: a.projeto || e.projeto, diretorio: a.diretorio || e.diretorio });
    audit("plano", "plano_importado", `${e.codigo}: ${g.length} etapas de ${a.importar}`);
    dep.notify("Plano do projeto importado", `${a.projeto || e.projeto}: ${g.length} etapas`, { tipo: "sucesso", chave: "plano:" + e.codigo + ":imp" }).catch(() => {});
  } catch (err) {
    mudarEstado(e.codigo, "bloqueada", {}, "planejamento aprovado, mas a importação falhou: " + String(err.message).slice(0, 600));
    dep.notify("Importação do plano falhou", `${e.codigo}: ${String(err.message).slice(0, 140)}`, { tipo: "erro", chave: "plano:" + e.codigo + ":impfalha" }).catch(() => {});
  }
}

async function iniciarEtapa(e, dep, reprovadasDoTick = null) {
  try {
    if (e.tipo === "autodev") {
      const r = await dep.iniciarAlteracao({ objetivo: e.objetivo || e.titulo || e.codigo, titulo: e.titulo, origem: "plano", executor: e.executor || "claude_gratis" });
      mudarEstado(e.codigo, "executando", { ref: r.id, motivo: "" }, `autodev ${r.id} iniciado`);
      audit("plano", "etapa_iniciada", `${e.codigo} → autodev ${r.id}`);
    } else {
      const t = dep.createTask({ executor: e.executor || "claude_gratis", titulo: e.titulo || e.codigo, objetivo: e.objetivo || e.titulo || e.codigo, criterio: e.criterio || "", verificacao: e.verificacao || "", origem: "plano", diretorio: e.diretorio || "", projeto: e.projeto || "", agente: e.agente || "" });
      mudarEstado(e.codigo, "executando", { ref: t.id, motivo: "" }, `tarefa ${t.id} iniciada`);
      audit("plano", "etapa_iniciada", `${e.codigo} → tarefa ${t.id}`);
    }
    dep.notify("Etapa iniciada", `${e.codigo} (${e.titulo || e.tipo})`, { tipo: "info", chave: "plano:" + e.codigo + ":ini" }).catch(() => {});
  } catch (err) {
    if (/já há uma alteração/i.test(err.message)) {
      audit("plano", "espera_autodev", `${e.codigo}: ${err.message}`, "aguarda próximo tick"); // sem contar tentativa
      return;
    }
    registrarFalha(e, `erro ao iniciar: ${String(err.message).slice(0, 200)}`, reprovadasDoTick, dep);
  }
}

export function iniciarSupervisorPlano() {
  if (process.env.GESTOR_SEM_MONITOR || process.env.GESTOR_SEM_PLANO) return null; // nunca em instância de teste/integridade
  if (timerPlano) return timerPlano;
  timerPlano = setInterval(() => tickPlano().catch(err => audit("plano", "tick_erro", String(err.message).slice(0, 300))), Number(process.env.GESTOR_PLANO_MS || 60000));
  timerPlano.unref();
  setTimeout(() => tickPlano().catch(err => audit("plano", "tick_erro", String(err.message).slice(0, 300))), 20000).unref();
  audit("plano", "supervisor_iniciado", `intervalo ${Number(process.env.GESTOR_PLANO_MS || 60000)} ms`);
  return timerPlano;
}
