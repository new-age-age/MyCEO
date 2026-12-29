// ============================================================
// Jay's Co., Ltd. — front
// ============================================================

let agents = [];
let activeId = null;       // agente ativo no chat
let drawerMode = null;     // "edit" | "new"
let drawerAgentId = null;
let attachedFile = null;   // { nome, caminho }
let fotoFile = null;       // foto escolhida no drawer
let statusMap = {};        // status vindo do servidor
let histories = {};        // { agentId: [{role, content, file}] }

const $ = id => document.getElementById(id);
function show(id) { const el = $(id); el.hidden = false; el.style.display = ""; }
function hide(id) { const el = $(id); el.hidden = true; el.style.display = "none"; }

// ---------- Persistência do histórico (localStorage) ----------
function loadHistories() {
  try { histories = JSON.parse(localStorage.getItem("jays_hist") || "{}"); } catch { histories = {}; }
}
function saveHistories() {
  try { localStorage.setItem("jays_hist", JSON.stringify(histories)); } catch {}
}

// ---------- Boot ----------
async function atualizarEspecialistas(){
  const r=await fetch('/api/agents');if(!r.ok)return;
  const dados=await r.json();
  agents=dados;
  for(const a of agents)histories[a.id]??=[];
  renderSidebar();renderSelect();renderOffice();
}
window.addEventListener('jays-perfis',()=>atualizarEspecialistas().catch(()=>{}));
async function boot() {
  fetch('/api/gestor/preparar-modelo',{method:'POST'}).catch(()=>{});
  loadHistories();
  const r = await fetch("/api/agents");
  if (r.status === 401) { window.location.href = "/login.html"; return; }
  agents = await r.json();
  agents.forEach(a => (histories[a.id] = histories[a.id] || []));
  await loadGestorHistory();
  activeId = agents[0]?.id || null;
  renderSidebar();
  renderSelect();
  renderChatHeader();
  renderMessages();
  renderOffice();
  pollStatus();
  setInterval(pollStatus, 2500);
}
boot();

function agent(id) { return agents.find(a => a.id === id); }

// Histórico do Gestor vem do servidor (memória única: voz + texto, qualquer aparelho)
async function loadGestorHistory() {
  try {
    const r = await fetch("/api/gestor/historico?limite=60");
    if (!r.ok) return;
    const msgs = await r.json();
    histories["gestor"] = msgs.filter(m => m.papel !== "evento").map(m => ({ role: m.papel === "user" ? "user" : "assistant", content: m.texto.replace(/\n\[ações: [^\]]*\]$/, "") }));
  } catch {}
}

// ---------- Sidebar ----------
function renderSidebar() {
  const list = $("agentList");
  list.innerHTML = "";
  for (const a of agents) {
    const busy = statusMap[a.id]?.state === "working";
    const card = document.createElement("div");
    card.className = "agent-card" + (a.id === activeId ? " active" : "");
    card.innerHTML = `
      <img src="${a.avatar}" alt="" />
      <div class="ac-info">
        <div class="ac-name"><span class="ac-dot ${busy ? "busy" : ""}"></span>${a.nome}</div>
        <button class="btn-perfil">Editar Prompt &amp; Skill</button>
      </div>`;
    card.onclick = e => {
      if (e.target.classList.contains("btn-perfil")) { openDrawer("edit", a.id); return; }
      activeId = a.id;
      renderSidebar(); renderSelect(); renderChatHeader(); renderMessages();
      closeSidebarMobile();
      switchView("chat");
    };
    list.appendChild(card);
  }
}

// ---------- Dropdown de troca de agente ----------
function renderSelect() {
  const sel = $("agentSelect");
  sel.innerHTML = "";
  for (const a of agents) {
    const opt = document.createElement("option");
    opt.value = a.id; opt.textContent = a.nome;
    if (a.id === activeId) opt.selected = true;
    sel.appendChild(opt);
  }
}
$("agentSelect").onchange = e => {
  activeId = e.target.value;
  renderSidebar(); renderChatHeader(); renderMessages();
};

// ---------- Header do chat ----------
function renderChatHeader() {
  const a = agent(activeId);
  if (!a) return;
  $("chAvatar").src = a.avatar;
  $("chTitle").textContent = "Chat com " + a.nome;
  updateOnline();
}
function updateOnline() {
  const busy = statusMap[activeId]?.state === "working";
  const el = $("chStatus");
  el.textContent = busy ? "● Trabalhando..." : "● Online";
  el.className = "online" + (busy ? " busy" : "");
}

// ---------- Mensagens ----------
function renderMessages() {
  const box = $("messages");
  box.innerHTML = "";
  const hist = histories[activeId] || [];
  if (!hist.length) {
    box.innerHTML = `<div class="empty-chat">Manda a primeira tarefa pro agente.</div>`;
    return;
  }
  const a = agent(activeId);
  for (const m of hist) box.appendChild(bubble(m, a));
  box.scrollTop = box.scrollHeight;
}

