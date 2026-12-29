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
  let pronto = false, geracao = 0, reconectar, prazo, avisoMic = "";
  const windows = /^Win/i.test(navigator.userAgentData?.platform || navigator.platform);
  const versao = new URL(document.currentScript.src).search;

  // ---------- Estado visual ----------
  function setEstado(s, info) {
    estado = s;
    const orb = $("btnStart");
    orb.className = "orb" + (ativo ? " on st-" + s : "");
    $("orbLabel").textContent = ativo ? "STOP" : "START";
    let txt = s === "ouvindo" && !stream ? "Pronto para texto" : ESTADOS[s] || s;
    orb.setAttribute("aria-label", ativo ? "Encerrar conversa" : "Iniciar conversa com o Gestor");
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
    if (!ativo || ws) return;
    clearTimeout(reconectar);
    pronto = false;
    stopEpoch = 0; epochAtual = 0; // o PC recomeça a contagem a cada conexão
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws/voz`);
    const socket = ws;
    socket.binaryType = "arraybuffer";
    clearTimeout(prazo);
    prazo = setTimeout(() => {
      if (ws !== socket || pronto) return;
      $("homeSub").textContent = "Sem resposta do PC. Confira o Tailscale e toque em START.";
      parar(true);
    }, 35000);
    ws.onopen = () => { if (socket !== ws) return; enviar(usarNavegador ? { type: "start", tts: "navegador" } : { type: "start" }); };
    ws.onmessage = ev => {
      if (socket !== ws) return;
      if (typeof ev.data !== "string") return tocar(ev.data);
      const m = JSON.parse(ev.data);
      switch (m.type) {
        case "state": setEstado(m.state, m.info); break;
        case "ready":
          clearTimeout(prazo);
          pronto = true;
          tentativas = 0;
          $("homeSub").textContent = stream ? "Pode falar. Estou ouvindo." : avisoMic;
          break;
        case "partial": mostrarUser(m.text, true); break;
        case "user": mostrarUser(m.text, false); botTexto = ""; mostrarBot(""); $("liveSkills").textContent = ""; break;
        case "assistant_delta": botTexto += m.text; mostrarBot(botTexto); break;
        case "idle_end": parar(true); $("homeSub").textContent="Conversa encerrada após cinco minutos de silêncio.";break;
        case "assistant_done": if(m.ferramentas?.some(f=>f.nome==="especialista"))window.dispatchEvent(new Event("jays-perfis")); if (m.text && !botTexto) mostrarBot(m.text); break;
        case "skills": $("liveSkills").textContent = "Competências: " + m.skills.join(" · "); break;
        case "say": falarNavegador(m.epoch, m.text); break;
        case "duck": if (usarNavegador && speechSynthesis.speaking) speechSynthesis.pause(); if (gain) gain.gain.setTargetAtTime(0.25, ctx.currentTime, 0.03); break;
        case "unduck": if (usarNavegador && speechSynthesis.paused) speechSynthesis.resume(); if (gain) gain.gain.setTargetAtTime(1, ctx.currentTime, 0.05); break;
        case "stop_audio": pararAudio(m.epoch - 1 >= 0 ? m.epoch - 1 : 0); stopEpoch = Math.max(stopEpoch, m.epoch - 1); break;
        case "notice": botTexto = m.text; mostrarBot(m.text); break;
        case "approval": window.JaysPainel?.refreshApprovals(); break;
        case "metrics": $("homeMetrics").textContent = `latência: fala→1º áudio ${m.primeiroAudio} ms · ASR ${m.asrMs} ms · 1º texto ${m.primeiroTexto ?? "-"} ms`; break;
        case "taken": $("homeSub").textContent = "A conversa foi aberta em outro aparelho."; parar(true); break;
        case "error":
          $("homeSub").textContent = m.error;
          if (!pronto) parar(true);
          break;
        case "pong": $("homeMetrics").dataset.rtt = Date.now() - m.t; break;
      }
    };
    ws.onclose = ev => {
      if (socket !== ws) return;
      clearTimeout(prazo);
      pronto = false;
      ws = null;
      if (!ativo) return;
      if (ev.code === 4001 || tentativas >= 3) {
        parar(true);
        $("homeSub").textContent = ev.code === 4001 ? "Conversa aberta em outro aparelho." : "Sem conex\u00e3o com o PC. Ligue o Tailscale e toque em START.";
        return;
      }
      setEstado("reconectando");
      $("homeSub").textContent = "Reconectando ao PC pelo Tailscale...";
      reconectar = setTimeout(conectar, 800 * 2 ** tentativas++);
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
    const id = ++geracao;
    tentativas = 0;
    pronto = false;
    avisoMic = "Microfone desligado no Windows. Digite para conversar.";
    ativo = true; setEstado("preparando");
    $("homeSub").textContent = "Conectando ao Gestor…";
    // destrava a fala do navegador dentro do clique (exigência de gesto do usuário)
    if (PREFERE_NAVEGADOR && TEM_WEBSPEECH && !IOS) try { speechSynthesis.cancel(); speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(" "), { volume: 0 })); } catch {}
    try {
      // padrão: voz Piper do PC. Voz do navegador só se ativada: localStorage.setItem("jays.voz","navegador")
      vozLocal = IOS || !PREFERE_NAVEGADOR ? null : await carregarVozes();
      if (id !== geracao) return;
      usarNavegador = !!vozLocal;
      stopEpoch = 0; epochAtual = 0;
      if (!windows && navigator.audioSession) try { navigator.audioSession.type = "play-and-record"; } catch {}
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (IOS) {
        saida = ctx.createMediaStreamDestination();
        player = new Audio(); player.setAttribute("playsinline", ""); player.autoplay = true;
        player.srcObject = saida.stream; player.play().catch(() => {});
      }
      const retomada = ctx.resume();
      ctx.onstatechange = () => { if (ativo && ctx && ctx.state !== "running" && ctx.state !== "closed") ctx.resume().catch(() => {}); };
      const contexto = ctx;
      retomada.catch(() => {});
      if (!windows) try {
        $("homeSub").textContent = "Autorize o microfone deste aparelho para falar.";
        const entrada = await navigator.mediaDevices?.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
        });
        if (id !== geracao) {
          entrada?.getTracks().forEach(t => t.stop());
          return;
        }
        if (!entrada) throw new Error("Microfone indispon\u00edvel neste navegador.");
        stream = entrada;
        stream.getAudioTracks()[0].onended = () => {
          if (geracao !== id || !ativo) return;
          parar(true);
          $("homeSub").textContent = "O microfone desconectou. Toque em START para retomar.";
        };
        contexto.resume().catch(() => {});
        player?.play().catch(() => {});
        await contexto.audioWorklet.addModule("/mic-worklet.js" + versao);
        if (id !== geracao) return;
        src = ctx.createMediaStreamSource(stream);
        node = new AudioWorkletNode(ctx, "mic-processor");
        node.port.onmessage = e => {
          if (e.data instanceof ArrayBuffer) { if (id === geracao && pronto && ws?.readyState === 1) ws.send(e.data); }
          else if (e.data.level !== undefined) $("btnStart").style.setProperty("--lvl", (1 + Math.min(0.08, e.data.level * 0.25)).toFixed(3));
        };
        src.connect(node);
        // o worklet precisa estar ligado a um destino para processar; volume zero
        const mudo = ctx.createGain(); mudo.gain.value = 0; node.connect(mudo).connect(ctx.destination);
      } catch (e) {
        if (id !== geracao) return;
        stream?.getTracks().forEach(t => t.stop());
        stream = null;
        avisoMic = e.name === "NotAllowedError"
          ? "Microfone bloqueado. Permita o acesso no Safari e toque em STOP e START. Voc\u00ea pode digitar."
          : "Falha no microfone (" + e.name + "). Digite ou tente novamente pelo Safari.";
      }
      if (id !== geracao) return;
      gain = ctx.createGain(); gain.connect(saida || ctx.destination);
      $("homeSub").textContent = "Preparando a voz no PC. Aguarde...";
      conectar();
      navigator.wakeLock?.request("screen").then(lock => {
        if (id === geracao) wakeLock = lock;
        else lock.release();
      }).catch(() => {});
      $("btnStart").classList.add("level");
    } catch (e) {
      if (id !== geracao) return;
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
    if (!windows && navigator.audioSession) try { navigator.audioSession.type = "auto"; } catch {}
    try { wakeLock?.release(); } catch {}
    pararNavegador();
    node = src = stream = ctx = gain = wakeLock = saida = player = null;
    fontes.clear(); proximoTempo = 0;
  }

  // ---------- STOP: encerra a voz; tarefas continuam no PC ----------
  function parar(silencioso) {
    geracao++;
    ativo = pronto = false;
    clearTimeout(reconectar); clearTimeout(prazo); clearTimeout(fimTimer);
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
      if (!ws && gain) conectar();
    }
  });
  setInterval(() => { if (ws && ws.readyState === 1) enviar({ type: "ping", t: Date.now() }); }, 10000);

  // texto digitado: durante a voz vai pela sessão; fora dela, pelo chat do Gestor
  $("homeText").addEventListener("submit", async e => {
    e.preventDefault();
    const t = $("homeInput").value.trim();
    if (!t) return;
    if (ativo && (!pronto || ws?.readyState !== 1)) {
      $("homeSub").textContent = "Aguarde a conex\u00e3o antes de enviar. O texto foi mantido.";
      return;
    }
    $("homeInput").value = "";
    if (ativo && ws?.readyState === 1) { enviar({ type: "text", text: t }); return; }
    mostrarUser(t, false); botTexto = ""; mostrarBot("…");
    try {
      const r = await fetch("/api/gestor/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ texto: t }) });
      if (r.status === 401) { location.href = "/login.html"; return; }
      if (!r.ok) throw new Error("HTTP " + r.status);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      botTexto = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n"); buf = parts.pop();
        for (const p of parts) {
          if (!p.startsWith("data: ")) continue;
          const ev = JSON.parse(p.slice(6));
          if (ev.type==="done"&&ev.ferramentas?.some(f=>f.nome==="especialista"))window.dispatchEvent(new Event("jays-perfis"));
          if(ev.type==="state"&&ev.state==="executando")mostrarBot(ev.info+"…");
          if (ev.type === "delta") { botTexto += ev.text; mostrarBot(botTexto); }
          if (ev.type === "error") { mostrarBot(ev.error); return; }
        }
      }
    } catch {
      mostrarBot("Falha na conex\u00e3o. Verifique o Tailscale e tente novamente.");
      if (!$("homeInput").value) $("homeInput").value = t;
      return;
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
