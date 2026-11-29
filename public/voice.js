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
    // Reamostra aqui (sinc) para a taxa do AudioContext: o Chrome/Edge converte 22 050→48 000 Hz por
    // interpolação linear, que cria artefatos agudos (~-34 dB acima de 12 kHz) — o "chiado" do Piper.
    const ch = reamostrar(pcm, sr, ctx.sampleRate);
    suavizarBordas(ch, ctx.sampleRate);
    const ab = ctx.createBuffer(1, ch.length, ctx.sampleRate);
    ab.getChannelData(0).set(ch);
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
  // ---------- Reamostragem de alta qualidade (sinc janelado Blackman, polifásico) ----------
  const filtros = new Map();
  const mdc = (a, b) => (b ? mdc(b, a % b) : a);
  function reamostrar(pcm, de, para) {
    const n0 = pcm.length;
    if (de === para) { const o = new Float32Array(n0); for (let i = 0; i < n0; i++) o[i] = pcm[i] / 32768; return o; }
    const g = mdc(de, para), L = para / g, M = de / g; // saída i ↔ entrada i*M/L
    const Z = 24, fc = 0.94 * Math.min(1, para / de); // corte logo abaixo do Nyquist menor
    let tab = filtros.get(de + ":" + para);
    if (!tab) {
      tab = new Float32Array(L * 2 * Z);
      for (let ph = 0; ph < L; ph++) {
        const frac = ph / L;
        for (let t = 0; t < 2 * Z; t++) {
          const d = frac - (t - Z + 1); // distância (em amostras de entrada) até o tap
          const x = Math.PI * fc * d;
          const sinc = d === 0 ? 1 : Math.sin(x) / x;
          const w = Math.abs(d) >= Z ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * d / Z) + 0.08 * Math.cos(2 * Math.PI * d / Z);
          tab[ph * 2 * Z + t] = fc * sinc * w / 32768;
        }
      }
      filtros.set(de + ":" + para, tab);
    }
    const n = Math.floor(n0 * L / M), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const pos = i * M, k = Math.floor(pos / L), ph = pos - k * L, base = ph * 2 * Z;
      let acc = 0;
      for (let t = 0, j = k - Z + 1; t < 2 * Z; t++, j++) if (j >= 0 && j < n0) acc += pcm[j] * tab[base + t];
      out[i] = acc;
    }
    return out;
  }
  // rampa de 3 ms no início e no fim de cada frase: evita estalos entre trechos
  function suavizarBordas(x, sr) {
    const r = Math.min(Math.floor(sr * 0.003), x.length >> 1);
    for (let i = 0; i < r; i++) { const g = i / r; x[i] *= g; x[x.length - 1 - i] *= g; }
  }

  function pararAudio(epoch) {
    stopEpoch = Math.max(stopEpoch, epoch || epochAtual);
    for (const s of fontes) try { s.stop(); } catch {}
    fontes.clear(); proximoTempo = 0;
    if (gain) gain.gain.value = 1;
    pararNavegador();
  }

  // ---------- Voz do navegador (Web Speech API, voz local gratuita do sistema, ex.: Microsoft Maria pt-BR) ----------
  // Usada no PC. iPhone e o app Android continuam com a voz do PC (Piper), que já funciona neles.
  const TEM_WEBSPEECH = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  let vozLocal = null, falasPendentes = 0, usarNavegador = false;
  const PREFERE_NAVEGADOR = (() => { try { return localStorage.getItem("jays.voz") === "navegador"; } catch { return false; } })();
  function escolherVoz() {
    const vs = TEM_WEBSPEECH ? speechSynthesis.getVoices() : [];
    const pt = vs.filter(v => /^pt[-_]BR/i.test(v.lang) && v.localService);
    return pt.find(v => /maria/i.test(v.name)) || pt.find(v => /francisca|thalita|antonio|daniel/i.test(v.name)) || pt[0] || null;
  }
  function carregarVozes(ms = 2000) {
    return new Promise(res => {
      if (!TEM_WEBSPEECH) return res(null);
      const v = escolherVoz(); if (v) return res(v);
      const fim = () => { speechSynthesis.removeEventListener("voiceschanged", tenta); res(escolherVoz()); };
      const tenta = () => { if (escolherVoz()) { clearTimeout(t); fim(); } };
      speechSynthesis.addEventListener("voiceschanged", tenta);
      const t = setTimeout(fim, ms);
    });
  }
  function falarNavegador(epoch, texto) {
    if (epoch <= stopEpoch) return; // resposta interrompida: descarta
    epochAtual = epoch;
    const u = new SpeechSynthesisUtterance(texto);
    if (vozLocal) u.voice = vozLocal;
    u.lang = "pt-BR"; u.rate = 1.05; u.pitch = 1; u.volume = 1;
    falasPendentes++;
    clearTimeout(fimTimer);
    const acabou = () => {
      falasPendentes = Math.max(0, falasPendentes - 1);
      if (!falasPendentes) fimTimer = setTimeout(() => { if (!falasPendentes) enviar({ type: "playback_end", epoch: epochAtual }); }, 120);
    };
    u.onend = acabou;
    u.onerror = e => {
      // "synthesis-failed"/"audio-hardware": o aparelho não tem saída de som (alto-falante/fone desconectado)
      if (e.error === "synthesis-failed" || e.error === "audio-hardware") $("homeSub").textContent = "⚠ Sem saída de som neste aparelho: conecte um alto-falante ou fone. A resposta está escrita abaixo.";
      acabou();
    };
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  }
  function pararNavegador() {
    if (!TEM_WEBSPEECH) return;
    falasPendentes = 0;
    try { speechSynthesis.cancel(); } catch {}
  }

  function enviar(o) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); } catch {} }

  // ---------- Conexão ----------
  function conectar() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws/voz`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { tentativas = 0; enviar(usarNavegador ? { type: "start", tts: "navegador" } : { type: "start" }); };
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
        case "say": falarNavegador(m.epoch, m.text); break;
        case "duck": if (usarNavegador && speechSynthesis.speaking) speechSynthesis.pause(); if (gain) gain.gain.setTargetAtTime(0.25, ctx.currentTime, 0.03); break;
        case "unduck": if (usarNavegador && speechSynthesis.paused) speechSynthesis.resume(); if (gain) gain.gain.setTargetAtTime(1, ctx.currentTime, 0.05); break;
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
    // destrava a fala do navegador dentro do clique (exigência de gesto do usuário)
    if (PREFERE_NAVEGADOR && TEM_WEBSPEECH && !IOS) try { speechSynthesis.cancel(); speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(" "), { volume: 0 })); } catch {}
    try {
      // padrão: voz Piper do PC. Voz do navegador só se ativada: localStorage.setItem("jays.voz","navegador")
      vozLocal = IOS || !PREFERE_NAVEGADOR ? null : await carregarVozes();
      usarNavegador = !!vozLocal;
      stopEpoch = 0; epochAtual = 0;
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
      const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
      stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
      // "Mixagem estéreo"/"Stereo Mix" não é microfone: grava o próprio som do PC (o Gestor ouviria a si mesmo).
      // Se for o padrão do Windows, troca por um microfone real; se não houver nenhum, avisa.
      const LOOP = /mixagem est[ée]reo|stereo mix|what u hear|loopback/i;
      if (LOOP.test(stream.getAudioTracks()[0]?.label || "")) {
        const real = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications" && !LOOP.test(d.label));
        if (real) { stream.getTracks().forEach(t => t.stop()); stream = await navigator.mediaDevices.getUserMedia({ audio: { ...AUDIO, deviceId: { exact: real.deviceId } } }); }
        else { stream.getTracks().forEach(t => t.stop()); stream = null; throw new Error("Nenhum microfone conectado a este computador (só existe a \"Mixagem estéreo\"). Conecte um fone com microfone ou use o celular."); }
      }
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
    pararNavegador();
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
    // fora da conversa por voz, a resposta digitada também é falada com a voz local do navegador
    if (PREFERE_NAVEGADOR && TEM_WEBSPEECH && !IOS && botTexto.trim()) {
      vozLocal = vozLocal || await carregarVozes();
      const limpo = botTexto.replace(/```[\s\S]*?```/g, " ").replace(/https?:\/\/\S+/g, "o link").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/[*_#`>|~]/g, "").replace(/\s+/g, " ").trim();
      pararNavegador(); stopEpoch = 0;
      for (const frase of limpo.match(/[^.!?…]+[.!?…]*\s*/g) || [limpo]) if (frase.trim()) falarNavegador(1, frase.trim());
    }
  });

  window.JaysVoz = { ativo: () => ativo, parar };
})();