function bubble(m, a) {
  const row = document.createElement("div");
  row.className = "msg-row " + (m.role === "user" ? "user" : "agent");
  const msg = document.createElement("div");
  msg.className = "msg";
  if (m.file) {
    const tag = document.createElement("span");
    tag.className = "file-tag";
    tag.textContent = "📎 " + m.file;
    msg.appendChild(tag);
    msg.appendChild(document.createElement("br"));
  }
  msg.appendChild(document.createTextNode(m.content || ""));

  if (m.role === "user") {
    row.appendChild(msg);
  } else {
    const img = document.createElement("img");
    img.src = a ? a.avatar : "";
    row.appendChild(img);
    row.appendChild(msg);
    // botão de ouvir a resposta (text-to-speech)
    const spk = document.createElement("button");
    spk.className = "btn-speak"; spk.title = "Ouvir resposta"; spk.textContent = "🔊";
    spk.onclick = () => speak(msg.textContent, spk);
    row.appendChild(spk);
  }
  return row;
}

// ---------- Envio ----------
$("composer").addEventListener("submit", async e => {
  e.preventDefault();
  const text = $("input").value.trim();
  if ((!text && !attachedFile) || !activeId) return;
  const a = agent(activeId);
  const hist = histories[activeId];

  const userMsg = { role: "user", content: text, file: attachedFile?.nome || null };
  const filePath = attachedFile?.caminho || null;
  hist.push(userMsg);
  saveHistories();
  attachedFile = null; hide("attachBar");
  $("input").value = "";
  renderMessages();

  $("sendBtn").disabled = true;
  statusMap[a.id] = { state: "working", task: text.slice(0, 70) };
  renderSidebar(); updateOnline(); renderOffice();

  const box = $("messages");
  const liveMsg = { role: "assistant", content: "" };
  const row = bubble(liveMsg, a);
  row.querySelector(".msg").classList.add("streaming");
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
  const liveEl = row.querySelector(".msg");

  let full = "";
  const append = t => {
    full += t;
    liveEl.childNodes[liveEl.childNodes.length - 1].nodeType === 3
      ? (liveEl.lastChild.nodeValue += t)
      : liveEl.appendChild(document.createTextNode(t));
    box.scrollTop = box.scrollHeight;
  };
  // garante um nó de texto pra append
  if (!liveEl.lastChild || liveEl.lastChild.nodeType !== 3) liveEl.appendChild(document.createTextNode(""));

  try {
    if (a.id === "gestor") {
      // -------- Gestor: cérebro central (memória, competências, ferramentas) --------
      const resp = await fetch("/api/gestor/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ texto: text, ...(filePath && { anexoLocal: userMsg.file }) })
      });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || "Erro " + resp.status);
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop();
        for (const p of parts) {
          if (!p.startsWith("data: ")) continue;
          try {
            const ev = JSON.parse(p.slice(6));
            if(ev.type==="done"&&ev.ferramentas?.some(f=>f.nome==="especialista"))window.dispatchEvent(new Event("jays-perfis"));
            if (ev.type === "delta") append(ev.text);
            else if (ev.type === "state" && ev.state === "executando") statusMap[a.id] = { state: "working", task: "executando: " + ev.info };
            else if (ev.type === "error") append("\n⚠ " + ev.error);
          } catch {}
        }
      }
    } else if (a.engine === "claude-cli") {
      // -------- Motor Claude Code (Analista de Vídeo) --------
      const resp = await fetch("/api/task", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId: a.id, message: text, filePath })
      });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || "Erro " + resp.status);
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        append(dec.decode(value, { stream: true }));
      }
    } else {
      // -------- Motor proxy (chat direto) --------
      const msgs = hist.filter(m => m.content || m === userMsg).map(m => ({
        role: m.role === "user" ? "user" : "assistant",
        content: m.file && a.engine !== "local" ? `[arquivo anexado: ${m.file}]\n${m.content}` : m.content
      }));
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId: a.id, messages: msgs, ...(a.engine === "local" && filePath && { anexoLocal: userMsg.file }) })
      });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || "Erro " + resp.status);
      const reader = resp.body.getReader();
      const dec = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += dec.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const ev = JSON.parse(payload);
            const delta = ev?.delta?.text ?? "";
            if (delta) append(delta);
          } catch {}
        }
      }
    }
    liveMsg.content = full || "(sem resposta)";
    hist.push(liveMsg);
  } catch (err) {
    liveEl.classList.add("error");
    append("\n⚠ " + err.message);
    hist.push({ role: "assistant", content: "⚠ " + err.message });
  } finally {
    liveEl.classList.remove("streaming");
    saveHistories();
    statusMap[a.id] = { state: "idle", task: "" };
    renderSidebar(); updateOnline(); renderOffice();
    $("sendBtn").disabled = false;
  }
});

