// ============================================================
// Gestor — automações persistentes
// Cada automação: objetivo, agenda, condição, ação, permissões, registro de
// execuções, tratamento de erro (3 falhas seguidas → pausa e avisa) e desativação.
// O servidor do Gestor inicia com o Windows (Agendador de Tarefas), então o
// agendador interno roda 24h; execuções perdidas com o PC desligado rodam 1x ao voltar.
// ============================================================
import { db, now, uid, audit } from "./db.js";
import { bus, emergencyActive, decide } from "./permissions.js";
import { createTask } from "./tasks.js";
import { pastaDoPedido } from "./rotas.js";
import { runPS } from "./pc.js";
import {commandRisk} from "./security.js";
import { notify } from "./notify.js";

let gestorRunner = null; // (prompt, ctx) => Promise<texto>
export function setGestorRunner(fn) { gestorRunner = fn; }

function parseJSON(s, d) { try { return typeof s === "string" ? JSON.parse(s) : s ?? d; } catch { return d; } }

// O Japão usa UTC+9. O instante persistido em milissegundos não depende
// do fuso do processo, inclusive quando o Windows muda de configuração.
const JST=9*3600e3;
const horaValida=/^(?:[01]?\d|2[0-3]):[0-5]\d$/;
function instante(x){
  if(typeof x==='number')return x;
  const s=String(x||'');
  if(!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)?$/i.test(s))return 0;
  const dia=new Date(s.slice(0,10)+'T00:00:00Z');
  if(!Number.isFinite(+dia)||dia.toISOString().slice(0,10)!==s.slice(0,10))return 0;
  return Date.parse(/Z$|[+-]\d\d:\d\d$/i.test(s)?s:s+'+09:00');
}
export function nextRun(agenda,from=Date.now()){
  const a=parseJSON(agenda,{});
  if(!a || !Number.isFinite(from))return 0;
  if(a.tipo==='intervalo'){
    const m=Number(a.minutos);
    return Number.isInteger(m)&&m>=5&&m<=525600 ? from+m*60000 : 0;
  }
  if(a.tipo==='unica'){const t=instante(a.quando);return Number.isSafeInteger(t)&&t<=8640000000000000&&t>from?t:0}
  if(!['diario','semanal'].includes(a.tipo)||!horaValida.test(a.hora))return 0;
  if(a.dias!=null&&(!Array.isArray(a.dias)||a.dias.some(d=>!Number.isInteger(d)||d<0||d>6)))return 0;
  if(a.tipo==='semanal'&&!a.dias?.length)return 0;
  const [h,m]=a.hora.split(':').map(Number),d=new Date(from+JST);
  for(let i=0;i<8;i++){
    const t=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+i,h,m);
    if(t-JST>from&&(!a.dias?.length||a.dias.includes(new Date(t).getUTCDay())))return t-JST;
  }
  return 0;
}

