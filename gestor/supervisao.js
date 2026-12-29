// Procedimentos locais da empresa. O motor isolado recebe apenas texto.
// O revisor não fornece os casos reservados ao gerador de código.
import {db,now,uid} from './db.js';
import {decide} from './permissions.js';
import {hashCodigo,validar,verificar,usar,jsonLocal} from './meta.js';

const q=s=>db.prepare(s);
db.exec("CREATE TABLE IF NOT EXISTS empresas_jays(id TEXT PRIMARY KEY,nome TEXT UNIQUE,objetivo TEXT,teto INTEGER DEFAULT 0,usado INTEGER DEFAULT 0); CREATE TABLE IF NOT EXISTS itens_jays(empresa TEXT REFERENCES empresas_jays(id),nome TEXT,tipo TEXT,dados TEXT,PRIMARY KEY(empresa,nome)); CREATE TABLE IF NOT EXISTS eventos_jays(empresa TEXT,acao TEXT,valor TEXT,hora INTEGER)");
db.exec("CREATE TABLE IF NOT EXISTS versoes_jays(empresa TEXT,nome TEXT,versao INTEGER,dados TEXT NOT NULL,origem TEXT NOT NULL,criado INTEGER NOT NULL, PRIMARY KEY(empresa,nome,versao));"+
  "CREATE TRIGGER IF NOT EXISTS versao_jays_fixa BEFORE UPDATE ON versoes_jays BEGIN SELECT RAISE(ABORT,'Versão imutável'); END;"+
  "CREATE TRIGGER IF NOT EXISTS versao_jays_reter BEFORE DELETE ON versoes_jays BEGIN SELECT RAISE(ABORT,'Versão imutável'); END;"+
  "CREATE TABLE IF NOT EXISTS trabalhos_jays(id TEXT PRIMARY KEY,empresa TEXT,nome TEXT,versao INTEGER,funcao TEXT,entrada TEXT,saida TEXT,estado TEXT,inicio INTEGER,fim INTEGER,parecer TEXT);"+
  "CREATE INDEX IF NOT EXISTS trabalho_empresa_jays ON trabalhos_jays(empresa,nome,versao,inicio)");