$("input").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composer").requestSubmit(); }
});

// ---------- Anexo (paperclip) ----------
$("btnAttach").onclick = () => $("fileInput").click();
$("fileInput").onchange = async () => {
  const f = $("fileInput").files[0];
  if (!f) return;
  $("attachName").textContent = "Enviando " + f.name + "...";
  show("attachBar");
  const fd = new FormData();
  fd.append("arquivo", f);
  try {
    const resp = await fetch("/api/upload/" + activeId, { method: "POST", body: fd });
    if (!resp.ok) throw new Error("falha no upload");
    attachedFile = await resp.json();
    $("attachName").textContent = "📎 " + attachedFile.nome;
  } catch (err) {
    $("attachName").textContent = "⚠ Erro no upload";
    attachedFile = null;
  }
  $("fileInput").value = "";
};
$("attachRemove").onclick = () => { attachedFile = null; hide("attachBar"); };

// ---------- Microfone (voz → texto) ----------
const windowsSemMicrofone = /^Win/i.test(navigator.userAgentData?.platform || navigator.platform);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (windowsSemMicrofone) {
  $("btnMic").disabled = true;
  $("btnMic").title = "Microfone desligado no Windows";
}
let rec = null, recording = false;
$("btnMic").onclick = () => {
  if (windowsSemMicrofone) return;
  if (!SR) { alert("Reconhecimento de voz não disponível nesse navegador. Usa o Chrome."); return; }
  if (recording) { rec.stop(); return; }
  rec = new SR();
  rec.lang = "pt-BR";
  rec.interimResults = true;
  rec.continuous = false;
  const base = $("input").value;
  rec.onresult = e => {
    let t = "";
    for (const r of e.results) t += r[0].transcript;
    $("input").value = (base ? base + " " : "") + t;
  };
  rec.onstart = () => { recording = true; $("btnMic").classList.add("rec"); };
  rec.onend = () => { recording = false; $("btnMic").classList.remove("rec"); };
  rec.onerror = () => { recording = false; $("btnMic").classList.remove("rec"); };
  rec.start();
};

// ---------- Alto-falante (texto → voz) ----------
let speakingBtn = null;
function speak(text, btn) {
  if (speechSynthesis.speaking) {
    speechSynthesis.cancel();
    if (speakingBtn === btn) { speakingBtn = null; return; }
  }
  const u = new SpeechSynthesisUtterance(text);
  // tenta achar voz PT; se o texto parecer japonês, usa JP
  const isJP = /[\u3040-\u30ff\u4e00-\u9faf]/.test(text);
  const voices = speechSynthesis.getVoices();
  u.voice = voices.find(v => v.lang.startsWith(isJP ? "ja" : "pt")) || null;
  u.lang = isJP ? "ja-JP" : "pt-BR";
  btn.classList.add("speaking");
  speakingBtn = btn;
  u.onend = () => { btn.classList.remove("speaking"); speakingBtn = null; };
  speechSynthesis.speak(u);
}
speechSynthesis.getVoices(); // força carregar vozes

// ---------- Drawer: perfil / novo agente ----------
function renderPromptsAgentes(visible) {
  const panel = $("promptsAgentes");
  panel.hidden = !visible;
  panel.replaceChildren();
  if (!visible) return;

  const title = document.createElement("h4");
  title.textContent = "Prompts dos agentes";
  panel.appendChild(title);

  const meta = document.createElement("details");
  const metaTitle = document.createElement("summary");
  const campo = document.createElement("textarea");
  const salvar = document.createElement("button");
  const status = document.createElement("p");
  metaTitle.textContent = "Prompt do Meta-agente";
  campo.setAttribute("aria-label", metaTitle.textContent);
  campo.rows = 8;
  campo.maxLength = 32000;
  campo.disabled = true;
  salvar.type = "button";
  salvar.textContent = "Salvar prompt do Meta-agente";
  salvar.disabled = true;
  status.setAttribute("role", "status");
  meta.append(metaTitle, campo, salvar, status);
  panel.appendChild(meta);

  let anterior;
  fetch("/api/gestor/prompt-meta")
    .then(resp => {
      if (!resp.ok) throw new Error();
      return resp.json();
    })
    .then(({ prompt }) => {
      anterior = prompt;
      campo.value = prompt;
      campo.disabled = salvar.disabled = false;
    })
    .catch(() => { status.textContent = "Não foi possível carregar o prompt."; });

  salvar.onclick = async () => {
    campo.disabled = salvar.disabled = true;
    status.textContent = "Salvando…";
    try {
      const prompt = campo.value.replace(/\n/g, anterior.includes("\r\n") ? "\r\n" : "\n");
      const resp = await fetch("/api/gestor/prompt-meta", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, anterior })
      });
      const dados = await resp.json();
      if (!resp.ok) throw new Error(dados.error || "Erro ao salvar.");
      anterior = dados.prompt;
      status.textContent = "Salvo. O novo prompt vale para o próximo pedido ao Meta-agente.";
    } catch (erro) {
      status.textContent = erro.message;
    } finally {
      campo.disabled = salvar.disabled = false;
    }
  };
  const sortedAgents = [...agents].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  for (const a of sortedAgents) {
    const details = document.createElement("details");
    const name = document.createElement("summary");
    const prompt = document.createElement("pre");
    name.textContent = a.nome;
    prompt.style.whiteSpace = "pre-wrap";
    prompt.style.overflowWrap = "anywhere";
    prompt.textContent = a.systemPrompt?.trim() ? a.systemPrompt : "Sem prompt cadastrado.";
    details.append(name, prompt);
    panel.appendChild(details);
  }
}

