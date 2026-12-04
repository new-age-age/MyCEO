// ============================================================
// Gestor — CATÁLOGO DE CAPACIDADES (comprovadas por teste real) + MONITOR
// - Cada capacidade tem um teste determinístico (sem IA) que prova que ela funciona AGORA.
// - O Gestor só pode dizer que tem uma capacidade se o último teste passou.
// - O monitor roda a cada poucos minutos com verificações convencionais (sem gastar tokens),
//   corrige o que sabe corrigir (ex.: religar o OmniRoute, destravar tarefa parada) e
//   só notifica a CEO quando não conseguiu resolver sozinho.
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn, execFile } from "child_process";
import { db, now, audit } from "./db.js";
import * as pc from "./pc.js";
import { notify } from "./notify.js";
import { penalizar } from "./llm.js";

db.exec(`CREATE TABLE IF NOT EXISTS modelos (
  nome TEXT PRIMARY KEY, provedor TEXT, tipo TEXT DEFAULT 'texto', ferramentas INTEGER DEFAULT 1, estado TEXT, latencia_ms INTEGER,
  erro TEXT DEFAULT '', custo TEXT DEFAULT 'gratuito (cota do provedor)', ultimo_teste INTEGER, sucessos INTEGER DEFAULT 0, falhas INTEGER DEFAULT 0
);`);
db.exec(`CREATE TABLE IF NOT EXISTS capabilities (
  nome TEXT PRIMARY KEY, finalidade TEXT, versao TEXT DEFAULT '', local TEXT DEFAULT '', execucao TEXT DEFAULT '',
  dependencias TEXT DEFAULT '', permissoes TEXT DEFAULT '', estado TEXT DEFAULT 'nao_testada',
  ultimo_teste INTEGER DEFAULT 0, resultado TEXT DEFAULT '', evidencia TEXT DEFAULT '',
  limitacoes TEXT DEFAULT '', custos TEXT DEFAULT '', alternativas TEXT DEFAULT '', periodica INTEGER DEFAULT 1
);`);

const RAIZ = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..");
const sh = (cmd, args, ms = 20000, env) => new Promise(res => {
  const t0 = Date.now();
  execFile(cmd, args, { timeout: ms, windowsHide: true, shell: process.platform === "win32" && !path.isAbsolute(cmd), env: env || process.env, maxBuffer: 2e6 }, (e, out, err) =>
    res({ ok: !e, codigo: e ? (e.code ?? 1) : 0, saida: String(out || "").trim(), erro: String(err || e?.message || "").trim(), ms: Date.now() - t0 }));
});
const http = async (url, opt = {}, ms = 5000) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); try { const r = await fetch(url, { ...opt, signal: c.signal }); return { status: r.status, texto: (await r.text()).slice(0, 3000) }; } catch (e) { return { status: 0, erro: e.message }; } finally { clearTimeout(t); } };
const nonce = () => crypto.randomBytes(6).toString("hex");

