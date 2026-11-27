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
async function boot() {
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
        body: JSON.stringify({ texto: filePath ? `${text}\n[arquivo anexado no PC: ${filePath}]` : text })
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
      const msgs = hist.filter(m => m.content).map(m => ({
        role: m.role === "user" ? "user" : "assistant",
        content: m.file ? `[arquivo anexado: ${m.file}]\n${m.content}` : m.content
      }));
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId: a.id, messages: msgs })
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
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, recording = false;
$("btnMic").onclick = () => {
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
function openDrawer(mode, id) {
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
    $("btnDelete").hidden = (a.id === "gestor");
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