$("gestorPerfilAbrir").onclick = () => openDrawer("edit", "gestor");

function openDrawer(mode, id) {
  renderPromptsAgentes(mode === "edit" && id === "gestor");
  const local=mode==='edit'&&agent(id)?.engine==='local';
  for(const key of ['fNome','fFuncao','fSkills','fEngine','fPrompt','fotoInput','btnSave'])$(key).disabled=local;
  drawerMode = mode; drawerAgentId = id || null; fotoFile = null;
  $("saveStatus").textContent = "";
  if (mode === "edit") {
    const a = agent(id);
    if (!a) return;
    $("drawerTitle").textContent = "Perfil · " + a.nome;
    $("fAvatar").src = a.avatar;
    $("fNome").value = a.nome;
    $("fFuncao").value = a.funcao || "";
    $("fSkills").value = (a.skills || []).join(", ");
    $("fEngine").value = a.engine || "proxy";
    $("fPrompt").value = a.systemPrompt || "";
    $("btnDelete").hidden = local || (a.id === "gestor");
    if(local)$("saveStatus").textContent="Para revisar, diga ao Gestor: Melhore o agente "+a.nome+", seguido da alteração.";
  } else {
    $("drawerTitle").textContent = "Adicionar Agente";
    $("fAvatar").src = "/avatars/agente2.jpg";
    $("fNome").value = ""; $("fFuncao").value = "";
    $("fSkills").value = ""; $("fPrompt").value = "";
    $("fEngine").value = "proxy";
    $("btnDelete").hidden = true;
  }
  show("drawer");
  show("drawerBackdrop");
}
function closeDrawer() {
  hide("drawer");
  hide("drawerBackdrop");
  drawerMode = null; drawerAgentId = null; fotoFile = null;
}
$("drawerClose").onclick = closeDrawer;
$("drawerBackdrop").onclick = closeDrawer;
document.addEventListener("keydown", e => {
  if (e.key === "Escape") { closeDrawer(); hide("filesModal"); }
});
$("btnAdd").onclick = () => { openDrawer("new"); closeSidebarMobile(); };

// foto do agente
$("btnFoto").onclick = () => $("fotoInput").click();
$("fotoInput").onchange = () => {
  const f = $("fotoInput").files[0];
  if (!f) return;
  fotoFile = f;
  $("fAvatar").src = URL.createObjectURL(f);
};

// salvar (criar ou editar)
$("btnSave").onclick = async () => {
  const nome = $("fNome").value.trim();
  if (!nome) { $("saveStatus").textContent = "Nome não pode ficar vazio"; return; }
  const fd = new FormData();
  fd.append("nome", nome);
  fd.append("funcao", $("fFuncao").value.trim());
  fd.append("skills", $("fSkills").value);
  fd.append("engine", $("fEngine").value);
  fd.append("systemPrompt", $("fPrompt").value);
  if (fotoFile) fd.append("foto", fotoFile);

  $("saveStatus").textContent = "Salvando...";
  const url = drawerMode === "new" ? "/api/agents" : "/api/agents/" + drawerAgentId;
  const method = drawerMode === "new" ? "POST" : "PUT";
  try {
    const resp = await fetch(url, { method, body: fd });
    if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || "Erro " + resp.status);
    const saved = await resp.json();
    if (drawerMode === "new") {
      agents.push(saved);
      histories[saved.id] = [];
      activeId = saved.id;
    } else {
      const idx = agents.findIndex(x => x.id === saved.id);
      agents[idx] = saved;
    }
    renderSidebar(); renderSelect(); renderChatHeader(); renderOffice();
    $("saveStatus").textContent = "Salvo ✓";
    setTimeout(closeDrawer, 450);
  } catch (err) {
    $("saveStatus").textContent = "⚠ " + err.message;
  }
};