function verificarAcesso(signal){
  verificar(signal);
  for(const c of ['leitura','escrita','memoria'])if(decide(c)!=='auto')throw Error('Acesso bloqueado pela política local.');
}
function atomico(fn){
  db.exec('SAVEPOINT perfis_locais');
  try{const r=fn();db.exec('RELEASE perfis_locais');return r}
  catch(e){db.exec('ROLLBACK TO perfis_locais; RELEASE perfis_locais');throw e}
}
function registrar(i,perfil,origem){
  q("INSERT OR IGNORE INTO versoes_jays VALUES(?,?,?,?,?,?)").run(i.empresa,i.nome,perfil.versao||1,JSON.stringify(perfil),origem,now());
}
function evento(i,acao,dados){
  q("INSERT INTO eventos_jays VALUES(?,?,?,?)").run(i.empresa,acao,JSON.stringify({nome:i.nome,...dados}),now());
}
export function guardarPrimeiraVersao(empresa,nome,tipo,perfil){
  const i={empresa,nome};
  atomico(()=>{
    q("INSERT INTO itens_jays VALUES(?,?,?,?)").run(empresa,nome,tipo,JSON.stringify(perfil));
    registrar(i,perfil,'prova inicial');evento(i,'validado',{versao:1,testes:perfil.testes.length,hash:perfil.hash});
  });
}
const checagens={
  ienes:[['¥100','100'],['1000円','1000'],['￥１，０００','1000'],['２９８円','298'],['①円','REVISAR'],['¥1,22','REVISAR'],['125','REVISAR'],['¥40 a ¥90','REVISAR'],['１２０pt','REVISAR'],['¥1.1','REVISAR'],['¥-10','REVISAR'],['¥9007199254740992','REVISAR']],
  comissoes:[['A,confirmada,300\nB,pendente,70\nC,cancelada,100','Confirmada ¥300 | Pendente ¥70 | Cancelada ¥100'],['A,confirmada,100\nA,pendente,100','REVISAR'],['A,cancelada,70','Confirmada ¥0 | Pendente ¥0 | Cancelada ¥70'],['B,paga,100','REVISAR'],['A,confirmada,-5','REVISAR']]
};
export const rotinasLocais=[
  [/^(?:ler|extrair|conferir) precos? em (?:ienes|jpy)$/i,
   String.raw`const s=texto.trim().replace(/[０-９，￥]/gu,c=>c==='￥'?'¥':c==='，'?',':String(c.codePointAt(0)-65296));
   const m=/^(?:¥\s*([0-9,]+)|([0-9,]+)\s*円)$/u.exec(s);
   if(!m)return 'REVISAR';
   const v=m[1]||m[2];
   if(!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(v))return 'REVISAR';
   const n=Number(v.replace(/,/g,''));
   return Number.isSafeInteger(n)?String(n):'REVISAR';`,
   [['￥１，２００','1200'],['¥4,500','4500'],['80円','80'],['20 pontos','REVISAR'],['¥3 ou ¥4','REVISAR']],'ienes'],
  [/^(?:conferir|somar|separar) comissoes(?: de afiliados)?$/i,
   String.raw`const total={confirmada:0,pendente:0,cancelada:0},vistos=new Set();
   for(const linha of texto.trim().split(/\r?\n/)){
     const m=/^([a-zA-Z0-9_-]+),(confirmada|pendente|cancelada),(0|[1-9]\d*)$/.exec(linha.trim());
     if(!m||vistos.has(m[1]))return 'REVISAR';
     vistos.add(m[1]);total[m[2]]+=Number(m[3]);
     if(!Number.isSafeInteger(total[m[2]]))return 'REVISAR';
   }
   return 'Confirmada ¥'+total.confirmada+' | Pendente ¥'+total.pendente+' | Cancelada ¥'+total.cancelada;`,
   [['P1,pendente,32','Confirmada ¥0 | Pendente ¥32 | Cancelada ¥0'],['P1,confirmada,200\nP2,cancelada,55','Confirmada ¥200 | Pendente ¥0 | Cancelada ¥55'],['P1,sem_base,3','REVISAR']],'comissoes']
];
export async function validarLotes(codigo,casos,signal){
  if(!Array.isArray(casos)||!casos.length||casos.length>80)throw Error('Confira o número de casos de referência.');
  const saida=[];
  for(let i=0;i<casos.length;i+=16){
    verificarAcesso(signal);
    const grupo=casos.slice(i,i+16);
    const provas=await validar(codigo,grupo,signal);
    if(provas.length!==grupo.length)throw Error('Validação incompleta.');
    saida.push(...provas);
  }
  return saida;
}
export async function homologar(p,signal){
  verificarAcesso(signal);
  if(!p.hash||hashCodigo(p.codigo)!==p.hash||!p.testes?.length)throw Error('Versão ou testes inconsistentes.');
  const reservados=checagens[p.rotina]||[];
  const provas=await validarLotes(p.codigo,[...p.testes,...reservados],signal);
  if(provas.some(t=>!t.ok))throw Error('A versão falhou nas verificações de regressão.');
  verificarAcesso(signal);
  return provas.length;
}
function vigente(i,p){
  const v=q('SELECT dados FROM versoes_jays WHERE empresa=? AND nome=? AND versao=?').get(i.empresa,i.nome,p.versao||1);
  if(v&&v.dados!==i.dados)throw Error('O perfil ativo divergiu da versão aprovada.');
}
function trocar(i,p) {
  const n=q('UPDATE itens_jays SET dados=? WHERE empresa=? AND nome=? AND dados=?').run(JSON.stringify(p),i.empresa,i.nome,i.dados);
  if(n.changes!==1)throw Error('O perfil mudou durante a operação. Repita a solicitação.');
}
async function recuperar(i,p,signal){
  verificarAcesso(signal);
  const anteriores=q("SELECT dados FROM versoes_jays WHERE empresa=? AND nome=? AND versao<=? ORDER BY versao DESC").all(i.empresa,i.nome,p.versao||1);
  for(const linha of anteriores){
    if(linha.dados===i.dados)continue;
    const anterior=JSON.parse(linha.dados);
    try{await homologar(anterior,signal)}catch{verificarAcesso(signal);continue}
    atomico(()=>{trocar(i,anterior);evento(i,'reversao',{de:p.versao,para:anterior.versao})});
    return 'Versão '+anterior.versao+' recuperada. A ação não foi repetida.';
  }
  atomico(()=>{trocar(i,{...p,suspenso:true});evento(i,'suspensao',{versao:p.versao})});
  return 'Item suspenso para revisão.';
}
export async function executarItem(i,entrada,signal,contexto){
  const p=JSON.parse(i.dados),id=uid('ej_');
  if(p.suspenso)throw Error('Item suspenso. Revise as verificações.');
  verificarAcesso(signal);
  q("INSERT INTO trabalhos_jays VALUES(?,?,?,?,?,?,NULL,'executando',?,NULL,NULL)").run(id,i.empresa,i.nome,p.versao||1,p.hash,hashCodigo(entrada),now());
  contexto.execucao=id;contexto.versao=p.versao||1;
  try{
    vigente(i,p);
    const r=await usar(p,entrada,signal,()=>{});
    verificarAcesso(signal);
    const conhecido=[...p.testes,...(checagens[p.rotina]||[])].some(([x,y])=>x===entrada&&y===r);
    const estado=r==='REVISAR'?'revisar':conhecido?'verificada':'executada';
    contexto.verificada=estado==='verificada';contexto.ok=estado!=='revisar';
    atomico(()=>{
      q("UPDATE trabalhos_jays SET saida=?,estado=?,fim=?,parecer=? WHERE id=?").run(hashCodigo(r),estado,now(),conhecido?'Caso de referência':'Sem referência independente',id);
      evento(i,'uso',{id,versao:p.versao||1,hash:p.hash,estado});
    });
    return r;
  }catch(e){
    const detalhe=String(e.message).slice(0,200);
    q("UPDATE trabalhos_jays SET estado='falhou',fim=?,parecer=? WHERE id=?").run(now(),detalhe,id);
    evento(i,'falha_uso',{id,versao:p.versao,erro:detalhe});
    if(/divergiu|não corresponde à versão/.test(detalhe))throw Error(detalhe+' '+await recuperar(i,p,signal));
    throw e;
  }
}
export async function corrigirItem(i,entrada,esperado,signal,confirmar){
  verificarAcesso(signal);
  if(!confirmar?.())throw Error('Confirme a correção pelo dispositivo autenticado.');
  const p=JSON.parse(i.dados);
  vigente(i,p);
  if(p.suspenso||i.tipo==='skill'||p.testes.length>=50)throw Error('Perfil requer revisão manual.');
  const evidencia=q("SELECT * FROM trabalhos_jays WHERE empresa=? AND nome=? AND versao=? AND entrada=? AND estado IN ('executada','revisar','falhou','verificada') ORDER BY inicio DESC LIMIT 1")
     .get(i.empresa,i.nome,p.versao||1,hashCodigo(entrada));
  if(!evidencia)throw Error('Use este item com a entrada antes de ensinar uma correção.');
  if([...p.testes,...(checagens[p.rotina]||[])].some(([x,y])=>x===entrada&&y!==esperado))throw Error('A correção contradiz uma referência protegida.');
  if(evidencia.saida===hashCodigo(esperado))return 'A saída já corresponde ao resultado indicado. Versão preservada.';
  const testes=[...p.testes,[entrada,esperado]];
  const nova=q('SELECT max(versao) n FROM versoes_jays WHERE empresa=? AND nome=?').get(i.empresa,i.nome);
  const versao=Math.max(nova.n||0,p.versao||1)+1;
  // Primeiro, tentar uma adaptação sem inferência. Não codificar um exemplo como exceção.
  const sugerida="texto=texto.trim();\n"+p.codigo;
  let falha='';
  for(let k=0;k<2;k++){
    verificarAcesso(signal);
    try{
      const codigo=k===0?sugerida:(await jsonLocal('Corrija uma função de texto local. Responda apenas JSON com codigo contendo o corpo JavaScript que recebe texto e retorna string. Generalize a regra. Não crie exceção para uma entrada, não acesse rede nem arquivos.',{objetivo:p.objetivo,codigo:p.codigo,entrada,esperado},signal,600)).codigo;
      if(typeof codigo!=='string'||!codigo.trim()||codigo.length>4200||codigo.includes(JSON.stringify(entrada)))throw Error('Proposta não generalizável.');
      const perfil={...p,codigo,versao,testes,hash:hashCodigo(codigo)};
      const aprovados=await homologar(perfil,signal);
      perfil.prova=await validarLotes(codigo,testes,signal);
      if(perfil.prova.some(t=>!t.ok))throw Error('A repetição do teste divergiu.');
      verificarAcesso(signal);
      if(!confirmar())throw Error('A sessão expirou durante a correção.');
      atomico(()=>{
        registrar(i,p,'perfil inicial');
        trocar(i,perfil);registrar(i,perfil,evidencia.id);
        evento(i,'correcao_aprovada',{versao,aprovados,execucao:evidencia.id,hash:perfil.hash});
      });
      return 'Versão '+versao+' aprovada em '+aprovados+' testes. A versão anterior foi preservada.';
    }catch(e){
      verificarAcesso(signal);falha=e.message;
      evento(i,'correcao_recusada',{execucao:evidencia.id,tentativa:k+1,motivo:falha.slice(0,180)});
      if(!confirmar())break;
    }
  }
  throw Error('A correção não foi aplicada. '+falha);
}
export function reconciliarTrabalhos(){
  q("UPDATE trabalhos_jays SET estado='indeterminada',fim=?,parecer='Interrupção antes do resultado. Conferir antes de repetir.' WHERE estado='executando'").run(now());
}
export function visaoDaDirecao(){
  return q('SELECT id,nome,objetivo,teto,usado FROM empresas_jays ORDER BY nome').all().map(e=>{
    const itens=q("SELECT nome,tipo,dados FROM itens_jays WHERE empresa=? ORDER BY nome").all(e.id);
    return {...e,agentes:itens.map(i=>{
      const p=JSON.parse(i.dados);
      const r=q("SELECT count(*) usos, sum(estado='verificada') conferidas, sum(estado IN ('falhou','revisar','indeterminada')) revisar, max(fim) ultima FROM trabalhos_jays WHERE empresa=? AND nome=? AND versao=?").get(e.id,i.nome,p.versao||1);
      return {nome:i.nome,tipo:i.tipo,versao:p.versao||1,suspenso:!!p.suspenso,provas:p.testes?.length||0,escopo:'Texto local',...r};
    })};
  });
}
