import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';

export function pacote(p,system,provas,analisar){
  if(!/^local-[a-f0-9-]{36}$/.test(p.id))throw Error('Identificador inválido');
  const raiz=fileURLToPath(new URL('../workspace/',import.meta.url));
  fs.mkdirSync(raiz,{recursive:true});
  const destino=path.join(raiz,p.id);
  fs.mkdirSync(destino,{recursive:true});
  if(fs.lstatSync(destino).isSymbolicLink()||path.dirname(fs.realpathSync(destino))!==fs.realpathSync(raiz))throw Error('Local de exportação inválido.');
  const dir=path.join(destino,'v'+p.versao+'-'+randomUUID().slice(0,8));
  fs.mkdirSync(dir);
  const write=(nome,body)=>fs.writeFileSync(path.join(dir,nome),body,{flag:'wx'});
  const codigo=[
    'const sistema='+JSON.stringify(system)+';',
    'const norm=s=>s.toLowerCase().normalize("NFD").replace(/\\p{M}/gu,"").trim();',
    analisar.toString(),
    'export async function executar(texto, modelo){',
    '  if(typeof texto!=="string"||!texto.trim()||texto.length>3200)throw Error("Envie de 1 a 3200 caracteres");',
    p.contagem?'  const dados=texto.includes("\\n")?"\\nContagem por linha: "+JSON.stringify(analisar(texto)):"";':'  const dados="";',
    '  return modelo([{role:"system",content:sistema+dados},{role:"user",content:texto}]);',
    '}'
  ].join('\n');
  try{
    if (p.passos) {
      write('agente.mjs', [
        'export const passos = ' + JSON.stringify(p.passos, null, 2) + ';',
        'export async function executar(entrada, executarEtapa) {',
        '  let resultado = entrada;',
        '  for (const passo of passos) resultado = await executarEtapa(passo, resultado);',
        '  return resultado;',
        '}'
      ].join('\n'));
    } else if(p.codigo){
      write('ferramenta.js.txt',p.codigo);
      write('agente.mjs','export const codigo='+JSON.stringify(p.codigo)+';\nexport async function executar(texto,motor){const [r]=await motor(codigo,[texto]);if(r.erro)throw Error(r.erro);return r.texto;}\n');
    }else write('agente.mjs',codigo);
    write('execucao.json',JSON.stringify(provas,null,2));
    const teste=spawnSync(process.execPath,['--check',path.join(dir,'agente.mjs')],{windowsHide:true,timeout:5000});
    if(teste.status!==0)throw Error('Falhou a verificação do módulo gerado.');
    if (p.passos) write('SKILL.md', '# ' + p.nome + '\n\n' + system + '\n\nExecute a equipe pelo seletor do Jays. O módulo aceita uma função que roda cada agente da versão indicada.');
    else if(p.codigo)write('SKILL.md','---\nname: '+p.id+'\ndescription: '+JSON.stringify(p.objetivo)+'\n---\n\n# '+p.nome+'\n\n'+system+'\n\nUse o seletor do Jays ou importe executar de agente.mjs com o motor isolado do Jays. Para conferir os casos, consulte testes.json.');
    else write('SKILL.md','---\nname: '+p.id+'\ndescription: '+JSON.stringify(p.objetivo)+'\n---\n\n# '+p.nome+'\n\n'+system+'\n\n## Como executar\n\nImporte executar de agente.mjs e chame executar(texto, modelo). O segundo argumento é uma função que recebe as mensagens e devolve o texto do modelo. No Jays, use o seletor de agentes.\n');
    write('testes.json',JSON.stringify({versao:p.versao,testes:p.testes,evidencias:provas},null,2));
    return dir;
  }catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e}
}