// excluir agente
$("btnDelete").onclick = async () => {
  if (!drawerAgentId || !confirm("Excluir esse agente?")) return;
  const resp = await fetch("/api/agents/" + drawerAgentId, { method: "DELETE" });
  if (resp.ok) {
    agents = agents.filter(a => a.id !== drawerAgentId);
    if (activeId === drawerAgentId) activeId = agents[0]?.id || null;
    renderSidebar(); renderSelect(); renderChatHeader(); renderMessages(); renderOffice();
    closeDrawer();
  } else {
    $("saveStatus").textContent = "Erro ao excluir";
  }
};

// ---------- Histórico de arquivos ----------
$("btnFiles").onclick = async () => {
  const a = agent(activeId);
  $("filesTitle").textContent = a.id === "gestor"
    ? "Arquivos de toda a equipe"
    : "Arquivos · " + a.nome;
  $("filesList").innerHTML = `<div class="files-empty">Carregando...</div>`;
  show("filesModal");
  const files = await (await fetch("/api/files/" + a.id)).json();
  const list = $("filesList");
  list.innerHTML = "";
  if (!files.length) {
    list.innerHTML = `<div class="files-empty">Nenhum arquivo ainda. Arquivos enviados ou gerados pelo agente aparecem aqui.</div>`;
    return;
  }
  for (const f of files) {
    const who = agent(f.agentId)?.nome || f.agentId;
    const kb = (f.tamanho / 1024).toFixed(0);
    const row = document.createElement("div");
    row.className = "file-row";
    row.innerHTML = `
      <span class="f-name" title="${f.nome}">${f.nome}</span>
      <span class="f-meta">${who} · ${kb} KB</span>
      <a href="/api/download?f=${encodeURIComponent(f.rel)}" download>⬇ baixar</a>`;
    list.appendChild(row);
  }
};
$("filesClose").onclick = () => hide("filesModal");
$("filesModal").addEventListener("click", e => {
  if (e.target === $("filesModal")) hide("filesModal");
});

// ---------- Escritório ----------
function renderOffice() {
  const st = $("stations");
  st.innerHTML = "";
  const act = $("activityCards");
  act.innerHTML = "";
  for (const a of agents) {
    const s = statusMap[a.id] || { state: "idle", task: "" };
    const working = s.state === "working";

    const card = document.createElement("div");
    card.className = "station" + (working ? " working" : "");
    card.innerHTML = `
      <span class="st-monitor"></span>
      <img src="${a.avatar}" alt="" />
      <div class="st-name">${a.nome}</div>
      <div class="st-role">${a.funcao || ""}</div>
      <div class="st-desk"></div>`;
    card.onclick = () => openDrawer("edit", a.id);
    st.appendChild(card);

    const ac = document.createElement("div");
    ac.className = "act-card" + (working ? " working" : "");
    ac.innerHTML = `
      <div class="act-name"><span class="ac-dot ${working ? "busy" : ""}"></span>${a.nome}</div>
      <div class="act-task">${working ? "▶ " + (s.task || "executando tarefa...") : "aguardando tarefa"}</div>`;
    act.appendChild(ac);
  }
}

// status em tempo real (polling)
async function pollStatus() {
  try {
    const server = await (await fetch("/api/status")).json();
    // merge: mantém "working" local (envio em andamento) e pega o resto do servidor
    for (const id of Object.keys(server)) {
      if (statusMap[id]?.state === "working" && server[id].state === "idle") continue;
      statusMap[id] = server[id];
    }
    renderSidebar(); updateOnline(); renderOffice();
  } catch {}
}

// ---------- Tabs / mobile ----------
function switchView(view) {
  document.querySelectorAll(".tab").forEach(t =>
    t.classList.toggle("active", t.dataset.view === view));
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  $("view-" + view).classList.add("active");
}
document.querySelectorAll(".tab").forEach(t => (t.onclick = () => switchView(t.dataset.view)));

$("hamburger").onclick = () => {
  $("sidebar").classList.add("open");
  show("sideBackdrop");
};
function closeSidebarMobile() {
  $("sidebar").classList.remove("open");
  hide("sideBackdrop");
}
$("sideBackdrop").onclick = closeSidebarMobile;


