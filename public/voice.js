// ============================================================
// Jay's Co. — conversa contínua por voz com o Gestor (START / STOP)
// - Microfone sempre aberto durante a sessão (sem apertar a cada pergunta)
// - Detecção de início/fim de fala e transcrição no PC (VAD + ASR)
// - Respostas faladas por frase; interrupção natural (barge-in)
// - Reconexão automática; STOP encerra a voz mas NÃO cancela tarefas
// ============================================================
(() => {
  const $ = id => document.getElementById(id);
  const ESTADOS = {
    preparando: "Preparando a voz…", ouvindo: "<b>Ouvindo</b>", processando: "<b>Processando</b>…", falando: "<b>Falando</b> — pode interromper",
    executando: "<b>Executando tarefa</b>…", autorizacao: "<b>Aguardando autorização</b>", reconectando: "<b>Reconectando</b>…", parado: "&nbsp;",
  };
  let ws = null, ctx = null, stream = null, node = null, src = null, gain = null, saida = null, player = null;
  // iPhone/iPad: o Safari toca Web Audio pelo alto-falante do ouvido (ou mudo no modo silencioso).
  // Passar a voz por um <audio> faz o iOS usar o alto-falante e ignorar a chave de silencioso.
  const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let ativo = false, estado = "parado", tentativas = 0, wakeLock = null;
  let stopEpoch = 0, epochAtual = 0, proximoTempo = 0, fontes = new Set(), fimTimer = null;
  let botTexto = "", lastPing = 0;

  // ---------- Estado visual ----------
  function setEstado(s, info) {
    estado = s;
    const orb = $("btnStart");
    orb.className = "orb" + (ativo ? " on st-" + s : "");
    $("orbLabel").textContent = ativo ? "STOP" : "START";
    let txt = ESTADOS[s] || s;
    if (s === "executando" && info) txt += ` <span style="opacity:.6">(${String(info).replace(/_/g, " ")})</span>`;
    $("voiceState").innerHTML = ativo ? txt : "&nbsp;";
  }

  // ---------- Áudio de saída ----------
  function tocar(buf) {
    const dv = new DataView(buf);
    const epoch = dv.getUint32(0, true), sr = dv.getUint32(4, true);
    if (epoch <= stopEpoch) return; // resposta interrompida: descarta
    epochAtual = epoch;
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    if (player && player.paused) player.play().catch(() => {});
    const pcm = new Int16Array(buf, 8);
    const ab = ctx.createBuffer(1, pcm.length, sr);
    const ch = ab.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const s = ctx.createBufferSource();
    s.buffer = ab; s.connect(gain);
    const t = Math.max(ctx.currentTime + 0.03, proximoTempo);
    s.start(t);
    proximoTempo = t + ab.duration;
    fontes.add(s);
    clearTimeout(fimTimer);
    s.onended = () => {
      fontes.delete(s);
      if (!fontes.size) fimTimer = setTimeout(() => { if (!fontes.size) enviar({ type: "playback_end", epoch: epochAtual }); }, 120);
    };
  }
  function pararAudio(epoch) {
    stopEpoch = Math.max(stopEpoch, epoch || epochAtual);
    for (const s of fontes) try { s.stop(); } catch {}
    fontes.clear(); proximoTempo = 0;
    if (gain) gain.gain.value = 1;
  }

  function enviar(o) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); } catch {} }

  // ---------- Conexão ----------
  function conectar() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws/voz`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { tentativas = 0; enviar({ type: "start" }); };
    ws.onmessage = ev => {
      if (typeof ev.data !== "string") return tocar(ev.data);
      const m = JSON.parse(ev.data);
      switch (m.type) {
        case "state": setEstado(m.state, m.info); break;
        case "ready": $("homeSub").textContent = "Pode falar. Estou ouvindo."; break;
        case "partial": mostrarUser(m.text, true); break;
        case "user": mostrarUser(m.text, false); botTexto = ""; mostrarBot(""); $("liveSkills").textContent = ""; break;
        case "assistant_delta": botTexto += m.text; mostrarBot(botTexto); break;
        case "assistant_done": if (m.text && !botTexto) mostrarBot(m.text); break;
        case "skills": $("liveSkills").textContent = "Competências: " + m.skills.join(" · "); break;
        case "duck": if (gain) gain.gain.setTargetAtTime(0.25, ctx.currentTime, 0.03); break;
        case "unduck": if (gain) gain.gain.setTargetAtTime(1, ctx.currentTime, 0.05); break;
        case "stop_audio": pararAudio(m.epoch - 1 >= 0 ? m.epoch - 1 : 0); stopEpoch = Math.max(stopEpoch, m.epoch - 1); break;
        case "notice": botTexto = m.text; mostrarBot(m.text); break;
        case "approval": window.JaysPainel?.refreshApprovals(); break;
        case "metrics": $("homeMetrics").textContent = `latência: fala→1º áudio ${m.primeiroAudio} ms · ASR ${m.asrMs} ms · 1º texto ${m.primeiroTexto ?? "-"} ms`; break;
        case "taken": $("homeSub").textContent = "A conversa foi aberta em outro aparelho."; parar(true); break;
        case "error": $("homeSub").textContent = "⚠ " + m.error; break;
        case "pong": $("homeMetrics").dataset.rtt = Date.now() - m.t; break;
      }
    };
    ws.onclose = ev => {
      ws = null;
      if (!ativo || ev.code === 4001) return;
      setEstado("reconectando");
      const espera = Math.min(10000, 800 * Math.pow(1.6, tentativas++));
      setTimeout(() => { if (ativo) conectar(); }, espera);
    };
    ws.onerror = () => {};
  }

  function mostrarUser(t, parcial) { const el = $("liveUser"); el.textContent = t; el.classList.toggle("partial", parcial); el.classList.toggle("show", !!t); }
  function mostrarBot(t) { const el = $("liveBot"); el.textContent = t; el.classList.toggle("show", !!t); el.scrollTop = el.scrollHeight; }

  // ---------- START ----------
  async function iniciar() {
    if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
      $("homeSub").textContent = "⚠ O microfone exige HTTPS. Abra pelo endereço https do Tailscale.";
      return;
    }
    ativo = true; setEstado("preparando");
    $("homeSub").textContent = "Conectando ao Gestor…";
    try {
      if (navigator.audioSession) try { navigator.audioSession.type = "play-and-record"; } catch {}
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (IOS) {
        saida = ctx.createMediaStreamDestination();
        player = new Audio(); player.setAttribute("playsinline", ""); player.autoplay = true;
        player.srcObject = saida.stream; player.play().catch(() => {});
      }
      const retomada = ctx.resume();
      ctx.onstatechange = () => { if (ativo && ctx && ctx.state !== "running" && ctx.state !== "closed") ctx.resume().catch(() => {}); };
      await retomada;
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      // no iOS, abrir o microfone pode suspender o áudio: retoma de novo
      try { await ctx.resume(); } catch {}
      if (player) player.play().catch(() => {});
      await ctx.audioWorklet.addModule("/mic-worklet.js?v=1");
      src = ctx.createMediaStreamSource(stream);
      node = new AudioWorkletNode(ctx, "mic-processor");
      node.port.onmessage = e => {
        if (e.data instanceof ArrayBuffer) { if (ws && ws.readyState === 1) ws.send(e.data); }
        else if (e.data.level !== undefined) $("btnStart").style.setProperty("--lvl", (1 + Math.min(0.08, e.data.level * 0.25)).toFixed(3));
      };
      src.connect(node);
      // o worklet precisa estar ligado a um destino para processar; volume zero
      const mudo = ctx.createGain(); mudo.gain.value = 0; node.connect(mudo).connect(ctx.destination);
      gain = ctx.createGain(); gain.connect(saida || ctx.destination);
      try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
      conectar();
      $("btnStart").classList.add("level");
    } catch (e) {
      ativo = false; setEstado("parado");
      $("homeSub").textContent = e.name === "NotAllowedError" ? "⚠ Permita o uso do microfone para conversar." : "⚠ " + e.message;
      limpar();
    }
  }

  function limpar() {
    try { node?.disconnect(); src?.disconnect(); } catch {}
    try { stream?.getTracks().forEach(t => t.stop()); } catch {}
    try { if (player) { player.pause(); player.srcObject = null; } } catch {}
    try { ctx?.close(); } catch {}
    try { wakeLock?.release(); } catch {}
    node = src = stream = ctx = gain = wakeLock = saida = player = null;
    fontes.clear();
  }

  // ---------- STOP: encerra a voz; tarefas continuam no PC ----------
  function parar(silencioso) {
    ativo = false;
    try { ws?.close(1000, "stop"); } catch {}
    ws = null;
    limpar();
    setEstado("parado");
    $("btnStart").classList.remove("level");
    if (!silencioso) $("homeSub").textContent = "Conversa encerrada. As tarefas autorizadas continuam no computador.";
  }

  $("btnStart").addEventListener("click", () => (ativo ? parar() : iniciar()));
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible" && ativo) {
      try { await ctx?.resume(); } catch {}
      try { await player?.play(); } catch {}
      if (!wakeLock) try { wakeLock = await navigator.wakeLock?.request("screen"); } catch {}
      if (!ws) conectar();
    }
  });
  setInterval(() => { if (ws && ws.readyState === 1) enviar({ type: "ping", t: Date.now() }); }, 10000);

  // texto digitado: durante a voz vai pela sessão; fora dela, pelo chat do Gestor
  $("homeText").addEventListener("submit", async e => {
    e.preventDefault();
    const t = $("homeInput").value.trim();
    if (!t) return;
    $("homeInput").value = "";
    if (ativo && ws?.readyState === 1) { enviar({ type: "text", text: t }); return; }
    mostrarUser(t, false); botTexto = ""; mostrarBot("…");
    const r = await fetch("/api/gestor/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ texto: t }) });
    const dec = new TextDecoder(); let buf = ""; botTexto = "";
    for await (const ch of r.body) {
      buf += dec.decode(ch, { stream: true });
      const parts = buf.split("\n\n"); buf = parts.pop();
      for (const p of parts) {
        if (!p.startsWith("data: ")) continue;
        const ev = JSON.parse(p.slice(6));
        if (ev.type === "delta") { botTexto += ev.text; mostrarBot(botTexto); }
        else if (ev.type === "error") mostrarBot("⚠ " + ev.error);
      }
    }
  });

  window.JaysVoz = { ativo: () => ativo, parar };
})();