// ---------- definição das capacidades e de seus testes reais ----------
export const CATALOGO = [
  { nome: "powershell", finalidade: "Executar comandos PowerShell no PC", execucao: "ferramenta powershell / tarefa powershell", custos: "gratuito", permissoes: "comandos (risco médio/alto pede autorização)",
    teste: async () => { const n = nonce(); const r = await pc.runPS(`Write-Output 'eco-${n}'; $PSVersionTable.PSVersion.ToString()`, { timeoutMs: 20000 }); return { ok: r.ok && r.saida.includes("eco-" + n), evidencia: `saída real: ${r.saida.slice(0, 120)} (código ${r.codigo})`, versao: r.saida.split("\n").pop() }; } },
  { nome: "arquivos", finalidade: "Criar, ler, modificar e mover arquivos com prova (hash)", execucao: "arquivo_escrever/ler/mover/excluir", custos: "gratuito", permissoes: "escrita (pastas protegidas pedem autorização)",
    teste: async () => {
      const f = path.join(os.tmpdir(), `jays-cap-${nonce()}.txt`), a = "antes-" + nonce(), b = "depois-" + nonce();
      pc.writeFile(f, a); const h1 = crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
      pc.writeFile(f, b); const lido = fs.readFileSync(f, "utf8"); const h2 = crypto.createHash("sha256").update(lido).digest("hex");
      fs.unlinkSync(f);
      return { ok: lido === b && h1 !== h2 && !fs.existsSync(f), evidencia: `criado→modificado→apagado; sha256 ${h1.slice(0, 10)}→${h2.slice(0, 10)}` };
    } },
  { nome: "processos", finalidade: "Listar e encerrar processos", execucao: "processos / processo_encerrar", custos: "gratuito",
    teste: async () => { const r = await pc.listProcesses("node"); return { ok: /node/i.test(r), evidencia: r.split("\n").slice(0, 2).join(" | ").slice(0, 160) }; } },
  { nome: "abrir_aplicativos", finalidade: "Abrir e fechar programas (confirmado pelo processo)", execucao: "abrir / processo_encerrar", custos: "gratuito", periodica: 0,
    teste: async () => {
      const r = await pc.runPS("$p = Start-Process notepad -PassThru; Start-Sleep 2; $v = Get-Process -Id $p.Id -ErrorAction SilentlyContinue; $janela = $v.MainWindowHandle; Stop-Process -Id $p.Id -Force; Start-Sleep 1; $morto = -not (Get-Process -Id $p.Id -ErrorAction SilentlyContinue); \"pid=$($p.Id) janela=$janela fechado=$morto\"", { timeoutMs: 20000 });
      return { ok: /pid=\d+/.test(r.saida) && /fechado=True/.test(r.saida), evidencia: r.saida.slice(0, 160) };
    } },
  { nome: "tela", finalidade: "Ver a tela do PC (captura)", execucao: "tela_ver", custos: "gratuito", limitacoes: "precisa da sessão do Windows ativa e desbloqueada",
    teste: async () => { const s = await pc.screenshot({ largura: 320 }); const ok = !!s?.base64 || !!s?.jpg || !!s?.dados || (s && Object.keys(s).length > 0 && s.imagem); return { ok: !!ok, evidencia: `captura ${s?.imagem || "?"} da tela ${s?.telaReal || "?"}` }; } },
  { nome: "mouse_teclado", finalidade: "Controlar mouse e teclado (interface gráfica)", execucao: "mouse_clicar / teclado_digitar / teclado_teclas (com trava: só digita na janela informada)", custos: "gratuito", periodica: 0,
    limitacoes: "sessão do Windows ativa e desbloqueada; o Windows pode impedir um processo em segundo plano de trazer uma janela para a frente — nesse caso o Gestor NÃO digita (trava de segurança) e precisa clicar na janela primeiro",
    teste: async () => {
      const n = "gui-" + nonce();
      const r = await pc.runPS(`& '${path.join(RAIZ, "scripts", "teste-gui.ps1").replace(/'/g, "''")}' -Marca '${n}'`, { timeoutMs: 60000 });
      const ok = r.saida.includes(`conteudo=[${n}`);
      return { ok, evidencia: ok ? `texto digitado pela automação e salvo pelo app: ${r.saida.slice(0, 120)}` : `não comprovado: ${(r.saida + " " + r.erro).replace(/\s+/g, " ").slice(0, 220)}` };
    } },
  { nome: "omniroute", finalidade: "Roteador de modelos gratuitos (cérebro do Gestor e claude_gratis)", local: "%APPDATA%\\npm\\omniroute", execucao: "http://127.0.0.1:20128", custos: "gratuito (cotas dos provedores)", alternativas: "FCC (porta 8082)",
    teste: async () => { const r = await http("http://127.0.0.1:20128/v1/models", { headers: { authorization: "Bearer local-omniroute" } }); return { ok: r.status > 0 && r.status < 500, evidencia: `servidor responde na porta 20128 (HTTP ${r.status})` + (r.erro ? " " + r.erro : "") }; } },
  { nome: "modelo_cerebro", finalidade: "Modelos de IA gratuitos respondendo de verdade agora (via OmniRoute); mede cada um e reordena a fila", execucao: "llm.js + catálogo de modelos", custos: "gratuito (cotas dos provedores)",
    teste: async () => {
      const cfg = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8")).gestor?.llm || {};
      const todos = [...new Set([...(cfg.modelos || []), ...(cfg.modelosVoz || [])])];
      const res = await Promise.all(todos.map(async m => {
        const n = Math.floor(Math.random() * 90) + 10, t0 = Date.now();
        const r = await http((cfg.baseUrl || "http://127.0.0.1:20128/v1") + "/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + (cfg.apiKey || "") }, body: JSON.stringify({ model: m, max_tokens: 400, messages: [{ role: "user", content: `Responda só o número: ${n}+1` }] }) }, 45000);
        const ms = Date.now() - t0;
        const ok = r.status === 200 && r.texto.includes(String(n + 1));
        let erro = ""; if (!ok) { try { erro = JSON.parse(r.texto).error?.code || JSON.parse(r.texto).error?.message || ""; } catch {} erro = (erro || ("HTTP " + r.status + (r.erro ? " " + r.erro : ""))).slice(0, 120); }
        const estado = !ok ? (r.status === 429 ? "cota esgotada" : "indisponível") : ms > 15000 ? "lento" : "ok";
        db.prepare(`INSERT INTO modelos(nome,provedor,estado,latencia_ms,erro,ultimo_teste,sucessos,falhas) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(nome) DO UPDATE SET estado=excluded.estado, latencia_ms=excluded.latencia_ms, erro=excluded.erro, ultimo_teste=excluded.ultimo_teste, sucessos=sucessos+excluded.sucessos, falhas=falhas+excluded.falhas`)
          .run(m, m.split("/")[0], estado, ms, erro, now(), ok ? 1 : 0, ok ? 0 : 1);
        // fila inteligente: indisponível/cota → fim da fila por 30 min; lento → 10 min
        if (estado !== "ok") penalizar(m, estado === "lento" ? 10 * 60e3 : 30 * 60e3);
        return { m, estado, ms, erro };
      }));
      const bons = res.filter(r => r.estado === "ok");
      return { ok: bons.length > 0, evidencia: res.map(r => `${r.m.split("/").pop()}: ${r.estado}${r.estado === "ok" || r.estado === "lento" ? " " + (r.ms / 1000).toFixed(1) + "s" : " (" + r.erro + ")"}`).join("; "), versao: bons[0]?.m || "" };
    } },
  { nome: "claude_code", finalidade: "Executor Claude Code (assinatura Claude Pro)", execucao: "tarefa_criar executor=claude", custos: "assinatura existente (limites do plano)", alternativas: "claude_gratis, codex",
    teste: async () => { const v = await sh("claude", ["--version"]); const a = await sh("claude", ["auth", "status"], 20000, pc.cleanEnv()); const logado = /logged in|authenticated|subscription|pro|max|email/i.test(a.saida + a.erro) && !/not logged|no auth/i.test(a.saida + a.erro); return { ok: v.ok && logado, evidencia: `${v.saida} | auth: ${(a.saida || a.erro).replace(/\S+@\S+/g, "<email>").slice(0, 120)}`, versao: v.saida }; } },
  { nome: "claude_gratis", finalidade: "Claude Code com modelos gratuitos do OmniRoute (fallback quando o Claude Pro atinge o limite)", execucao: "tarefa_criar executor=claude_gratis", custos: "gratuito (cotas)", alternativas: "codex",
    teste: async () => { const r = await http("http://127.0.0.1:20128/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": "local-omniroute", "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "gratis", max_tokens: 20, messages: [{ role: "user", content: "Responda só: ok" }] }) }, 60000); return { ok: r.status === 200 && /ok/i.test(r.texto), evidencia: `combo "gratis" pela API Anthropic do OmniRoute: HTTP ${r.status}` }; } },
  { nome: "codex", finalidade: "Executor Codex (ChatGPT Plus) — canal autorizado de comunicação com o ChatGPT", execucao: "tarefa_criar executor=codex", custos: "assinatura existente (limites do plano)", alternativas: "claude, claude_gratis",
    teste: async () => { const v = await sh("codex", ["--version"]); const l = await sh("codex", ["login", "status"], 20000); return { ok: v.ok && /logged in/i.test(l.saida + l.erro), evidencia: `${v.saida} | ${(l.saida || l.erro).replace(/\S+@\S+/g, "<email>").slice(0, 100)}`, versao: v.saida }; } },
  { nome: "tailscale", finalidade: "Acesso remoto privado (celular → PC), sem expor portas à internet", execucao: "tailscale serve 443 → 127.0.0.1:3777", custos: "gratuito",
    teste: async () => { const r = await sh("C:\\Program Files\\Tailscale\\tailscale.exe", ["status", "--json"], 15000); let st = {}; try { st = JSON.parse(r.saida); } catch {} const s = await sh("C:\\Program Files\\Tailscale\\tailscale.exe", ["serve", "status"], 15000); return { ok: st.BackendState === "Running" && /3777/.test(s.saida), evidencia: `estado ${st.BackendState || "?"}; serve: ${s.saida.split("\n").slice(0, 2).join(" ").replace(/https:\/\/\S+/, "<endereço>")}` }; } },
  { nome: "voz", periodica: 0, finalidade: "Conversa por voz local (VAD Silero + ASR Parakeet + TTS Piper, sherpa-onnx, CPU)", execucao: "WebSocket /ws/voz", custos: "gratuito, sem limite de minutos (infraestrutura própria)", limitacoes: "o cérebro (modelo de IA) tem cotas dos provedores gratuitos",
    teste: async () => { const m = await import("./voice.js"); const r = await m.testeSintese(); return { ok: r.amostras > 8000 && r.asrCarregado && r.amostrasSaturadas < 10, evidencia: `sintetizou ${r.duracaoS}s em ${r.sintetizarMs} ms (carga ${r.carregarMs} ms), pico ${r.picoDbfs} dBFS, RMS ${r.rmsDbfs} dBFS, ${r.amostrasSaturadas} amostras saturadas, ASR ${r.asrCarregado ? "carregado" : "NÃO carregado"}` }; }, limiteMs: 300000 },
  { nome: "notificacoes", finalidade: "Notificações push no celular (Web Push/VAPID, gratuito)", execucao: "notificar", custos: "gratuito", limitacoes: "iPhone: só com o app instalado na tela inicial e permissão concedida",
    teste: async () => { const n = db.prepare("SELECT COUNT(*) n FROM push_subs").get().n; return { ok: n > 0, evidencia: `${n} aparelho(s) inscrito(s) para push` }; } },
  { nome: "navegador_playwright", finalidade: "Automação de navegador (Chromium via Playwright)", execucao: "tarefas do Claude Code / scripts", custos: "gratuito",
    teste: async () => { const r = await sh(process.execPath, ["-e", "const {chromium}=require('playwright');chromium.launch().then(async b=>{const p=await b.newPage();await p.setContent('<title>ok-pw</title>');console.log(await p.title());await b.close()}).catch(e=>{console.error(e.message);process.exit(1)})"], 140000, { ...process.env, NODE_PATH: path.join(RAIZ, "node_modules") }); return { ok: r.ok && r.saida.includes("ok-pw"), evidencia: `abriu o Chromium e leu a página em ${(r.ms / 1000).toFixed(1)}s: ${(r.saida || r.erro).slice(-140)}` }; }, limiteMs: 150000 },
  { nome: "ffmpeg_ytdlp", finalidade: "Processar vídeo/áudio e baixar vídeos", execucao: "powershell / tarefas", custos: "gratuito",
    teste: async () => { const a = await sh("ffmpeg", ["-version"]); const b = await sh("yt-dlp", ["--version"]); return { ok: a.ok && b.ok, evidencia: `${a.saida.split("\n")[0].slice(0, 40)} | yt-dlp ${b.saida}` }; } },
  { nome: "python", finalidade: "Executar scripts Python", execucao: "powershell / tarefas", custos: "gratuito",
    teste: async () => { const n = nonce(); const r = await sh("python", ["-c", `print('py-${n}')`]); return { ok: r.saida.includes("py-" + n), evidencia: r.saida }; } },
  { nome: "git", finalidade: "Controle de versões (backups, branches, rollback do próprio app)", execucao: "powershell / autodesenvolvimento", custos: "gratuito",
    teste: async () => { const r = await sh("git", ["-C", RAIZ, "rev-parse", "--short", "HEAD"]); return { ok: r.ok && /^[0-9a-f]{6,}$/.test(r.saida), evidencia: "HEAD " + r.saida }; } },
];

function salvar(c, r) {
  const estado = r.ok ? "funcional" : "falhou";
  db.prepare(`INSERT INTO capabilities(nome,finalidade,versao,local,execucao,permissoes,estado,ultimo_teste,resultado,evidencia,limitacoes,custos,alternativas,periodica)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(nome) DO UPDATE SET finalidade=excluded.finalidade, versao=CASE WHEN excluded.versao!='' THEN excluded.versao ELSE versao END,
    local=excluded.local, execucao=excluded.execucao, permissoes=excluded.permissoes, estado=excluded.estado, ultimo_teste=excluded.ultimo_teste, resultado=excluded.resultado,
    evidencia=excluded.evidencia, limitacoes=excluded.limitacoes, custos=excluded.custos, alternativas=excluded.alternativas, periodica=excluded.periodica`)
    .run(c.nome, c.finalidade, r.versao || "", c.local || "", c.execucao || "", c.permissoes || "", estado, now(), r.ok ? "passou" : "falhou", String(r.evidencia || "").slice(0, 600), c.limitacoes || "", c.custos || "", c.alternativas || "", c.periodica === 0 ? 0 : 1);
}

export async function testarCapacidade(nome) {
  const c = CATALOGO.find(x => x.nome === nome);
  if (!c) throw new Error("capacidade desconhecida: " + nome);
  let r;
  const lim = c.limiteMs || 90000;
  try { r = await Promise.race([c.teste(), new Promise(res => setTimeout(() => res({ ok: false, evidencia: `teste excedeu ${lim / 1000} s` }), lim))]); }
  catch (e) { r = { ok: false, evidencia: "erro no teste: " + e.message }; }
  const antes = db.prepare("SELECT estado FROM capabilities WHERE nome=?").get(nome)?.estado;
  salvar(c, r);
  if (antes && antes !== (r.ok ? "funcional" : "falhou")) audit("capacidades", "estado_mudou", `${nome}: ${antes} → ${r.ok ? "funcional" : "falhou"} (${String(r.evidencia).slice(0, 200)})`);
  return { nome, ok: r.ok, evidencia: r.evidencia };
}
export async function testarTodas({ incluirNaoPeriodicas = false } = {}) {
  const out = [];
  for (const c of CATALOGO) if (incluirNaoPeriodicas || c.periodica !== 0) out.push(await testarCapacidade(c.nome));
  return out;
}
export function listarModelos() { return db.prepare("SELECT * FROM modelos ORDER BY estado='ok' DESC, latencia_ms").all(); }
export function listarCapacidades() { return db.prepare("SELECT * FROM capabilities ORDER BY nome").all(); }
// resumo curto para o prompt do Gestor (ele consulta isto antes de afirmar que sabe fazer algo)
export function resumoCapacidades() {
  const caps = listarCapacidades();
  if (!caps.length) return "(catálogo ainda não testado)";
  return caps.map(c => `${c.nome}: ${c.estado === "funcional" ? "FUNCIONAL" : c.estado === "nao_testada" ? "NÃO TESTADA" : "FALHOU"} (teste ${c.ultimo_teste ? new Date(c.ultimo_teste).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "nunca"})`).join("; ");
}

// ---------- MONITOR (sem IA): saúde dos serviços, recursos e tarefas ----------
const problemas = new Map(); // chave -> { desde, tentativas, notificado }
async function problema(chave, descricao, corrigir, { minCiclos = 1 } = {}) {
  const p = problemas.get(chave) || { desde: now(), tentativas: 0, notificado: false };
  problemas.set(chave, p);
  p.ciclos = (p.ciclos || 0) + 1;
  // tenta nos ciclos 1,2,3 e depois a cada 4 ciclos (~12 min): não desiste, mas não martela
  if (corrigir && p.ciclos >= minCiclos && (p.tentativas < 3 || p.ciclos % 4 === 0)) {
    p.tentativas++;
    let r; try { r = await corrigir(); } catch (e) { r = "erro: " + e.message; }
    audit("monitor", "correcao_automatica", `${chave}: ${descricao} → tentativa ${p.tentativas}: ${String(r).slice(0, 200)}`);
    return;
  }
  // não resolveu sozinho após as tentativas: avisa a CEO uma única vez
  if (!p.notificado && now() - p.desde > 10 * 60e3) {
    p.notificado = true;
    notify("Problema que não consegui resolver", descricao.slice(0, 180), { tipo: "erro", chave: "monitor:" + chave });
  }
}
function resolvido(chave, descricao) {
  const p = problemas.get(chave);
  if (!p) return;
  problemas.delete(chave);
  audit("monitor", "recuperado", `${chave}: ${descricao}`);
  if (p.notificado) notify("Problema resolvido", descricao.slice(0, 180), { tipo: "sucesso", chave: "monitor:" + chave + ":ok" });
}

export async function cicloMonitor() {
  const rel = [];
  // 1) OmniRoute (cérebro)
  // Vivo = qualquer resposta HTTP < 500. /v1/models exige chave própria e responde 401 com o servidor
  // saudável: exigir 200 gerou 388 "religamentos" falsos (05/12/2026), todos inúteis (porta ocupada).
  const o = await http("http://127.0.0.1:20128/v1/models", { headers: { authorization: "Bearer local-omniroute" } }, 8000);
  if (o.status > 0 && o.status < 500) resolvido("omniroute", "OmniRoute voltou a responder");
  else { rel.push("omniroute fora do ar"); await problema("omniroute", `OmniRoute (cérebro do Gestor) não responde na porta 20128 (${o.status ? "HTTP " + o.status : "sem resposta"})`, async () => {
    // Processo TRAVADO ainda segura a porta: Start-Process falharia com "port in use". Encerra o dono da
    // porta (só se for node/omniroute) e então religa pelo método já comprovado no vigia.
    const omni = path.join(process.env.APPDATA || "", "npm", "omniroute.cmd").replace(/'/g, "''");
    const r = await pc.runPS(`$c = Get-NetTCPConnection -LocalPort 20128 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
$msg = 'porta livre'
if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -match 'node|omniroute') { Stop-Process -Id $p.Id -Force; Start-Sleep -Seconds 2; $msg = "processo travado $($p.Id) encerrado" } else { $msg = "porta ocupada por $($p.ProcessName); não encerrado" } }
Start-Process -FilePath '${omni}' -ArgumentList 'serve','--daemon','--no-open','--no-tray' -WindowStyle Hidden
Write-Output $msg`, { timeoutMs: 40000 });
    return r.ok ? `religando OmniRoute (${String(r.saida || "").trim().slice(0, 80)})` : "falha ao religar: " + String(r.erro).slice(0, 150);
  }, { minCiclos: 2 }); } // 2 checagens seguidas (~3 min) antes de agir: PC ocupado não vira falso alarme
  // 2) RAM e disco
  const livreMB = os.freemem() / 1048576;
  if (livreMB < 500) { rel.push(`RAM livre ${Math.round(livreMB)} MB`); await problema("ram", `RAM livre muito baixa (${Math.round(livreMB)} MB)`, null); } else resolvido("ram", "RAM livre normalizada");
  try { const st = fs.statfsSync ? fs.statfsSync("C:\\") : null; if (st) { const gb = st.bavail * st.bsize / 1e9; if (gb < 5) { rel.push(`disco ${gb.toFixed(1)} GB`); await problema("disco", `Disco C quase cheio (${gb.toFixed(1)} GB livres)`, null); } else resolvido("disco", "espaço em disco ok"); } } catch {}
  // 3) tarefas travadas: executando sem nenhuma atividade há mais de 20 min
  for (const t of db.prepare("SELECT * FROM tasks WHERE estado IN ('enviada','recebida','executando') AND COALESCE(NULLIF(ultima_atividade,0), atualizado) < ?").all(now() - 20 * 60e3)) {
    rel.push(`tarefa ${t.id} parada`);
    await problema("tarefa:" + t.id, `Tarefa "${t.titulo}" sem atividade há mais de 20 min`, async () => {
      if (t.pid) try { spawn("taskkill", ["/pid", String(t.pid), "/t", "/f"], { windowsHide: true }); } catch {}
      return `encerrado o processo ${t.pid} (a tarefa será dada como interrompida e retomada pelo executor)`;
    });
  }
  return rel;
}

let timerMon = null, timerCap = null;
export function iniciarMonitor() {
  if (timerMon) return;
  // monitor leve a cada 3 min; catálogo (testes periódicos) a cada 6 h e 2 min após iniciar
  timerMon = setInterval(() => cicloMonitor().catch(() => {}), 3 * 60e3); timerMon.unref();
  setTimeout(() => testarTodas().catch(() => {}), 2 * 60e3).unref();
  timerCap = setInterval(() => testarTodas().catch(() => {}), 6 * 3600e3); timerCap.unref();
}
