import {db,DATA_DIR} from './db.js';
import {decide} from './permissions.js';
import {jsonLocal,hashCodigo,normalizar,verificar} from './meta.js';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {validarLotes as validar,rotinasLocais,guardarPrimeiraVersao,executarItem,corrigirItem,homologar} from './supervisao.js';
const sql=s=>db.prepare(s);
function acesso(signal){verificar(signal);if(['leitura','memoria','escrita'].some(x=>decide(x)!=='auto'))throw Error('Política local bloqueou o pedido')}
const operacoes=[
...rotinasLocais,
[/somar inteiros/,"return texto.split(',').reduce((a,b)=>a+BigInt(b.trim()),0n).toString()",[['3,4','7'],['-2,4','2']]],
[/ordenar codigos/,"return texto.split(',').sort().join(',')",[['b,a','a,b'],['3,1,2','1,2,3']]],
[/remover duplicados/,"return [...new Set(texto.split(','))].join(',')",[['A,A,B','A,B'],['3,4,3','3,4']]],
[/contar linhas/,"return texto.split('\\n').length",[['a','1'],['a\nb','2']]],
[/maiusculas/,"return texto.toUpperCase()",[['ola','OLA'],['á','Á']]],
[/minusculas/,"return texto.toLowerCase()",[['OLA','ola'],['Á','á']]],
[/inverter texto/,"return Array.from(texto).reverse().join('')",[['abc','cba'],['12','21']]],
[/contar palavras/,"return texto.trim().split(/\\s+/).length",[['a b','2'],['um dois tres','3']]],
[/dobrar inteiro/,"return String(BigInt(texto)*2n)",[['5','10'],['-1','-2']]],
[/extrair digitos/,"return texto.replace(/[^0-9]/g,'')",[['A3B','3'],['X41','41']]]
];
const nome='([\\p{L}\\d_-]{1,36})';
const padrao=x=>new RegExp('^'+x+'$','iu');
// Preserva o retorno de texto das integrações antigas. Para o Gestor,
// o próprio produtor informa sucesso e escopo, sem dedução pelo texto.
export async function pedido(texto,signal,opcoes={}){
 const contexto={ok:true};
 try{
   const resultado=await operar(texto,signal,contexto,opcoes);
   if(resultado===null||!opcoes.estruturado)return resultado;
   return {...contexto,texto:resultado};
 }catch(err){
   if(!opcoes.estruturado||signal?.aborted)throw err;
   return {...contexto,ok:false,texto:'Não consegui concluir a operação. '+err.message};
 }
}
async function operar(texto,signal,contexto,opcoes){
 const orientar=msg=>{contexto.ok=false;return msg};
 const t=texto.trim().replace(/^(?:gestor[, ]+|por favor[, ]+)+/i,'');
 if(!/^(?:crie|criar|monte|quero|liste) (?:uma? |as |minhas )?(?:empresas?|startup)\b/i.test(t)&&!/^na empresa /i.test(t))return null;
 const p=t.match(padrao('na empresa '+nome+'[:,]? ([\\s\\S]+)'));
 const comando = p?.[2] ?? t;
 const uso = p && comando.match(padrao('(?:use|execute|rode) (?:a |o )?(?:agente |skill |ferramenta )?'+nome+'(?: com |: )([\\s\\S]+)'));
 const [primeiraLinha] = comando.split(/\r?\n/u, 1);
 if (!uso && /[?？]/u.test(primeiraLinha)) return orientar('Para executar, dê uma instrução direta sem interrogação.');
 acesso(signal);
 if(/^liste (?:as |minhas )?empresas$/i.test(t))return sql('select nome from empresas_jays').all().map(e=>e.nome).join(', ')||'Sem empresas.';
 const criar=t.match(padrao('(?:crie|criar|monte|quero) (?:uma )?(?:empresa|startup) (?:chamada )?'+nome+' para (.{3,500})'));
 if(criar){
  const id=randomUUID(),n=normalizar(criar[1]);
  if(sql('select id from empresas_jays where nome=?').get(n))return orientar('Empresa já cadastrada.');
  sql('insert into empresas_jays(id,nome,objetivo) values(?,?,?)').run(id,n,criar[2]);
  contexto.empresa=id;
  return 'Projeto local '+n+' criado com teto de ¥0. Use “Na empresa '+n+': gerar protótipo”.';
 }
 if(!p)return orientar('Use “Crie uma startup Nome para objetivo”.');
 const e=sql('select * from empresas_jays where nome=?').get(normalizar(p[1]));
 if(!e)throw Error('Empresa não encontrada');
 contexto.empresa=e.id;
 const a=p[2], pasta=path.join(DATA_DIR,'empresas',e.id);
 const log=(acao,v)=>sql('insert into eventos_jays values(?,?,?,?)').run(e.id,acao,v,Date.now());
 const itens=()=>sql('select tipo,nome from itens_jays where empresa=?').all(e.id);
 const pegar=n=>sql('select * from itens_jays where empresa=? and nome=?').get(e.id,normalizar(n));
 const notas=()=>sql("select valor from eventos_jays where empresa=? and acao='memória' order by rowid desc limit 6").all(e.id).map(r=>r.valor);
 if(/^status$/i.test(a))return [e.objetivo,'Reservado ¥'+e.usado+' de ¥'+e.teto,...itens().map(x=>x.tipo+' '+x.nome),...notas()].join('\n');
 let m=a.match(/^(?:memorize|guarde) (.{1,500})$/i);
 if(m){log('memória',m[1]);return 'Memória registrada em '+e.nome}
 m=a.match(/^(orçamento|orcamento|reservar) (?:¥)?(\d{1,9})$/i);
 if(m){
 const valor=Number(m[2]);
 const r=normalizar(m[1])==='reservar'?sql('update empresas_jays set usado=usado+? where id=? and usado+?<=teto').run(valor,e.id,valor):sql('update empresas_jays set teto=? where id=? and usado<=?').run(valor,e.id,valor);
 if(!r.changes)throw Error('Limite excedido');log(m[1],m[2]);return 'Controle interno atualizado, sem pagamento.';
 }
 m=a.match(padrao('(?:crie|monte) (?:uma? )?(agente|ferramenta|skill) '+nome+' para ([\\s\\S]{3,1500})'));
 if(m){
 const n=normalizar(m[2]),tipo=normalizar(m[1]),objetivo=m[3];
 const existe=pegar(n);
 if(existe){
   const perfil=JSON.parse(existe.dados);
   if(existe.tipo!==tipo||perfil.objetivo!==objetivo||perfil.suspenso)throw Error('Nome ocupado nesta empresa');
   const conferidos=await homologar(perfil,signal);
   return 'Agente existente '+n+' validado novamente em '+conferidos+' testes. Versão '+(perfil.versao||1)+'.';
 }
 const op=operacoes.find(([rx])=>rx.test(normalizar(objetivo).split('\n')[0]));
 let codigo=op?.[1],testes=op?.[2]||[];
 const casos=[...objetivo.matchAll(/^teste: (.+?) => (.+)$/gmi)].map(x=>x.slice(1));
 if(!codigo && new Set(casos.map(c=>c[0])).size<2)throw Error("Para uma funcao inedita, inclua duas linhas Teste: entrada => saida.");
 testes=[...testes,...casos];
 for(const [entrada,esperado] of testes){if(testes.some(c=>c[0]===entrada&&c[1]!==esperado))throw Error("Testes contraditorios para a mesma entrada");}
 let prova, feedback=null;
 for(let tentativa=1;tentativa<=(op?1:3);tentativa++){
   try{
     if(!op){
       const r=await jsonLocal("Gere apenas um objeto JSON com o campo codigo. O codigo e o CORPO de uma funcao, nao declare outra funcao. A variavel texto ja e uma string definida. Use return e retorne somente a string esperada. Exemplo de formato: return String(Number(texto)*2);. Sem rede, arquivos, markdown ou explicacao. Corrija a falha anterior se houver.",{objetivo:objetivo,testes,feedback},signal,550);
       codigo=r.codigo;
       if(typeof codigo!=="string"||!codigo.trim())throw Error("Codigo ausente");
     }
     prova=await validar(codigo,testes,signal);
     log("tentativa_validacao",JSON.stringify({item:n,tentativa,codigo,prova}));
     if(prova.every(x=>x.ok))break;
     // Exigencia explicita de prefixo: inferir uma correcao mecanica somente quando TODOS os exemplos concordam.
     if(!op && /\bprefixo\b/i.test(objetivo) && prova.length>=2 && prova.every(x=>!x.erro && typeof x.resposta==="string" && x.resposta && x.esperado.endsWith(x.resposta))){
       const prefixes=prova.map(x=>x.esperado.slice(0,x.esperado.length-x.resposta.length));
       const prefix=prefixes[0];
       if(prefix && prefix.length<=40 && prefixes.every(p=>p===prefix) && objetivo.includes(prefix) && new Set(prova.map(x=>x.entrada)).size>=2){
         const proposto="const valor = (()=>{"+codigo+"\n})(); return "+JSON.stringify(prefix)+"+String(valor);";
         const reparado=await validar(proposto,testes,signal);
         log("tentativa_validacao",JSON.stringify({item:n,tentativa,metodo:"prefixo_explicito",codigo:proposto,prova:reparado}));
         if(reparado.every(x=>x.ok)){codigo=proposto;prova=reparado;break;}
       }
     }
     feedback={codigo,prova:prova.filter(x=>!x.ok)};
   }catch(erro){verificar(signal);feedback={codigo,erro:String(erro.message).slice(0,300)};log("tentativa_validacao",JSON.stringify({item:n,tentativa,...feedback}));}
 }
 if(!prova||prova.some(x=>!x.ok))throw Error("Validacao recusada apos tentativas registradas");
 acesso(signal);
 if(pegar(n))throw Error("Nome ocupado nesta empresa");
 const obj={objetivo,codigo,testes,hash:hashCodigo(codigo),prova,versao:1,rotina:op?.[3]||null};
 const total=await homologar(obj,signal);
 if(pegar(n))throw Error('O nome foi reservado durante os testes.');
 if(tipo==='skill'){
 const dir=path.join(pasta,'skills','s-'+hashCodigo(n).slice(0,16));fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'SKILL.md'),'---\nname: '+path.basename(dir)+'\ndescription: '+JSON.stringify(objetivo.split('\n')[0])+'\n---\nAplicar a rotina local '+n+' da empresa '+e.nome+'. Conferir os exemplos antes do uso.\n'+JSON.stringify(testes),{flag:'wx'});
 }
 guardarPrimeiraVersao(e.id,n,tipo,obj);
 return tipo+' '+n+' aprovado em '+total+' testes.';
 }
 if (uso){
  const i=pegar(uso[1]);if(!i)throw Error('Item ausente nesta empresa');
  return executarItem(i,uso[2],signal,contexto);
 }
 m=a.match(padrao('corrija (?:o agente |a ferramenta )?'+nome+' com (.{1,800}?) => (.{1,800})'));
 if(m){
   const i=pegar(m[1]);if(!i)throw Error('Item ausente nesta empresa');
   return corrigirItem(i,m[2],m[3],signal,opcoes.confirmarControle);
 }
 m=a.match(padrao('(?:valide|teste) (?:o agente |a ferramenta )?'+nome));
 if(m){
   const i=pegar(m[1]);if(!i)throw Error('Item ausente nesta empresa');
   const perfil=JSON.parse(i.dados);
   const total=await homologar(perfil,signal);
   return i.nome+' passou nos '+total+' testes da versão '+(perfil.versao||1)+'.';
 }
 if(/^gerar prot[oó]tipo$/i.test(a)){
 const plano=await jsonLocal('Crie um plano de experimento local para a ideia. Retorne JSON com strings cliente, hipotese, metrica, pergunta. Não invente resultados.',{objetivo:e.objetivo,notas:notas()},signal,300);
 acesso(signal);
 const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
 const html='<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><style>body{font:18px system-ui;max-width:640px;margin:5% auto;padding:20px}textarea{width:100%}</style><h1>'+esc(e.nome)+'</h1><p>'+esc(e.objetivo)+'</p>'+['cliente','hipotese','metrica','pergunta'].map(k=>{if(typeof plano[k]!=='string'||!plano[k].trim())throw Error('Plano incompleto');return '<h3>'+k+'</h3>'+esc(plano[k])}).join('')+'<p><textarea id="resp"></textarea><button onclick="document.querySelector(\'ol\').appendChild(document.createElement(\'li\')).textContent=resp.value;resp.value=\'\'">Registrar nesta sessão</button><button onclick="print()">Imprimir</button><ol></ol>';
 fs.mkdirSync(pasta,{recursive:true});const f=path.join(pasta,'entrevista-'+randomUUID()+'.html');fs.writeFileSync(f,html);log('protótipo',hashCodigo(html));return 'Protótipo de entrevista local salvo em '+f;
 }
 return orientar('Use status, memorize, orçamento, reservar, crie agente, crie ferramenta, crie skill, use, teste, corrija ou gerar protótipo.');
}
