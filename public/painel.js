// ============================================================
// Jay's Co. — indicadores, autorizações, notificações e Painel do Gestor
// ============================================================
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (url, opts = {}) => {
    const r = await fetch("/api/gestor" + url, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
    if (r.status === 401) { location.href = "/login.html"; throw new Error("sessão expirada"); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "erro " + r.status);
    return j;
  };
  const quando = t => t ? new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "-";
  const TAG = { concluida: "ok", falhou: "bad", cancelada: "bad", interrompida: "bad", bloqueada: "bad", nao_confirmada: "warn", executando: "run", verificando: "run", enviada: "run", recebida: "run", fila: "warn", aguardando: "warn", aguardando_execucao: "warn", aguardando_modelo: "warn" };
  // nomes dos estados reais registrados pelo backend (a tela nunca mostra um estado que o backend não registrou)
  const NOME_ESTADO = { fila: "Na fila", aguardando_execucao: "Aguardando execução", enviada: "Enviada", recebida: "Recebida", executando: "Em execução", aguardando: "Aguardando autorização", aguardando_modelo: "Aguardando modelo", verificando: "Em validação", concluida: "Concluída e verificada", nao_confirmada: "Não confirmada", falhou: "Falhou", bloqueada: "Bloqueada", cancelada: "Cancelada", interrompida: "Interrompida" };

  // ---------- Indicadores ----------
  let online = false;
  async function status() {
    try {
      const s = await api("/status", { signal: AbortSignal.timeout(6500) });
      if (!online && !window.JaysVoz?.ativo?.()) {
        $("homeSub").textContent = "PC conectado. Toque em START para conversar.";
      }
      online = true;
      $("indPc").className = "ind ok"; $("indPc").title = `RAM livre ${s.pc.ramLivreMB} MB · Gestor ${s.pc.ramGestorMB} MB`;
      $("indGestor").className = "ind " + (s.emergencia ? "bad" : s.tarefas ? "busy" : "ok");
      $("indGestor").querySelector("b").textContent = s.emergencia ? "Gestor em emergência" : s.tarefas ? `Gestor · ${s.tarefas} tarefa(s)` : "Gestor disponível";
      $("btnEmerg").classList.toggle("active", s.emergencia);
      $("btnEmerg").textContent = s.emergencia ? "✅ Liberar (sair da emergência)" : "⛔ Parar tudo";
      if (s.autorizacoes || $("approvals")?.childElementCount) refreshApprovals();
    } catch {
      online = false;
      if (!window.JaysVoz?.ativo?.()) {
        $("homeSub").textContent = "Sem conex\u00e3o com o PC. Ligue o Tailscale e reabra o Jays.";
      }
      $("indPc").className = "ind bad"; $("indGestor").className = "ind bad";
      $("indGestor").querySelector("b").textContent = "Gestor indisponível";
    }
  }
  status(); setInterval(status, 15000);
  window.addEventListener("online", status);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) status();
  });
  // ---------- Autorizações na tela inicial ----------
  async function refreshApprovals() {
    let lista = [];
    try { lista = await api("/autorizacoes"); } catch { return; }
    $("approvals").innerHTML = lista.map(a => `<div class="ap-card"><div class="ap-t">Autorização necessária · ${esc(a.categoria)} · ${esc(a.id)}</div>
      <div class="ap-r">${esc(a.resumo)}</div><details><summary>Conferir a ação</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(a.args)}</pre></details><div class="ap-b"><button class="ap-yes" data-ap="${esc(a.id)}" data-op="aprovar">Autorizar</button><button class="ap-no" data-ap="${esc(a.id)}" data-op="negar">Negar</button></div></div>`).join("");
    if (painelAtual === "autorizacoes") render();
  }
  document.addEventListener("click", async e => {
    const b = e.target.closest("[data-ap]");
    if (!b) return;
    b.disabled = true;
    try {
      const r=await api(`/autorizacoes/${encodeURIComponent(b.dataset.ap)}/${b.dataset.op}`,{method:"POST"});
      if(!r.ok)alert(r.resultado||"Execução não confirmada.");
    } catch(err){alert(err.message)} finally {b.disabled=false}
    refreshApprovals(); status();
  });
  window.JaysPainel = { refreshApprovals };

  $("btnEmerg").onclick = async () => {
    const ativa = !$("btnEmerg").classList.contains("active");
    if (ativa && !confirm("Parar tudo? Cancela as tarefas em andamento, pausa automações e bloqueia as ferramentas do Gestor.")) return;
    if(!ativa && !confirm("Liberar ferramentas e automações? Confira antes as tarefas interrompidas."))return;
    await api("/emergencia", { method: "POST", body: { ativa } }).catch(err => alert(err.message));
    status();
  };

  // ---------- Eventos em tempo real ----------
  let notifNovas = 0;
  function eventos() {
    const es = new EventSource("/api/gestor/eventos");
    es.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.type === "approval") refreshApprovals();
      if (m.type === "notification") { notifNovas++; $("btnNotif").hidden = false; $("notifCount").textContent = notifNovas; }
      if (["task", "task_done", "automation", "emergencia"].includes(m.type)) { if (painelAtual && document.getElementById("view-painel").classList.contains("active")) agendarRender(); if (m.type !== "task") status(); }
      // o relatório de uma tarefa entra no chat aberto, sem apagar uma resposta em andamento
      if (m.type === "task_done" && !$("sendBtn").disabled) loadGestorHistory().then(() => { if (activeId === "gestor" && !$("sendBtn").disabled) renderMessages(); });
    };
  }
  eventos();
  let rt = null; const agendarRender = () => { clearTimeout(rt); rt = setTimeout(render, 600); };
  $("btnNotif").onclick = () => { notifNovas = 0; $("notifCount").textContent = ""; abrirPainel("avisos"); };

  // ---------- Service worker + notificações push ----------
  async function registrarPush(pedir) {
    if (!("serviceWorker" in navigator)) return "sem suporte";
    const reg = await navigator.serviceWorker.register("/sw.js");
    if (!("PushManager" in window)) return "Este navegador não suporta push. No iPhone: adicione o app à Tela de Início (iOS 16.4+).";
    if (Notification.permission === "default" && pedir) await Notification.requestPermission();
    if (Notification.permission !== "granted") return "notificações não permitidas";
    const { chave } = await api("/push/chave");
    const key = Uint8Array.from(atob(chave.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((chave.length + 3) % 4)), c => c.charCodeAt(0));
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api("/push/inscrever", { method: "POST", body: sub.toJSON() });
    return "ok";
  }
  registrarPush(false).catch(() => {});

  // ---------- Painel ----------
  let painelAtual = "tarefas";
  function abrirPainel(p) {
    painelAtual = p;
    document.querySelectorAll("#ptabs button").forEach(b => b.classList.toggle("active", b.dataset.p === p));
    document.querySelector('.tab[data-view="painel"]')?.click();
    render();
  }
  document.querySelectorAll("#ptabs button").forEach(b => (b.onclick = () => abrirPainel(b.dataset.p)));
  document.querySelector('.tab[data-view="painel"]')?.addEventListener("click", () => setTimeout(render, 0));
  if (location.hash === "#autorizacoes") setTimeout(() => abrirPainel("autorizacoes"), 300);

  async function render() {
    const el = $("pbody");
    try { el.innerHTML = await (VIEWS[painelAtual] || (() => ""))(); }
    catch (e) { el.innerHTML = `<p class="hint">⚠ ${esc(e.message)}</p>`; }
  }

  const VIEWS = {
    async agora() {
      const { agora, eventos } = await api("/eventos-operacionais");
      const bloco = [];
      bloco.push(`<h4>Agora</h4><p class="hint">Estado atual dos agentes e serviços do Gestor, com os últimos eventos operacionais.</p>`);
      bloco.push(`<div class="row"><div class="t">Agentes</div><div class="m">${(agora.agentes || []).map(a =>
        `<span class="tag ${a.tarefasAtivas ? "run" : ""}">${esc(a.agente)}</span>${a.tarefasAtivas ? ` ${a.tarefasAtivas} ativa(s)` : " livre"}${a.limiteRecente ? ` · <span class="tag warn">no limite</span>` : ""}${a.ultimoFim ? ` · último fim ${quando(a.ultimoFim)}` : ""}`).join("<br>") || "—"}</div></div>`);
      try{
        const {empresas,revisoes}=await api('/direcao/empresas');
        bloco.push('<h4>Empresas</h4>');
        if(revisoes)bloco.push('<p class="hint">Lotes de memória para revisão · '+Number(revisoes)+'</p>');
        if(!empresas.length)bloco.push('<p class="hint">Comece pelo chat. Diga “Crie uma empresa LojaJP para conferir produtos”.</p>');
        for(const e of empresas){
          const itens=e.agentes.map(a=>
            '<div class="m"><strong>'+esc(a.nome)+'</strong> · v'+Number(a.versao)+' · '+esc(a.escopo)+
            (a.suspenso?' · suspenso':'')+'<br>'+Number(a.provas)+' testes de referência · '+Number(a.usos)+' usos · '+
            Number(a.conferidas)+' com resultado de referência · '+Number(a.revisar)+' para revisar'+
            (a.ultima?'<br>Último uso '+quando(a.ultima):'')+'</div>').join('');
          bloco.push('<div class="row"><div class="t">'+esc(e.nome)+'</div><div class="m">'+esc(e.objetivo)+
            '<br>Reserva local ¥'+Number(e.usado)+' de ¥'+Number(e.teto)+'</div>'+itens+'</div>');
        }
      }catch{bloco.push('<p class="hint">Resumo de empresas indisponível.</p>')}
      const SV = Object.entries(agora.servicos || {});
      bloco.push(`<div class="row"><div class="t">Serviços</div><div class="m">${SV.map(([n, s]) =>
        `<span class="tag ${s.ok === true ? "ok" : s.ok === false ? "bad" : "warn"}">${esc(n)}</span> ${esc(s.detalhe || "")}`).join("<br>") || "—"}</div></div>`);
      bloco.push(`<h4 style="margin-top:14px">Últimos eventos operacionais</h4>${(eventos || []).slice(0, 50).map(e =>
        `<div class="row"><div class="t"><span class="tag ${e.tipo === "servico" ? (e.chave?.endsWith(":ok") ? "ok" : "bad") : ""}">${esc(e.tipo)}</span>${esc(e.titulo)}</div>
        <div class="m">${esc(e.texto)} · ${quando(e.criado)}</div></div>`).join("") || '<p class="hint">Nenhum evento ainda.</p>'}`);
      return bloco.join("");
    },
    async tarefas() {
      const ts = await api("/tarefas");
      return `<h4>Tarefas do Gestor</h4><p class="hint">Trabalhos delegados ao Claude Code, Codex ou PowerShell. O Gestor verifica cada entrega antes de dar como concluída.</p>
      <form class="pform" data-form="tarefa"><select name="executor"><option value="claude">Claude Code</option><option value="codex">Codex</option><option value="powershell">PowerShell</option></select>
      <textarea name="objetivo" rows="2" placeholder="O que deve ser feito (instrução completa)" required></textarea><input name="diretorio" placeholder="Pasta do projeto (opcional)" />
      <input name="verificacao" placeholder="Comando de verificação (opcional, ex.: npm test)" /><button class="pbtn primary">Criar tarefa</button></form>
      ${ts.map(t => `<div class="row"><div class="t"><span class="tag ${TAG[t.estado] || ""}">${esc(NOME_ESTADO[t.estado] || t.estado)}</span>${esc(t.titulo)}</div>
        <div class="m">${esc(t.executor)} · ${quando(t.criado)} · tentativas ${t.tentativas}/${t.max_tentativas} · ${esc(t.id)}</div>
        <div class="m">${esc(t.progresso)}</div>${t.veredito ? `<div class="m">${esc(t.veredito)}</div>` : ""}
        <div class="acts"><button data-act="tarefa-ver" data-id="${t.id}">Detalhes</button>${["fila", "aguardando_execucao", "enviada", "recebida", "executando", "verificando", "aguardando", "aguardando_modelo"].includes(t.estado) ? `<button class="danger" data-act="tarefa-cancelar" data-id="${t.id}">Cancelar</button>` : `<button data-act="tarefa-instruir" data-id="${t.id}">Nova instrução</button>`}</div>
        <div id="det-${t.id}"></div></div>`).join("") || '<p class="hint">Nenhuma tarefa ainda.</p>'}`;
    },
    async projetos() {
      const ps = await api("/projetos");
      return `<h4>Projetos da empresa</h4><form class="pform" data-form="projeto"><input name="nome" placeholder="Nome do projeto" required /><input name="status" placeholder="Status" /><input name="objetivo" placeholder="Objetivo" /><input name="proximo_passo" placeholder="Próximo passo" /><input name="caminho" placeholder="Pasta no PC" /><input name="prazo" placeholder="Prazo (AAAA-MM-DD)" /><button class="pbtn primary">Salvar projeto</button></form>
      ${ps.map(p => `<div class="row"><div class="t">${esc(p.nome)} <span class="tag">prio ${p.prioridade}</span></div><div class="m">Status: ${esc(p.status)}${p.prazo ? " · prazo " + esc(p.prazo) : ""}</div>
        <div class="m">Objetivo: ${esc(p.objetivo || "sem dado")} · Próximo: ${esc(p.proximo_passo || "sem dado")}</div>${p.caminho ? `<div class="m">${esc(p.caminho)}</div>` : ""}
        <div class="acts"><button class="danger" data-act="projeto-excluir" data-id="${esc(p.nome)}">Excluir</button></div></div>`).join("")}`;
    },
    async memoria() {
      const q = $("memQ")?.value || "";
      const ms = await api("/memorias" + (q ? "?q=" + encodeURIComponent(q) : ""));
      return `<h4>Memória permanente</h4><p class="hint">O que o Gestor sabe. Itens "auto" foram extraídos das conversas; corrija ou exclua o que estiver errado.</p>
      <form class="pform" data-form="memoria"><textarea name="texto" rows="2" placeholder="Nova memória (ex.: Prefiro relatórios às segundas)" required></textarea>
      <select name="categoria"><option>fato</option><option>preferencia</option><option>instrucao</option><option>decisao</option><option>objetivo</option><option>problema</option><option>solucao</option></select>
      <label class="hint"><input type="checkbox" name="fixa" /> Instrução permanente (sempre no contexto)</label><button class="pbtn primary">Gravar</button></form>
      <div class="pform"><input id="memQ" placeholder="Buscar na memória…" value="${esc(q)}" /><button class="pbtn" data-act="mem-buscar">Buscar</button></div>
      ${ms.map(m => `<div class="row"><div class="t">${esc(m.texto)}</div><div class="m"><span class="tag">${esc(m.categoria)}</span>${m.fixa ? '<span class="tag ok">permanente</span>' : ""}${m.confianca === "auto" ? '<span class="tag warn">auto</span>' : ""}${m.projeto ? '<span class="tag">' + esc(m.projeto) + "</span>" : ""} #${m.id} · ${quando(m.atualizado)}</div>
        <div class="acts"><button data-act="mem-editar" data-id="${m.id}">Corrigir</button><button class="danger" data-act="mem-excluir" data-id="${m.id}">Excluir</button></div></div>`).join("") || '<p class="hint">Nada encontrado.</p>'}`;
    },
    async automacoes() {
      const as = await api("/automacoes");
      return `<h4>Automações</h4><p class="hint">Use o horário do Japão. Experimente “Todo dia às 8h, me lembre de revisar as vendas”.</p>
      <form class="pform" data-form="automacao"><input name="nome" placeholder="Nome" required /><input name="objetivo" placeholder="Objetivo / o que o Gestor deve fazer" required />
      <select name="tipo"><option value="diario">Todo dia</option><option value="intervalo">A cada N minutos</option></select><input name="hora" placeholder="Hora (08:30) ou minutos (60)" required /><button class="pbtn primary">Criar automação</button></form>
      ${as.map(a => `<div class="row"><div class="t"><span class="tag ${a.ativa ? "ok" : ""}">${a.ativa ? "ativa" : "pausada"}</span>${esc(a.nome)}</div><div class="m">${esc(a.agenda_texto)} · próxima ${quando(a.proxima)} · última ${quando(a.ultima)} ${esc(a.ultimo_status)}</div><div class="m">${esc(a.objetivo)}</div>
        <div class="acts"><button data-act="auto-op" data-op="executar" data-id="${a.id}">Executar agora</button><button data-act="auto-op" data-op="${a.ativa ? "pausar" : "ativar"}" data-id="${a.id}">${a.ativa ? "Pausar" : "Ativar"}</button><button data-act="auto-hist" data-id="${a.id}">Registro</button><button class="danger" data-act="auto-excluir" data-id="${a.id}">Excluir</button></div><div id="det-${a.id}"></div></div>`).join("") || '<p class="hint">Nenhuma automação.</p>'}`;
    },
    async autorizacoes() {
      const ps = await api("/autorizacoes"), todas = await api("/autorizacoes?todas=1");
      return `<h4>Autorizações pendentes</h4>${ps.map(a => `<div class="ap-card"><div class="ap-t">${esc(a.categoria)} · ${esc(a.id)} · ${quando(a.criado)}</div><div class="ap-r">${esc(a.resumo)}</div><div class="pre">${esc(a.args)}</div><div class="ap-b" style="margin-top:8px"><button class="ap-yes" data-ap="${esc(a.id)}" data-op="aprovar">Autorizar</button><button class="ap-no" data-ap="${esc(a.id)}" data-op="negar">Negar</button></div></div>`).join("") || '<p class="hint">Nada pendente.</p>'}
      <h4 style="margin-top:16px">Histórico</h4>${todas.filter(a => a.estado !== "pendente").slice(0, 30).map(a => `<div class="row"><div class="t"><span class="tag ${a.estado==='executada'?'ok':a.estado==='aprovada'?'warn':'bad'}">${esc(a.estado)}</span>${esc(a.resumo)}</div><div class="m">${quando(a.decidido)} por ${esc(a.decidido_por)}</div></div>`).join("")}`;
    },
    async permissoes() {
      const ps = await api("/permissoes");
      return `<h4>Permissões do Gestor</h4><p class="hint">Automático = faz sozinho. Perguntar = pede sua autorização. Bloqueado = nunca faz. Itens marcados 🔒 sempre pedem autorização.</p>
      ${ps.map(p => `<div class="row"><div class="t">${p.fixa ? "🔒 " : ""}${esc(p.nome)}</div><div class="acts"><select data-perm="${p.id}">${["auto", "perguntar", "negar"].filter(o => !(p.fixa && o === "auto")).map(o => `<option value="${o}" ${o === p.politica ? "selected" : ""}>${{ auto: "Automático", perguntar: "Perguntar", negar: "Bloqueado" }[o]}</option>`).join("")}</select></div></div>`).join("")}`;
    },
    async seguranca() {
      const ds = await api("/dispositivos"), au = await api("/auditoria?limite=60");
      return `<h4>Aparelhos autorizados</h4><p class="hint">Cada aparelho tem um acesso próprio. Revogue o que não reconhecer.</p>
      ${ds.map(d => `<div class="row"><div class="t">${esc(d.nome)} ${d.atual ? '<span class="tag ok">este aparelho</span>' : ""}${d.revogado ? '<span class="tag bad">revogado</span>' : ""}</div><div class="m">visto ${quando(d.visto)} · ${esc(d.ip)} · ${esc(String(d.agente).slice(0, 80))}</div>${!d.revogado && !d.atual ? `<div class="acts"><button class="danger" data-act="dev-revogar" data-id="${d.id}">Revogar</button></div>` : ""}</div>`).join("")}
      <div class="acts" style="margin:10px 0"><button class="pbtn" data-act="push-ativar">Ativar notificações neste aparelho</button><button class="pbtn" data-act="push-teste">Enviar notificação de teste</button><button class="pbtn danger" data-act="sair">Sair deste aparelho</button></div>
      <h4 style="margin-top:14px">Registro de atividades (auditoria)</h4><div class="pre">${au.map(a => `${quando(a.quando)} [${esc(a.origem)}] ${esc(a.acao)} ${esc(a.decisao)} ${esc(String(a.detalhe).slice(0, 140))}`).join("\n")}</div>`;
    },
    async avisos() {
      const ns = await api("/notificacoes");
      api("/notificacoes/lidas", { method: "POST" }).catch(() => {});
      return `<h4>Avisos do Gestor</h4>${ns.map(n => `<div class="row"><div class="t"><span class="tag ${n.tipo === "erro" ? "bad" : n.tipo === "sucesso" ? "ok" : n.tipo === "autorizacao" ? "warn" : ""}">${esc(n.tipo)}</span>${esc(n.titulo)}</div><div class="m">${esc(n.texto)} · ${quando(n.criado)}</div></div>`).join("") || '<p class="hint">Sem avisos.</p>'}`;
    },
  };

  // ---------- Ações do painel ----------
  $("pbody").addEventListener("submit", async e => {
    const f = e.target.closest("form[data-form]");
    if (!f) return;
    e.preventDefault();
    const d = Object.fromEntries(new FormData(f));
    try {
      if (f.dataset.form === "tarefa") await api("/tarefas", { method: "POST", body: { executor: d.executor, objetivo: d.objetivo, titulo: d.objetivo.slice(0, 80), diretorio: d.diretorio, verificacao: d.verificacao } });
      if (f.dataset.form === "projeto") await api("/projetos", { method: "POST", body: Object.fromEntries(Object.entries(d).filter(([, v]) => v)) });
      if (f.dataset.form === "memoria") await api("/memorias", { method: "POST", body: { texto: d.texto, categoria: d.categoria, fixa: d.fixa ? 1 : 0, importancia: d.fixa ? 3 : 2 } });
      if (f.dataset.form === "automacao") {
        const agenda = d.tipo === "intervalo" ? { tipo: "intervalo", minutos: Number(d.hora) || 60 } : { tipo: "diario", hora: d.hora };
        await api("/automacoes", { method: "POST", body: { nome: d.nome, objetivo: d.objetivo, agenda, acao: { tipo: "gestor", prompt: d.objetivo } } });
      }
      render();
    } catch (err) { alert(err.message); }
  });
  $("pbody").addEventListener("change", async e => {
    const s = e.target.closest("[data-perm]");
    if (!s) return;
    try { await api("/permissoes/" + s.dataset.perm, { method: "PUT", body: { politica: s.value } }); } catch (err) { alert(err.message); render(); }
  });
  $("pbody").addEventListener("click", async e => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    e.preventDefault();
    const id = b.dataset.id;
    try {
      switch (b.dataset.act) {
        case "tarefa-ver": { const t = await api("/tarefas/" + id); $("det-" + id).innerHTML = `<div class="pre">${esc(t.objetivo)}\n\n— RESULTADO —\n${esc(t.resultado)}\n\n— EVENTOS —\n${t.eventos.map(ev => `${quando(ev.criado)} ${ev.tipo}: ${ev.texto}`).map(esc).join("\n")}</div>`; return; }
        case "tarefa-cancelar": if (confirm("Cancelar a tarefa?")) await api(`/tarefas/${id}/cancelar`, { method: "POST" }); break;
        case "tarefa-instruir": { const m = prompt("Nova instrução para essa tarefa (continua a mesma sessão do executor):"); if (m) await api(`/tarefas/${id}/instruir`, { method: "POST", body: { mensagem: m } }); break; }
        case "projeto-excluir": if (confirm("Excluir o projeto do cadastro?")) await api("/projetos/" + encodeURIComponent(id), { method: "DELETE" }); break;
        case "mem-buscar": break;
        case "mem-editar": { const t = prompt("Texto corrigido:"); if (t) await api("/memorias/" + id, { method: "PUT", body: { texto: t } }); break; }
        case "mem-excluir": if (confirm("Excluir essa memória?")) await api("/memorias/" + id, { method: "DELETE" }); break;
        case "auto-op": await api(`/automacoes/${id}/${b.dataset.op}`, { method: "POST" }); break;
        case "auto-excluir": if (confirm("Excluir a automação?")) await api("/automacoes/" + id, { method: "DELETE" }); break;
        case "auto-hist": { const a = await api("/automacoes/" + id); $("det-" + id).innerHTML = `<div class="pre">${a.execucoes.map(x => `${quando(x.inicio)} ${x.status}: ${String(x.saida).slice(0, 300)}`).map(esc).join("\n") || "sem execuções"}</div>`; return; }
        case "dev-revogar": if (confirm("Revogar o acesso desse aparelho?")) await api("/dispositivos/" + id, { method: "DELETE" }); break;
        case "push-ativar": alert(await registrarPush(true).catch(err => err.message) === "ok" ? "Notificações ativadas neste aparelho ✓" : await registrarPush(true).catch(err => err.message)); return;
        case "push-teste": { const r = await api("/push/teste", { method: "POST" }); alert(`Enviada para ${r.push ?? 0} aparelho(s).`); return; }
        case "sair": await fetch("/api/logout", { method: "POST" }); location.href = "/login.html"; return;
      }
      render();
    } catch (err) { alert(err.message); }
  });
})();

// ---------- Atualização automática da interface (mesmo endereço, sem reinstalar) ----------
(() => {
  let versaoCarregada = null;
  async function conferirVersao() {
    try {
      const { versao } = await (await fetch("/versao", { cache: "no-store" })).json();
      const el = document.getElementById("appVersao");
      if (el && !versaoCarregada) el.textContent = "versão " + (versao || "dev");
      if (!versaoCarregada) { versaoCarregada = versao; return; }
      if (versao && versao !== versaoCarregada) {
        // nunca interrompe uma conversa por voz em andamento: atualiza quando ela terminar
        if (window.JaysVoz?.ativo?.()) return;
        try { (await navigator.serviceWorker?.getRegistration())?.update(); } catch {}
        location.reload();
      }
    } catch {}
  }
  conferirVersao();
  setInterval(conferirVersao, 5 * 60e3);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") conferirVersao(); });
})();
