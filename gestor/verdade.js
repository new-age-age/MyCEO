// ============================================================
// Gestor — VERIFICADOR DE AFIRMAÇÕES (anti-execução fictícia)
// Regra estrutural, no backend: nenhuma frase que afirme uma AÇÃO REALIZADA
// chega à CEO (tela ou voz) sem evidência real registrada neste turno
// (ferramenta executada com sucesso) ou no banco (tarefa no estado correspondente).
// Não depende do prompt: o modelo não consegue desligar isto.
// ============================================================
import { db, now } from "./db.js";

// ferramentas que contam como evidência para cada tipo de afirmação
const T_DELEGAR = ["tarefa_criar", "tarefa_instruir"];
const T_ARQUIVO = ["arquivo_escrever", "pasta_criar", "arquivo_mover", "arquivo_excluir", "powershell", "tarefa_criar"];
const T_MEMORIA = ["memoria_salvar", "memoria_corrigir", "projeto_atualizar"];
const T_EXECUTAR = ["powershell", "abrir", "processo_encerrar", "mouse_clicar", "teclado_digitar", "teclado_teclas", "automacao_criar", "automacao_alterar", "notificar", "tarefa_criar", "tarefa_cancelar", "emergencia"];
const T_VER = ["tela_ver", "arquivo_ler", "processos", "recursos_pc", "powershell", "tarefa_status", "automacao_listar", "projetos_listar", "memoria_buscar", "capacidades"];
const T_AUTOMACAO = ["automacao_criar", "automacao_alterar"];

const AGENTES = "(claude|codex|chatgpt|executor|agente|kaizen|tinta|radar|analista|equipe|time)";
// cada regra: padrão de afirmação de ação concluída (1ª pessoa, passado) → ferramentas que a comprovam
const REGRAS = [
  { tipo: "delegação", rx: new RegExp(`\\b(enviei|mandei|deleguei|passei|encaminhei|solicitei|pedi|repassei|acionei)\\b[^.!?]{0,80}\\b${AGENTES}`, "i"), ok: T_DELEGAR, tarefaEstados: ["fila", "enviada", "recebida", "executando", "verificando"], tarefaJanelaMin: 15 },
  { tipo: "execução delegada", rx: new RegExp(`\\b${AGENTES}( code)?\\b[^.!?]{0,30}\\b(j[aá] )?(est[aá] (trabalhando|executando|fazendo|cuidando|rodando|mexendo)|come[cç]ou|iniciou|recebeu)\\b`, "i"), ok: [], tarefaEstados: ["recebida", "executando", "verificando"] },
  { tipo: "conclusão delegada", rx: new RegExp(`\\b${AGENTES}( code)?\\b[^.!?]{0,30}\\b(j[aá] )?(terminou|concluiu|finalizou|entregou|corrigiu|implementou|fez|resolveu)\\b`, "i"), ok: [], tarefaEstados: ["concluida"], tarefaJanelaMin: 24 * 60 },
  { tipo: "arquivo", rx: /\b(criei|salvei|escrevi|gravei|editei|alterei|modifiquei|atualizei|corrigi|apaguei|exclu[ií]|removi|movi|renomeei|substitu[ií]|ajustei|implementei|programei|adicionei)\b/i, ok: [...T_ARQUIVO, ...T_MEMORIA, ...T_EXECUTAR] },
  { tipo: "memória", rx: /\b(anotei|memorizei|registrei|guardei|gravei na mem[oó]ria)\b/i, ok: [...T_MEMORIA, ...T_ARQUIVO] },
  { tipo: "execução", rx: /\b(executei|rodei|iniciei|abri|fechei|encerrei|instalei|configurei|cliquei|digitei|liguei|desliguei|reiniciei|agendei|publiquei|notifiquei|avisei|enviei|mandei|baixei|testei|verifiquei|conferi|cancelei|parei|ativei|desativei)\b/i, ok: [...T_EXECUTAR, ...T_ARQUIVO, ...T_VER, ...T_DELEGAR] },
  { tipo: "observação", rx: /\b(olhei|vi na tela|chequei|consultei|li o arquivo|li a pasta)\b/i, ok: T_VER },
  { tipo: "conclusão", rx: /\b(j[aá] )?(est[aá]|foi|ficou|deixei)\s+(tudo\s+)?(pronto|feito|conclu[ií]do|resolvido|enviado|criado|salvo|instalado|configurado|corrigido|publicado|entregue)\b/i, ok: [...T_EXECUTAR, ...T_ARQUIVO, ...T_MEMORIA, ...T_DELEGAR], tarefaConcluida: true, soTurno: true },
  // Afirmação de automação criada/agendada: requer automacao_criar ou automacao_alterar
  { tipo: "automação", rx: /\b(automa[çc][aã]o|automa[çc][aã]oes)\b.{0,40}\b(criada|criei|agendada|agendado|agendei|programada|programei|registrada|configurada)\b|\b(criada|criei|agendada|agendado|agendei|programada|programei|registrada|configurada)\b.{0,40}\bautoma[çc][aã]o\b/i, ok: T_AUTOMACAO, soTurno: true },
];
// frases que NÃO são afirmação de execução (intenção, condição, pergunta, negação, relato de terceiros)
const NAO_AFIRMA = /^\s*(vou|irei|posso|quer que|devo|pretendo|preciso|se |caso |quando |assim que|ainda n[aã]o|n[aã]o (consegui|executei|fiz|enviei|mandei|criei|tenho)|nunca)|\?\s*$|\b(voc[eê] (criou|salvou|enviou|mandou|abriu|pediu))\b/i;