// Gestor local: conversa, agentes e evidências dos testes.
(() => {
  const el = id => document.getElementById(id);
  const dialogo = el('metaJanela');
  const pedido = el('metaPedido');
  const lista = el('metaLista');
  const estado = el('metaResultado');
  const conversa = el('metaConversa');
  const historico = el('metaHistorico');
  let controlador, perfis = [];

  const node = (tag, texto = '', classe) => {
    const elemento = document.createElement(tag);
    elemento.textContent = texto;
    if (classe) elemento.className = classe;
    return elemento;
  };
  const botao = (texto, acao) => {
    const b = node('button', texto);
    b.type = 'button';
    b.onclick = () => Promise.resolve().then(acao).catch(e => { estado.textContent = e.message; });
    return b;
  };

  async function carregar() {
    const resposta = await fetch('/api/gestor/meta', { cache: 'no-store' });
    if (!resposta.ok) throw Error('Não foi possível carregar os agentes. Confira a conexão com o Jays.');
    perfis = await resposta.json();
    desenhar();
  }

  function desenhar() {
    lista.replaceChildren();
    const visiveis = historico.checked ? perfis : perfis.filter(p => p.ativo);
    if (!visiveis.length) lista.append(node('p', 'Descreva acima a tarefa do primeiro agente.', 'resumo'));
    for (const p of visiveis) {
      const artigo = node('article');
      artigo.dataset.perfil = p.perfil;
      const titulo = node('h3', p.nome + ' · v' + p.versao);
      titulo.append(node('small', p.ativo ? 'Ativo' : 'Anterior', p.ativo ? 'ativa' : ''));
      artigo.append(titulo, node('p', p.objetivo));
      if (p.passos) artigo.append(node('p', p.passos.map(x => x.nome + ' v' + x.versao).join(' → '), 'resumo'));
      const botoes = node('div', '', 'meta-botoes');
      if (p.ativo) {
        botoes.append(botao('Abrir chat', async () => {
          await atualizarEspecialistas();
          dialogo.close();
          document.querySelector('[data-view="chat"]').click();
          el('agentSelect').value = p.perfil;
          el('agentSelect').dispatchEvent(new Event('change'));
          el('input').focus();
        }), botao('Testar', () => enviar({ texto: 'Teste o agente ' + p.nome })));
        if (p.ultimo) botoes.append(botao('Corrigir último resultado', () => correcao(p, artigo)));
        artigo.append(botoes);
      }
      if (p.resultados.length) {
        const aprovados = p.resultados.filter(t => t.ok).length;
        const details = node('details');
        details.append(node('summary', aprovados + '/' + p.resultados.length + ' testes passaram'));
        const tabela = node('table');
        const cabecalho = node('tr');
        for (const label of ['Entrada', 'Esperado', ...(p.anterior ? ['Antes'] : []), 'Obtido']) cabecalho.append(node('th', label));
        tabela.append(cabecalho);
        for (const [i, t] of p.resultados.entries()) {
          const linha = node('tr');
          const entrada = node('td', t.entrada);
          if (p.fontes?.[i]) entrada.append(node('small', ' · ' + p.fontes[i]));
          linha.append(entrada, node('td', t.esperado ?? ''));
          if (p.anterior) {
            const anterior = p.anterior.find(r => r.entrada === t.entrada);
            linha.append(node('td', anterior?.resposta ?? anterior?.erro ?? '—', anterior && !anterior.ok ? 'falha' : ''));
          }
          linha.append(node('td', t.resposta ?? t.erro ?? '—', t.ok ? 'ativa' : 'falha'));
          tabela.append(linha);
        }
        details.append(tabela);
        if (p.tentativas) details.append(node('p', 'Tentativas de implementação • ' + p.tentativas, 'resumo'));
        if (p.licao) details.append(node('p', p.licao, 'resumo'));
        if (p.corrigiuUso) details.append(node('p', 'Execução corrigida • ' + p.corrigiuUso, 'resumo'));
        artigo.append(details);
      }
      if (p.hash || p.id) {
        const detalhes = node('details');
        detalhes.append(node('summary', p.codigo ? 'Ver código e identificação' : 'Ver identificação'));
        if (p.codigo) detalhes.append(node('pre', p.codigo), node('p', 'SHA-256 • ' + p.hash, 'resumo'));
        detalhes.append(node('p', 'Execução • ' + p.id, 'resumo'));
        artigo.append(detalhes);
      }
      lista.append(artigo);
    }
  }

  async function correcao(perfil, artigo) {
    artigo.querySelector('.meta-correcao')?.remove();
    const uso = await fetch('/api/gestor/meta/uso/' + encodeURIComponent(perfil.perfil) + '/' + encodeURIComponent(perfil.ultimo.id));
    if (!uso.ok) throw Error('Execute o agente de novo para recuperar o último resultado.');
    const dados = await uso.json();
    const form = node('form', '', 'meta-correcao');
    const campo = node('textarea');
    campo.rows = 2;
    campo.id = 'corrigir-' + dados.id;
    campo.required = true;
    campo.maxLength = 6000;
    const label = node('label', 'O que o agente deveria ter devolvido?');
    label.htmlFor = campo.id;
    form.append(node('small', 'Entrada da execução'), node('pre', dados.entrada), node('small', 'Resposta obtida'),
      node('pre', dados.resposta ?? dados.erro), label, campo,
      botao('Corrigir e testar', async () => {
        if (!campo.reportValidity()) return;
        await enviar({ correcao: { perfil: perfil.perfil, uso: dados.id, esperado: campo.value } }, 'Corrija a execução de ' + perfil.nome + ' para retornar ' + campo.value);
      }));
    form.onsubmit = e => e.preventDefault();
    artigo.append(form);
    campo.focus();
  }

  function mensagem(texto, classe) {
    const p = node('p', texto, classe);
    conversa.append(p);
    while (conversa.childElementCount > 20) conversa.firstChild.remove();
    conversa.scrollTop = conversa.scrollHeight;
    return p;
  }

  async function enviar(dados, exibicao = dados.texto) {
    if (controlador || (!dados.texto && !dados.correcao)) return;
    const ctl = new AbortController();
    controlador = ctl;
    el('metaEnviar').disabled = true;
    el('metaParar').hidden = false;
    estado.textContent = 'Preparando…';
    mensagem(exibicao, 'pedido');
    let resposta, concluido = false, resto = '';
    try {
      const r = await fetch('/api/gestor/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...dados, modo: 'meta' }), signal: ctl.signal
      });
      if (!r.ok) throw Error((await r.json().catch(() => ({}))).error || 'Falha de conexão ' + r.status);
      const reader = r.body.getReader(), decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const eventos = (resto + decoder.decode(value, { stream: true })).split('\n\n');
        resto = eventos.pop();
        for (const evento of eventos) {
          if (!evento.startsWith('data: ')) continue;
          const ev = JSON.parse(evento.slice(6));
          if (ev.type === 'error') throw Error(ev.error);
          if (ev.type === 'state') estado.textContent = (ev.info || ev.state) + '…';
          if (ev.type === 'delta') {
            resposta ||= mensagem('');
            resposta.textContent += ev.text;
            conversa.scrollTop = conversa.scrollHeight;
          } else if (ev.type === 'done') {
            concluido = true;
            resposta ||= mensagem('');
            resposta.textContent = ev.texto || resposta.textContent;
          }
        }
      }
      if (!concluido) throw Error('A conexão caiu. Veja a versão ativa antes de repetir.');
      estado.textContent = '';
      await Promise.all([carregar(), atualizarEspecialistas()]);
    } catch (erro) {
      estado.textContent = ctl.signal.aborted ? 'Pedido interrompido. Confira a versão ativa.' : erro.message;
      if (ctl.signal.aborted) await carregar().catch(() => {});
    } finally {
      controlador = undefined;
      el('metaEnviar').disabled = false;
      el('metaParar').hidden = true;
    }
  }

  el('metaAbrir').onclick = () => {
    dialogo.showModal();
    carregar().catch(e => { estado.textContent = e.message; });
  };
  el('metaFechar').onclick = () => dialogo.close();
  el('metaParar').onclick = () => controlador?.abort();
  historico.onchange = desenhar;
  el('metaEnviar').onclick = () => {
    const texto = pedido.value.trim();
    if (!texto || controlador) return;
    pedido.value = '';
    enviar({ texto });
  };
  pedido.onkeydown = ev => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) el('metaEnviar').click();
  };
})();

