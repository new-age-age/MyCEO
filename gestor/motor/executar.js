// Worker descartável: o código gerado só recebe uma string dentro do QuickJS/WASM.
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {getQuickJS} from 'quickjs-emscripten';

export const MAX_ENTRADA = 720000;
export const SEM_RETORNO = 'O corpo principal da ferramenta terminou sem devolver um resultado.';

if(!isMainThread && workerData?.jaysPrograma===1){
 const engine=await getQuickJS();
 const respostas=[];
 for(const entrada of workerData.entradas){
  const ctx=engine.newContext();
  try{
   ctx.runtime.setMemoryLimit((entrada.length>8000?96:8)*1024*1024);
   ctx.runtime.setMaxStackSize(256*1024);
   const deadline=Date.now()+170+entrada.length/250;
   ctx.runtime.setInterruptHandler(()=>Date.now()>deadline);
   const src='"use strict";\n(function(texto){\n'+workerData.corpo+'\n})('+JSON.stringify(entrada)+')';
   const r=ctx.evalCode(src);
   if(r.error){
    let detalhe='Código inválido';
    try{detalhe=String(ctx.dump(r.error)?.message||detalhe).slice(0,130)}finally{r.error.dispose()}
    respostas.push({erro:detalhe});
   }else{
    try{
     const tipo=ctx.typeof(r.value);
     if (tipo === 'undefined') throw Error(SEM_RETORNO);
     const val=tipo==='string'?ctx.getString(r.value):tipo==='number'?ctx.getNumber(r.value):null;
     if(val===null||tipo==='number'&&!Number.isFinite(val)||!String(val).trim()||String(val).length>Math.max(6000,entrada.length*2))throw Error('Retorne uma string curta ou um número finito');
     respostas.push({texto:String(val).trim()});
    }finally{r.value.dispose()}
   }
  }catch(e){respostas.push({erro:e.message.slice(0,120)})}
  finally{ctx.dispose()}
 }
 parentPort.postMessage(respostas);
}
let ativos=0;
export function executar(corpo,entradas,signal){
 signal?.throwIfAborted();
 if(ativos>=3)throw Error('Há outras ferramentas em uso. Aguarde um instante.');
 if(typeof corpo!=='string'||!corpo.trim()||corpo.length>4200||!Array.isArray(entradas)||!entradas.length||entradas.length>16||entradas.some(t=>typeof t!=='string'||t.length>MAX_ENTRADA))throw Error('Entrada ou ferramenta fora do limite.');
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{jaysPrograma:1,corpo,entradas},execArgv:[],env:{},resourceLimits:{maxOldGenerationSizeMb:52,stackSizeMb:3}});
  ativos++;
  let acabou=false;
  const disc=()=>finish(Error('Operação interrompida.'));
  const timer=setTimeout(()=>finish(Error('Limite de tempo excedido na ferramenta.')),4800);
  function finish(err,r){
   if(acabou)return;acabou=true;clearTimeout(timer);ativos--;signal?.removeEventListener('abort',disc);
   worker.terminate().catch(()=>{});
   err?reject(err):resolve(r);
  }
  signal?.addEventListener('abort',disc,{once:true});
  worker.on('message',r=>finish(null,r));
  worker.on('error',e=>finish(e));
  worker.on('exit',()=>finish(Error('A ferramenta foi encerrada sem resultado.')));
 });
}