function tarefasRecentes() {
  return db.prepare("SELECT id, estado, executor, titulo, atualizado FROM tasks WHERE atualizado > ? ORDER BY atualizado DESC LIMIT 30").all(now() - 72 * 3600e3);
}
const PASSADO = /\b(ontem|anteontem|mais cedo|h[aá] pouco|anteriormente|antes|semana passada|na [uú]ltima|hoje de manh[aã]|naquela|da outra vez)\b/i;

// usadas: [{ nome, ok }] — ferramentas executadas neste turno
export function checarFrase(frase, usadas) {
  const f = String(frase).trim();
  if (!f || f.length < 6 || NAO_AFIRMA.test(f)) return null;
  const doTurno = new Set(usadas.filter(u => u.ok).map(u => u.nome));
  const ok = new Set(doTurno);
  // relato explícito do passado ("ontem", "mais cedo"...): vale a auditoria real das últimas 48 h
  if (PASSADO.test(f)) for (const a of db.prepare("SELECT acao FROM audit WHERE quando > ? AND decisao != 'bloqueada' AND (resultado NOT LIKE 'ERRO%' OR resultado IS NULL)").all(now() - 48 * 3600e3)) ok.add(a.acao);
  for (const r of REGRAS) {
    if (!r.rx.test(f)) continue;
    if (r.ok.some(n => (r.soTurno ? doTurno : ok).has(n))) continue;
    // evidência no banco: tarefa citada pelo id no estado compatível, ou tarefa recente no estado exigido
    const tarefas = tarefasRecentes();
    const idCitado = (f.match(/\bt_[a-z0-9]+\b/i) || [])[0];
    if (idCitado && tarefas.some(t => t.id === idCitado && (!r.tarefaEstados || r.tarefaEstados.includes(t.estado)))) continue;
    if (r.tarefaEstados && tarefas.some(t => r.tarefaEstados.includes(t.estado) && (!r.tarefaJanelaMin || t.atualizado > now() - r.tarefaJanelaMin * 60e3))) continue;
    if (r.tarefaConcluida && db.prepare("SELECT 1 FROM tasks WHERE estado='concluida' AND finalizado > ?").get(now() - 15 * 60e3)) continue;
    return { tipo: r.tipo, frase: f };
  }
  return null;
}

// Portão de frases: segura o texto até completar a frase, confere e só então libera.
// Se a frase não tem evidência, ela NÃO é emitida; o turno é corrigido depois.
export class PortaoVerdade {
  constructor(emitir, usadas) { this.emitir = emitir; this.usadas = usadas; this.buf = ""; this.retidas = []; this.violacoes = []; this.emitido = ""; this.bloqueado = false; }
  push(delta) {
    this.buf += delta;
    let m;
    // fim de frase = pontuação seguida de espaço (não corta "3.5" nem "v2.1")
    while ((m = /[.!?…\n]+\s+/.exec(this.buf))) {
      const fim = m.index + m[0].length;
      const frase = this.buf.slice(0, fim);
      this.buf = this.buf.slice(fim);
      this._frase(frase);
    }
  }
  _frase(frase) {
    if (this.bloqueado) { this.retidas.push(frase); return; }
    const v = checarFrase(frase, this.usadas);
    if (v) { this.violacoes.push(v); this.retidas.push(frase); this.bloqueado = true; return; }
    this.emitido += frase; this.emitir(frase);
  }
  // fim da rodada do modelo: processa o resto
  flush() { if (this.buf.trim()) { const r = this.buf; this.buf = ""; this._frase(r); } else if (this.buf) { if (!this.bloqueado) { this.emitido += this.buf; this.emitir(this.buf); } this.buf = ""; } }
  // depois que ferramentas rodaram: frases retidas podem ter virado verdade
  reavaliar() {
    const retidas = this.retidas; this.retidas = []; this.bloqueado = false;
    const aindaSemProva = [];
    for (const fr of retidas) {
      if (this.bloqueado) { aindaSemProva.push(fr); continue; }
      const v = checarFrase(fr, this.usadas);
      if (v) { aindaSemProva.push(fr); this.bloqueado = true; }
      else { this.emitido += fr; this.emitir(fr); }
    }
    this.retidas = aindaSemProva;
    this.violacoes = aindaSemProva.length ? this.violacoes : [];
    return !aindaSemProva.length;
  }
  descartarRetidas() { const r = this.retidas; this.retidas = []; this.violacoes = []; this.bloqueado = false; return r; }
}

// Resumo factual quando o modelo não escreve nada: só o que as ferramentas registraram.
export function resumoFactual(usadas) {
  if (!usadas.length) return "";
  const ok = usadas.filter(u => u.ok && !u.aguardando).map(u => u.nome.replace(/_/g, " "));
  const falhas = usadas.filter(u => !u.ok && !u.aguardando).map(u => u.nome.replace(/_/g, " "));
  const aguard = usadas.filter(u => u.aguardando).map(u => u.nome.replace(/_/g, " "));
  return [ok.length ? `Executado com confirmação: ${ok.join(", ")}.` : "", falhas.length ? `Falhou: ${falhas.join(", ")}.` : "", aguard.length ? `Aguardando sua autorização: ${aguard.join(", ")}.` : ""].filter(Boolean).join(" ");
}
