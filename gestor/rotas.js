import fs from 'node:fs';
import {llmConfig} from './llm.js';
import {listProjects} from './memory.js';
const simples=s=>String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
// Pasta citada no pedido ou a do projeto cujo nome contém a palavra mais longa do pedido.
export function pastaDoPedido(texto){
 const citada=texto.match(/(?<![a-z])[a-z]:[\\/][^\s"',;]*/i)?.[0].replace(/[.!?:]+$/,'');
 if(citada&&fs.statSync(citada,{throwIfNoEntry:false})?.isDirectory())return citada;
 const palavras=(simples(texto).match(/[a-z]{6,}/g)||[]).filter(p=>p!=='claude').sort((a,b)=>b.length-a.length);
 for(const p of palavras){
  const achado=listProjects().find(x=>x.caminho&&simples(x.nome).includes(p)&&fs.existsSync(x.caminho));
  if(achado)return achado.caminho;
 }
 return '';
}
const PESQUISAR=/^(?:(?:fa[çc]a|fazer) uma (?:pesquisa|an[áa]lise|revis[ãa]o)|pesquis(?:e|ar)|investig(?:ue|ar)|analis(?:e|ar)|revis(?:e|ar)|compar(?:e|ar)|list(?:e|ar)|leia|ler|resum(?:a|ir)|verifi(?:que|car)|expli(?:que|car)|procur(?:e|ar))(?!\p{L})/iu;
const ALTERAR=/(?<!\p{L})(?:cri(?:e|ar)|corri(?:ja|gir)|alter(?:e|ar)|edit(?:e|ar)|apag(?:ue|ar)|exclu(?:a|ir)|instal(?:e|ar)|execut(?:e|ar)|rod(?:e|ar)|publi(?:que|car)|post(?:e|ar)|envi(?:e|ar)|mov(?:a|er)|renome(?:ie|ar)|salv(?:e|ar)|grav(?:e|ar)|escrev(?:a|er)|implement(?:e|ar)|configur(?:e|ar)|atuali(?:ze|zar)|baix(?:e|ar)|compr(?:e|ar)|ger(?:e|ar))(?!\p{L})/iu;
// Pesquisa vira tarefa só de leitura. O resto passa pela autorização em tools.js.
function pedidoClaude(t,pergunta){
 if(/(?<!\p{L})(?:agentes?|especialistas?|equipes?|google|chrome|youtube)(?!\p{L})/iu.test(t))return null;
 const direto=t.match(/^(?:pe[çc]a|pede|mande|manda|delegue|passe|use|chame|acione) (?:isso )?(?:(?:para|pra|pro|ao|à|a|o) )*claude(?: code)?[\s,:]+(?:(?:para|pra|que|e) )?(.{4,})$/is)||t.match(/^claude code[,:]\s*(.{4,})$/is);
 const pesquisa=/^(?:fa[çc]a uma (?:pesquisa|an[áa]lise)|pesquise|investigue|analise)(?!\p{L}).{4,}/isu.test(t);
 const criar=/^(?:crie|escreva|gere|edite|altere|corrija) (?:um |uma |o |a )?(?:arquivo|pasta|documento|planilha|script|programa|site|p[áa]gina)(?!\p{L})/iu.test(t);
 if(!direto&&(pergunta||!pesquisa&&!criar))return null;
 const objetivo=(direto?direto[1]:t).trim();
 const leitura=PESQUISAR.test(objetivo)&&!ALTERAR.test(objetivo);
 const diretorio=pastaDoPedido(objetivo);
 return ['tarefa_criar',{executor:'claude',titulo:objetivo.slice(0,100),objetivo,...(diretorio?{diretorio}:{}),...(leitura?{leitura:true}:{})}];
}
export function comandoLocal(text){
 const t=text.trim().replace(/^(?:gestor|por favor)[, :]+/i,'').replace(/[.!?]+$/,'');
 if(/^(?:qual (?:a )?(?:sua )?(?:ia|inteligência artificial)|qual (?:o )?(?:seu )?modelo|que (?:ia|modelo))(?: (?:voc[eê] )?(?:usa|est[aá] usando|est[aá] rodando|tem))?$/i.test(t))return ['ajuda','Meu modelo de conversa é '+llmConfig().vozLocal?.model+'.'];
 const m=t.match(/^(?:guarde|memorize|lembre|anote)(?: na mem[oó]ria)?(?: que)?[,: ]+(.+)/is);
 if(m)return ['memoria_salvar',{texto:m[1].slice(0,1000),categoria:'fato',importancia:3}];
 const q=t.match(/^(?:busque na mem[oó]ria|o que (?:voc[eê] )?(?:lembra|sabe) sobre)[,: ]+(.+)$/i);
 if(q)return ['memoria_buscar',{consulta:q[1]}];
 if(/^(?:(?:liste?|mostr[ae]|quais s[ãa]o) (?:os |as |meus |minhas )?)?(?:tarefas|status das tarefas|tarefas em andamento)$/i.test(t))return ['tarefa_status',{}];
 if(/^(?:liste?|mostr[ae]) (?:os |meus )?projetos$/i.test(t))return ['projetos_listar',{}];
 if(/^(?:liste?|mostr[ae]) (?:as |minhas )?automa[çc][oõ]es$/i.test(t))return ['automacao_listar',{}];
 if(/^(?:como (?:criar|crio) (?:um )?agente|ajuda (?:dos |com )?agentes|modo meta.?agente|o que voc[eê] (?:faz|pode fazer))$/i.test(t))return ['ajuda','Posso criar agentes, combinar dois ou mais numa equipe e corrigir um resultado com novos testes. Descreva a função no chat ou abra Meta-agente. O painel guarda as versões e permite corrigir a última execução.'];
 return pedidoClaude(t,/\?\s*$/.test(text));
}