// Tarefas locais do Gestor continuam mesmo quando a janela é fechada.
(() => {
  const el = id => document.getElementById(id);
  const caixa = el('metaTarefas'), campo = el('metaPedido'), seletor = el('metaAnexo');
  const status = el('metaResultado'), janela = el('metaJanela');
  const estados = {
    fila: 'Na fila', planejando: 'Planejando', executando: 'Executando', validando: 'Conferindo a entrega',
    concluida: 'Concluída', falha: 'Falhou', cancelada: 'Cancelada', interrompida: 'Interrompida'
  };
  const ativo = s => ['fila','planejando','executando','validando'].includes(s);
  let anexo, repeticao, relogio, assinatura, desenhando;
  const nodo = (tag, txt) => {
    const e = document.createElement(tag);
    if (txt) e.textContent = txt;
    return e;
  };
  async function pedir(rota, opcoes) {
    const r = await fetch(rota, opcoes);
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw Error(dados.error || 'O Jays não respondeu à tarefa.');
    return dados;
  }
  function botao(nome, fn) {
    const b = nodo('button', nome);
    b.type = 'button';
    b.onclick = () => Promise.resolve().then(fn).catch(e => { status.textContent = e.message; });
    return b;
  }
  function desenhar(tarefas) {
    const nova = JSON.stringify(tarefas);
    if (nova === assinatura) return;
    assinatura = nova;
    const abertos = new Set([...caixa.querySelectorAll('details[open]')].map(x => x.dataset.id));
    caixa.replaceChildren();
    if (!tarefas.length) return;
    const grupo = nodo('div');
    grupo.className = 'meta-agentes';
    grupo.append(nodo('h3','Tarefas'));
    caixa.append(grupo);
    for (const t of tarefas.slice(0,6)) {
      const a = nodo('article');
      a.className = 'meta-tarefa';
      a.dataset.tarefa = t.id;
      a.append(nodo('h4',t.objetivo));
      const situacao = nodo('p',estados[t.estado] || t.estado);
      if (t.estado === 'concluida') situacao.className = 'me-resultado';
      a.append(situacao);
      if (t.reutilizada) a.append(nodo('small','Reutilizou uma rotina já conferida.'));
      if (t.etapas.length || t.estado === 'concluida') {
        const detalhes = nodo('details');
        detalhes.dataset.id = t.id;
        detalhes.open = abertos.has(t.id);
        const ol = nodo('ol');
        for (const e of t.etapas) ol.append(nodo('li',e.nome + ' · ' + e.detalhe));
        detalhes.append(nodo('summary','Ver etapas executadas'),ol);
        if (t.sha256) detalhes.append(nodo('small','SHA-256 ' + t.sha256));
        a.append(detalhes);
      }
      if (t.erro) a.append(nodo('p',t.erro));
      if (t.resumo) a.append(nodo('p',t.resumo));
      if (t.previa && t.previa !== t.resumo) a.append(nodo('pre',t.previa));
      const botoes = nodo('div');
      botoes.className = 'meta-botoes';
      if (t.arquivo) {
        const l = nodo('a','Baixar ' + t.arquivo);
        l.href = '/api/gestor/missoes/' + encodeURIComponent(t.id) + '/arquivo';
        l.download = t.arquivo;
        botoes.append(l, botao('Repetir com outros dados',() => {
          repeticao = t;
          campo.value = t.objetivo;
          status.textContent = 'Anexe o novo arquivo ou cole os dados depois de uma linha “Dados:”.';
          campo.focus();
        }));
      }
      if (ativo(t.estado)) botoes.append(botao('Cancelar tarefa', async () => {
        await pedir('/api/gestor/missoes/' + encodeURIComponent(t.id) + '/cancelar',{ method:'POST' });
        await atualizar();
      }));
      a.append(botoes);
      caixa.append(a);
    }
  }

  async function atualizar() {
    if (desenhando) return;
    desenhando = true;
    clearTimeout(relogio);
    try {
      const tarefas = await pedir('/api/gestor/missoes',{ cache:'no-store' });
      desenhar(tarefas);
      if (janela.open && tarefas.some(t => ativo(t.estado))) relogio = setTimeout(() => atualizar().catch(() => {}), 1100);
    } finally {
      desenhando = false;
    }
  }
  el('metaAbrir').addEventListener('click', () => atualizar().catch(e => { status.textContent = e.message; }));
  janela.addEventListener('close',() => clearTimeout(relogio));
  el('metaAnexar').onclick = () => seletor.click();
  seletor.onchange = () => {
    anexo = seletor.files[0];
    el('metaAnexoNome').textContent = anexo ? anexo.name : '';
  };

  el('metaExecutar').onclick = async () => {
    const objetivo = campo.value.trim();
    if (!objetivo) { campo.focus(); return; }
    const b = el('metaExecutar');
    b.disabled = true;
    status.textContent = 'Enviando a tarefa…';
    try {
      let anexoLocal;
      if (anexo) {
        if (anexo.size > 1024 * 1024) throw Error('Anexe um arquivo de até 1 MB.');
        const fd = new FormData();
        fd.append('arquivo', anexo);
        anexoLocal = (await pedir('/api/upload/gestor',{ method:'POST', body:fd })).nome;
      }
      const mesma = repeticao?.objetivo && (objetivo === repeticao.objetivo || objetivo.startsWith(repeticao.objetivo + '\n'));
      const m = await pedir('/api/gestor/missoes',{
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({ objetivo, anexoLocal, ...(mesma && anexoLocal ? { anterior:repeticao.id } : {}) })
      });
      campo.value = '';
      seletor.value = '';
      anexo = repeticao = undefined;
      el('metaAnexoNome').textContent = '';
      status.textContent = 'Tarefa recebida.';
      await atualizar();
      caixa.querySelector('[data-tarefa="' + CSS.escape(m.id) + '"]')?.scrollIntoView({ block:'nearest' });
    } catch (e) {
      status.textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
})();