// O modelo local não dispõe de chamadas gerais. Interpretar somente
// lembretes e consultas locais com ação e horário explícitos.
const PESQUISA=/\b(?:revis(?:e|ar|ao)|analis(?:e|ar)|pesquis(?:e|ar|a)|investig(?:ue|ar)|relatorio)\b/;
const RELATORIO='\n\nEntregue: (1) o que está parado e há quantos dias; (2) a próxima ação de cada item; (3) o que está improdutivo e como melhorar; (4) até 3 oportunidades, com fonte.';
export function agendaLocal(texto,agora=Date.now()){
  const t=String(texto).trim().replace(/\s+/g,' ');
  const n=t.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  const ajuda=['ajuda','Não criei a automação. Informe uma ação e um horário do Japão, por exemplo “Todo dia às 9h, me lembre de revisar as vendas”.'];
  const rel=n.match(/\bdaqui a (\d+) (minutos?|min|horas?|h|dias?)\b/);
  const hora=rel?null:n.match(/\bas? (\d{1,2})(?:h([0-5]\d)?|:([0-5]\d))?(?![a-z0-9:])/);
  const dias=['domingo','segunda','terca','quarta','quinta','sexta','sabado'];
  const dia=n.match(/\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)(?:-feira)?\b/);
  const diaria=/\b(?:todo dia|cada dia|diariamente|diari[ao])\b/.test(n);
  const amanha=/\bamanha\b/.test(n);
  if(/\b(?:ontem|mensal|mes|ano|exceto|menos|fim de semana|feriado|dias uteis)\b/.test(n))return ajuda;
  if((n.match(/\b(?:domingo|segunda|terca|quarta|quinta|sexta|sabado)\b/g)||[]).length>1)return ajuda;
  if(rel && /\b\d+ (?:horas?|minutos?) (?:e |mais )?\d/.test(n))return ajuda;
  if([!!rel,diaria,amanha,!!dia].filter(Boolean).length!==1)return ajuda;
  if((n.match(/\bas? \d/g)||[]).length>1||/\d(?:h\d*)? e (?:as? )?\d/.test(n))return ajuda;
  let agenda;
  if(rel&&!hora){
    const ms=Number(rel[1])*(rel[2].startsWith('d')?86400000:rel[2].startsWith('h')?3600000:60000);
    if(ms<=0||ms>365*86400000)return ajuda;
    agenda={tipo:'unica',quando:new Date(agora+ms).toISOString()};
  }else if(hora){
    let h=Number(hora[1]);const m=Number(hora[2]||hora[3]||0);
    if(h>=24 || (/\bda (?:manha|tarde|noite)\b/.test(n)&&(h>12||h<1||h===12)))return ajuda;
    if(/da (?:tarde|noite)/.test(n)&&h>=1&&h<12)h+=12;
    const hh=String(h).padStart(2,'0')+':'+String(m).padStart(2,'0');
    if(diaria)agenda={tipo:'diario',hora:hh};
    if(dia){
      agenda={tipo:'semanal',hora:hh,dias:[dias.indexOf(dia[1])]};
      if(!/\b(?:tod[ao]|cada|semanalmente)\b/.test(n))agenda={tipo:'unica',quando:new Date(nextRun(agenda,agora)).toISOString()};
    }
    if(amanha){const d=new Date(agora+JST);d.setUTCDate(d.getUTCDate()+1);d.setUTCHours(h,m,0,0);agenda={tipo:'unica',quando:new Date(+d-JST).toISOString()}}
  }
  if(!agenda||!nextRun(agenda,agora))return ajuda;
  const lembrete=/\b(?:me lembre|lembre-me|me avise|avise-me|lembrete)\b/.test(n);
  const consulta=n.match(/\b(?:liste|mostre|listar) (?:as |os )?(tarefas|projetos|automacoes)\b/);
  if(!lembrete&&!consulta&&PESQUISA.test(n)){
    const pasta=pastaDoPedido(t);
    return ['automacao_criar',{nome:t.slice(0,100),objetivo:t+RELATORIO,agenda,acao:{tipo:'tarefa',executor:'claude',leitura:true,...(pasta?{diretorio:pasta}:{})}}];
  }
  if(!lembrete&&!consulta)return ajuda;
  if(lembrete&&!/(?:me lembre|lembre-me|me avise|avise-me|lembrete)\b.{4,}/.test(n))return ajuda;
  const acao=lembrete?{tipo:'lembrete',mensagem:t}:{tipo:'gestor',prompt:'Liste '+consulta[1],relatorio:true};
  return ['automacao_criar',{nome:t.slice(0,100),objetivo:t,agenda,acao}];
}

export function describeAgenda(agenda) {
  const a = parseJSON(agenda, {});
  const nomes = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  if (a.tipo === "intervalo") return `a cada ${a.minutos} min`;
  if (a.tipo === "unica") return `uma vez em ${new Date(instante(a.quando)).toLocaleString("pt-BR",{timeZone:"Asia/Tokyo"})}`;
  if (a.tipo === "diario" || a.tipo === "semanal") return `${a.dias?.length && a.dias.length < 7 ? a.dias.map(d => nomes[d]).join(",") : "todo dia"} às ${a.hora}`;
  return "?";
}

