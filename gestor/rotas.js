import {llmConfig} from './llm.js';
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
 return null;
}