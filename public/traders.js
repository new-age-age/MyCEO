(()=>{"use strict";
const by=id=>document.getElementById(id);
const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
const slots={lead:"tdLead",research:"tdResearch",execution:"tdExecution"};
function renderAgent(a){
 const card=node("article",undefined,"td-agent"), head=node("div",undefined,"td-agenthead"), avatar=node("div",a.initials,"td-avatar"), label=node("div");
 label.append(node("h3",a.name),node("div",a.role,"td-muted"));head.append(avatar,label);
 const status=node("span",a.status,"td-tag "+(a.state==="tested"?"tested":a.state==="blocked"?"blocked":""));
 card.append(head,status,node("p",a.activity));
 const detail=node("details"), summary=node("summary","Função e ferramentas");
 detail.append(summary,node("p",a.function),node("p","Ferramentas: "+a.tools));card.append(detail);return card;
}
let busy=false;
async function refresh(){
 if(busy)return;busy=true;
 try{
  const r=await fetch("/traders-status.json?t="+Date.now(),{cache:"no-store",credentials:"same-origin"});
  if(!r.ok)throw Error("HTTP "+r.status);
  const d=await r.json();
  const stale=!d.updated || !(Math.abs(Date.now()-Date.parse(d.updated))<90000);
  Object.values(slots).forEach(id=>by(id).replaceChildren());
  d.agents.forEach(a=>by(slots[a.group]).append(renderAgent(stale?{...a,state:"",status:"Perfil",activity:"Atividade atual na fila abaixo."}:a)));
  by("tdTotal").textContent=d.agents.length;by("tdRunning").textContent=stale||d.active==null?"Não medido":d.active;
  by("tdTests").textContent=d.tests.passed+"/"+d.tests.total;by("tdOrders").textContent=stale||d.externalOrders==null?"Não medido":d.externalOrders;
  by("tdConnection").textContent=stale?"Conexão sem leitura recente":d.connection;
  by("tdHomeSummary").textContent=d.agents.length+" funções · "+d.tests.passed+"/"+d.tests.total+" testes locais arquivados";
  by("tdHomeStatus").textContent=by("tdConnection").textContent;
  by("tdUpdated").textContent="Cadastro de agentes atualizado em "+new Date(d.updated).toLocaleString("pt-BR")+" · registro local; sem telemetria contínua dos agentes.";

  let box=by("tdRecovery28");
  if(!box){box=node("p","","td-muted");box.id="tdRecovery28";by("tdUpdated").after(box);}
  try{
    const response=await fetch("/traders28.json?t="+Date.now(),{cache:"no-store"});
    if(!response.ok)throw Error();
    const live=await response.json();
    const age=Date.now()/1000-live.at;
    const state=age>75||age< -5?"sem sinal recente":live.breaker?"pausa de protecao":live.ok?"ativo":"em recuperacao";
    box.textContent="Etapa 28 | Recuperacao automatica validada em simulacao local | "+state+" | Ciclo "+live.n+" | "+new Date(live.at*1000).toLocaleString("pt-BR")+" | Testes de regressao em dados historicos";
  }catch{box.textContent="Etapa 28 | Telemetria local indisponivel";}

  let quantBox=by("tdQuantFactory");
  if(!quantBox){quantBox=node("p","","td-muted");quantBox.id="tdQuantFactory";by("tdUpdated").after(quantBox);}
  try{
    const qr=await fetch("/traders-quant.json?t="+Date.now(),{cache:"no-store",credentials:"same-origin"});
    if(!qr.ok)throw Error("HTTP "+qr.status);
    const q=await qr.json();
    const fresh=Date.now()/1000-q.at<30 && Date.now()/1000-q.at>=-5;
    const done=q.jobs.filter(j=>j.state==="complete").length;
    const state=!fresh?"telemetria desatualizada":q.state==="researching"?"pesquisando "+q.job:q.state==="awaiting_new_research_input"?"aguardando novas hipoteses":q.state;
    quantBox.textContent="Laboratório anterior | "+state+" | "+done+"/"+q.jobs.length+" lotes concluidos | "+(q.candles??0).toLocaleString("pt-BR")+" barras históricas";
  }catch{quantBox.textContent="Laboratório anterior | telemetria indisponivel";}
  let qb=by("tdProjectQueue");
  if(!qb){qb=node("div","","td-muted");qb.id="tdProjectQueue";by("tdUpdated").after(qb);}
  try{
    const r=await fetch("/traders-project-queue.json?t="+Date.now(),{cache:"no-store",credentials:"same-origin"});
    if(!r.ok)throw Error();
    const q=await r.json(), age=Date.now()/1000-q.at, live=age>=-5&&age<45&&!q.error;
    const fmt=t=>new Date(t*1000).toLocaleString("pt-BR",{timeZone:"Asia/Tokyo"});
    const line=t=>qb.append(node("p",t));
    const c=q.counts, v=q.v14_review, m=q.missions, demo=q.demo;
    const phases={v14_waiting_next_utc_history:"Aguardando fechamento diário",v14_frozen_forward_collection:"Coletando dados inéditos",v14_no_new_bars:"Aguardando novas barras",v14_awaiting_separate_demo_decision:"Revisão de risco concluída, sem autorização de execução",planner_error:"Erro no planejamento",gestor_policy_paused:"Pausa do Gestor"};
    qb.replaceChildren();
    if(!live){
      line("Sem atualização confiável da fila. Último registro em "+fmt(q.at)+" JST.");
    }else{
      by("tdRunning").textContent=c.running;
      const summary="Pesquisa local · "+(q.active||phases[q.planner]||q.planner);
      by("tdHomeStatus").textContent=summary;
      line(summary+" · "+fmt(q.at)+" JST");
      line(c.complete+" concluídas · "+c.queued+" na fila · "+c.blocked+" bloqueadas · "+c.failed+" falhas · "+c.quarantined+" em quarentena");
      if(q.v13_capture)line("Exness · "+q.v13_capture.day+" UTC · "+q.v13_capture.candles+" barras · BTC e ETH · 3 e 5 min");
      line("Bitstamp · "+(q.feed.total??"sem dados")+" barras · "+(q.feed.at&&Math.abs(Date.now()/1000-q.feed.at)<360?"coleta recente":"coleta desatualizada"));
      line("Próxima coleta diária prevista para "+fmt(q.next_utc)+" JST. Lotes da V13 recalculados: "+q.reviewed_v13);
      if(v){
        line("V14 · "+fmt(v.at)+" JST · "+v.cases+" casos · "+v.profit+" com lucro · "+v.loss+" com prejuízo · "+v.no_trades+" sem operações · "+v.eligible+" elegíveis para validação");
        line(v.signals+" sinais · "+v.trades+" operações simuladas · "+(v.blocks.drawdown_lot||0)+" recusas por lote mínimo e recuo");
      }
      if(q.v14_register)line("E23 · Período reservado de "+fmt(q.v14_register.first)+" até "+fmt(q.v14_register.last_exclusive)+" JST");
      if(q.v14_holdout)line("Último teste independente · "+(q.v14_holdout.passed_oos?"passou nos critérios estatísticos":"reprovado"));
      if(demo)line("Demo antiga · "+(demo.isolated?"bloqueio ativo":"sem bloqueio dedicado")+" · "+(Math.abs(Date.now()-Date.parse(demo.at))<30000?demo.state:"estado desatualizado"));
      if(m)line("Missões · "+m.counts.validated+" validadas · "+m.counts.partial+" parciais · "+m.counts.blocked_dependency+" com dependências · "+(Math.abs(Date.now()-Date.parse(m.at))<90000?(m.state==="memory_wait"?"aguardando memória":m.state):"supervisor sem leitura recente"));
      const reasons=node("details");reasons.append(node("summary","Motivos de bloqueio e falhas"));
      for(const j of q.blockers||[])reasons.append(node("p",j.id+" · "+j.reason+(j.open.length?" · depende de "+j.open.join(", "):"")));
      qb.append(reasons);
    }
    if(live)
    for(const [role,jobs] of Object.entries(q.agents)){
      const j=jobs.find(x=>x.state==="running")||jobs.at(-1);qb.append(node("p",role+" | "+j.state+" | "+j.title));
    }
  }catch{qb.textContent="Supervisor: telemetria indisponivel";}
  by("tdLog").textContent=d.tests.log||"Nenhum registro disponível.";
 }catch(e){by("tdUpdated").textContent="Não foi possível consultar as evidências. Nenhum estado novo foi confirmado.";}
 finally{busy=false;}
}
by("tdRefresh").addEventListener("click",refresh);
by("tdHomeOpen").addEventListener("click",()=>{document.querySelector('[data-view="traders"]').click();});
document.querySelector('[data-view="traders"]').addEventListener("click",refresh);
refresh();setInterval(()=>{if(by("view-traders").classList.contains("active")||by("view-home").classList.contains("active"))refresh();},10000);
})();