// Caminho de unidade escrito sem barras (ex.: C:UsersJUx.py) é inválido no
// PowerShell: o Windows entende "C:" como a unidade CURRENT do processo e
// "UsersJUx.py" como nome relativo. Em 29/11 a automação "Monitoramento Stickers
// LINE" foi gravada assim e executou por 12 h em paralelo com a produção.
// Aceita-se apenas a forma com barras: C:/Users/JU/x.py (ou C:\Users\JU\x.py).
const CAMINHO_UNIDADE_SEM_BARRAS = /\b[A-Za-z]:[^\\/\s"]/;
export function rejeitarCaminhoSemBarras(comando, onde) {
  const txt = String(comando || "");
  if (!CAMINHO_UNIDADE_SEM_BARRAS.test(txt)) return;
  const achado = txt.match(/\b[A-Za-z]:[^\\/\s"']*/);
  throw new Error(`caminho sem barras em ${onde}: "${achado ? achado[0] : ""}" — use o caminho com barras (ex.: "C:/Users/JU/arquivo.py")`);
}

// A ordem das propriedades e dos dias não muda a identidade da ação.
function canon(obj) {
  if(Array.isArray(obj))return obj.map(canon);
  return obj&&typeof obj==='object' ? Object.fromEntries(Object.keys(obj).sort().map(k=>[k,canon(obj[k])])) : obj;
}
function referencia(agenda,acao,permissoes) {
  const ag={...parseJSON(agenda,{})};
  if(ag.hora)ag.hora=String(ag.hora).padStart(5,'0');
  if(ag.dias?.length)ag.dias=[...new Set(ag.dias)].sort();
  if(ag.tipo==='unica')ag.quando=instante(ag.quando);
  if(ag.tipo==='intervalo')ag.minutos=Number(ag.minutos);
  return JSON.stringify(canon([ag,parseJSON(acao,{}),[...new Set(parseJSON(permissoes,[]))].sort()]));
}
export function createAutomation({ nome, objetivo, agenda, acao, condicao = "", permissoes = [] }, quem = "gestor") {
  if(decide('automacoes')==='negar')throw Error('Automações bloqueadas ou emergência ativa.');
  if (typeof nome!=="string"||typeof objetivo!=="string"||!nome.trim()||!objetivo.trim()) throw new Error("nome e objetivo obrigatórios");
  const ag = parseJSON(agenda, null), ac = parseJSON(acao, null);
  if (!ag?.tipo) throw new Error("agenda inválida");
  if (!ac?.tipo || !["gestor", "tarefa", "powershell","lembrete"].includes(ac.tipo)) throw new Error("ação inválida (gestor | tarefa | powershell)");
  if (ac.tipo === "powershell") rejeitarCaminhoSemBarras(ac.comando, "comando da ação");
  if(!Array.isArray(permissoes)||permissoes.some(x=>typeof x!=='string'))throw Error('Permissões inválidas.');
  if(ac.tipo==='powershell'&&(!ac.comando?.trim()||commandRisk(ac.comando)==='alto'))throw Error('Comando agendado inválido ou de alto risco.');
  if(ac.tipo==='tarefa'&&ac.executor==='powershell'&&commandRisk(ac.objetivo||objetivo)==='alto')throw Error('Comando de alto risco não pode ser agendado.');
  if(condicao&&commandRisk(condicao)==='alto')throw Error('Condição de alto risco não permitida.');
  const prox = nextRun(ag);
  if (!prox) throw new Error("agenda não gera próxima execução");
  const id = uid("au_");
  db.exec("BEGIN IMMEDIATE");
  try{
    const chave=referencia(ag,ac,permissoes);
    const repetida=db.prepare("SELECT * FROM automations WHERE ativa=1 AND objetivo=? AND condicao=?")
      .all(objetivo,condicao).find(x=>referencia(x.agenda,x.acao,x.permissoes)===chave);
    if(repetida){db.exec("COMMIT");return {...repetida,duplicada:true}}
  db.prepare("INSERT INTO automations(id,nome,objetivo,agenda,acao,condicao,permissoes,proxima,criado) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id, nome, objetivo, JSON.stringify(ag), JSON.stringify(ac), condicao, JSON.stringify(permissoes || []), prox, now());
  db.exec("COMMIT");
  }catch(err){db.exec("ROLLBACK");throw err}
  audit(quem, "automacao_criada", `${id} ${nome} ${describeAgenda(ag)}`);
  bus.emit("automation", { id });
  return getAutomation(id);
}
export function getAutomation(id) { return db.prepare("SELECT * FROM automations WHERE id=?").get(id); }
export function listAutomations() {
  return db.prepare("SELECT * FROM automations ORDER BY ativa DESC, proxima").all().map(a => ({ ...a, agenda_texto: describeAgenda(a.agenda) }));
}
export function setAutomationActive(id, ativa, quem = "usuario") {
  const a = getAutomation(id);
  if (!a) throw new Error("automação não encontrada");
  if(ativa&&(decide('automacoes')==='negar'||!nextRun(a.agenda)))throw Error('Não é possível reativar a agenda. Confira horário e emergência.');
  db.prepare("UPDATE automations SET ativa=?, falhas_seguidas=0, proxima=? WHERE id=?").run(ativa ? 1 : 0, ativa ? nextRun(a.agenda) : a.proxima, id);
  audit(quem, ativa ? "automacao_ativada" : "automacao_pausada", id);
  return getAutomation(id);
}
export function deleteAutomation(id, quem = "usuario") {
  if(emExecucao.has(id))throw Error('A rotina continua em execução.');
  audit(quem, "automacao_excluida", id);
  db.prepare("DELETE FROM automation_runs WHERE automacao=?").run(id);
  return db.prepare("DELETE FROM automations WHERE id=?").run(id).changes > 0;
}
export function automationRuns(id, n = 20) { return db.prepare("SELECT * FROM automation_runs WHERE automacao=? ORDER BY id DESC LIMIT ?").all(id, n); }

// Reservar a ocorrência e o registro de início na mesma transação.
// Um processo interrompido fica pendente de reconciliação, sem repetir o efeito.
db.exec(`CREATE TABLE IF NOT EXISTS agenda_ocorrencias(
 automacao TEXT NOT NULL, prevista INTEGER NOT NULL, execucao INTEGER NOT NULL,
 PRIMARY KEY(automacao,prevista)
)`);
const emExecucao=new Map();
bus.on('emergencia',ativa=>{if(ativa)for(const ctl of emExecucao.values())ctl.abort()});
export function reconciliarAgendas(){
  db.exec("BEGIN IMMEDIATE");
  try{
    const pendentes=db.prepare("SELECT DISTINCT automacao FROM automation_runs WHERE status='executando' AND fim=0").all();
    for(const {automacao} of pendentes){
      if(emExecucao.has(automacao))continue;
      db.prepare("UPDATE automations SET ativa=0,ultimo_status='indeterminada' WHERE id=?").run(automacao);
      db.prepare("UPDATE automation_runs SET status='indeterminada',saida='Interrupção anterior. Confirme o efeito antes de reativar.',fim=? WHERE automacao=? AND status='executando' AND fim=0").run(now(),automacao);
      audit('gestor','revisar_ocorrencia',automacao,'pausada');
    }
    db.exec("COMMIT");
  }catch(err){db.exec("ROLLBACK");throw err}
}
export async function runAutomation(a, motivo = "agenda") {
  if (emergencyActive()) return { status: "bloqueada", saida: "Emergencia ativa; automacao nao executada." };
  if(emExecucao.has(a.id))return {status:'ocupada',saida:'A rotina já está em andamento.'};
  const ctl=new AbortController();
  const signal=ctl.signal;
  const manual=motivo==='manual';
  let runId;
  db.exec('BEGIN IMMEDIATE');
  try{
    const atual=getAutomation(a.id);
    if(!atual||(!manual&&(!atual.ativa||!atual.proxima||a.proxima!==atual.proxima||a.proxima>now()))||
       (!manual&&db.prepare('SELECT 1 FROM agenda_ocorrencias WHERE automacao=? AND prevista=?').get(a.id,a.proxima))||
       db.prepare("SELECT 1 FROM automation_runs WHERE automacao=? AND status='executando' AND fim=0").get(a.id)){
      db.exec('ROLLBACK');return {status:'ignorada',saida:'A ocorrência não está disponível para execução.'};
    }
    a=atual;
    runId=Number(db.prepare("INSERT INTO automation_runs(automacao,status,inicio) VALUES(?,'executando',?)").run(a.id,now()).lastInsertRowid);
    if(!manual)db.prepare("INSERT INTO agenda_ocorrencias VALUES(?,?,?)").run(a.id,a.proxima,runId);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}
  emExecucao.set(a.id,ctl);
  try{
  const ac = parseJSON(a.acao, {});
  const perms = parseJSON(a.permissoes, []);
  let status = "ok", saida = "";
  try {
    const verificarComando=comando=>{
      if(!comando||commandRisk(comando)==='alto'||decide('comandos')!=='auto')throw Error('Comando bloqueado pela política atual.');
    };
    if(decide('automacoes')==='negar')throw Error('Automações bloqueadas pela política atual.');
    // condição: comando PowerShell que precisa devolver código 0 (ex.: Test-Path ...)
    if (a.condicao) {
      verificarComando(a.condicao);
      const c = await runPS(a.condicao, { timeoutMs: 60000,signal });
      if (!c.ok || /^(false|0)$/i.test(c.saida.trim())) { status = "pulada"; saida = "condição não atendida: " + (c.saida || c.erro).slice(0, 300); }
    }
    signal.throwIfAborted();
    if (status === "ok" && emergencyActive()) { status = "pulada"; saida = "Emergencia ativada antes da acao."; }
    if (status === "ok") {
      if (ac.tipo === "powershell") {
        verificarComando(ac.comando);
        const r = await runPS(ac.comando, { signal,timeoutMs: (ac.timeoutMin || 10) * 60e3 });
        saida = (r.saida + (r.erro ? "\n[erro] " + r.erro : "")).slice(0, 6000);
        if (!r.ok) status = "erro";
      } else if (ac.tipo === "tarefa") {
        if(ac.executor==='powershell')verificarComando(ac.objetivo||a.objetivo);
        else if(decide('executores')!=='auto')throw Error('Executor não autorizado.');
        const t = createTask({ executor: ac.executor || "claude", titulo: a.nome, objetivo: ac.objetivo || a.objetivo, diretorio: ac.diretorio || "", verificacao: ac.verificacao || "", criterio: ac.criterio || "", leitura: ac.leitura === true, origem: "automacao:" + a.id });
        if(t.estado==='bloqueada')throw Error('Tarefa bloqueada. Nenhum despacho.');
        saida = t.duplicada ? `tarefa ${t.id} já estava em andamento` : `tarefa criada: ${t.id}`;
      } else if(ac.tipo==="lembrete"){
        const r=await notify("Lembrete",String(ac.mensagem||a.objetivo).slice(0,320),{tipo:"info",chave:"lembrete:"+runId});
        saida="Lembrete registrado localmente. Dispositivos notificados: "+Number(r?.push||0);
      } else if (ac.tipo === "gestor") {
        if (!gestorRunner) throw new Error("Gestor indisponível");
        saida = await gestorRunner(`[AUTOMAÇÃO "${a.nome}" — ${motivo}]\nObjetivo: ${a.objetivo}\nInstrução: ${ac.prompt || a.objetivo}\nSe houver algo que exija atenção da CEO, use a ferramenta notificar. Se não houver nada relevante, não notifique.`, { origem: "automacao", permitidas: perms, automacao: a.id,signal,instrucao:ac.prompt||a.objetivo,exigirResultado:true });
        if(ac.relatorio&&!signal.aborted&&!emergencyActive())await notify(a.nome,String(saida).slice(0,300),{tipo:'info',chave:'relatorio:'+runId});
      }
    }
  } catch (e) { status = "erro"; saida = e.message; }
  if(signal.aborted){status='interrompida';saida='Interrupção solicitada. Verifique o efeito antes de repetir.'}
  const falhas = status === "erro" ? a.falhas_seguidas + 1 : 0;
  db.exec("BEGIN IMMEDIATE");
  try{
  db.prepare("UPDATE automation_runs SET status=?, saida=?, fim=? WHERE id=?").run(status, String(saida).slice(0, 8000), now(), runId);
  const ag = parseJSON(a.agenda, {});
  const prox = ag.tipo === "unica" ? 0 : nextRun(ag);
  const ativa = falhas>=3||!prox||signal.aborted?0:(getAutomation(a.id)?.ativa||0);
  db.prepare("UPDATE automations SET ultima=?, ultimo_status=?, falhas_seguidas=?, proxima=?, ativa=? WHERE id=?").run(now(), status, falhas, prox, ativa, a.id);
  db.exec("COMMIT");
  }catch(e){db.exec("ROLLBACK");throw e}
  if (status === "erro") notify(falhas >= 3 ? "Automação pausada" : "Automação falhou", `${a.nome}: ${String(saida).slice(0, 140)}${falhas >= 3 ? " (3 falhas seguidas, pausei)" : ""}`, { tipo: "erro", chave: "auto:" + a.id + ":" + falhas });
  bus.emit("automation", { id: a.id, status });
  return { status, saida };
  }finally{emExecucao.delete(a.id)}
}

export function startScheduler() {
  reconciliarAgendas();
  const tick = () => {
    if (emergencyActive()) return;
    const devidas = db.prepare("SELECT * FROM automations WHERE ativa=1 AND proxima>0 AND proxima<=?").all(now());
    for (const a of devidas) runAutomation(a, a.proxima < now() - 5 * 60e3 ? "execução atrasada (PC estava desligado ou ocupado)" : "agenda").catch(e=>audit("gestor","agenda_erro",a.id,"erro",e.message));
  };
  setInterval(tick, 30000).unref();
  setTimeout(tick, 10000);
}
