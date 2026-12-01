// ============================================================
// Suíte E2E REAL do "Jay's Co. — Gestor" (sem stubs de LLM)
// Sobe o servidor de teste na porta 3782 com banco NOVO e VAZIO
// (GESTOR_DATA_DIR temporário), faz login, e prova as funcionalidades
// principais do Gestor: interface (desktop e celular), PWA e conversa
// por texto com modelo REAL (OmniRoute local), incluindo execução
// real de comandos/arquivos pelo chat.
//
// Casos:
//  A1 Interface desktop (Playwright/Chromium): botão START visível,
//     sem erros de console.
//  A2 Interface celular (iPhone 13 e Pixel 7): START dentro da viewport,
//     sem rolagem horizontal, manifest PWA válido e service worker registrado.
//  B1 Conversa por texto com modelo real (resposta contém o cálculo pedido).
//  B2 Execução real pelo chat: arquivo criado no disco com o conteúdo pedido.
//  B3 PowerShell real pelo chat: nome do computador conferido com os.hostname().
//
// Uso: node scripts/e2e-gestor.mjs [--so=A1,B2]
// Sai com código 0 só se TODOS os casos executados passarem.
// Grava evidencias/resultado-e2e-gestor.json e evidencias/e2e/*.png
// ============================================================
import { spawn, execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTA = Number(process.env.PORTA_TESTE_E2E || 3782);
const BASE = `http://127.0.0.1:${PORTA}`;
const DIR_EVID = path.join(RAIZ, "evidencias", "e2e");
const ARQ_RESULTADO = path.join(RAIZ, "evidencias", "resultado-e2e-gestor.json");
const CFG = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"));
const SENHA = String(CFG.senha || "");
const LIMITE_CASO_MS = 240e3;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const recorta = (s, n = 400) => String(s ?? "").replace(/\s+/g, " ").slice(0, n);

// ---------- flag --so=A1,B2 ----------
const soSelecionados = (() => {
  const arg = process.argv.find(a => a.startsWith("--so="));
  if (!arg) return null;
  return new Set(arg.slice("--so=".length).split(",").map(s => s.trim().toUpperCase()).filter(Boolean));
})();

// ---------- servidor de teste ----------
let srv = null;
let dados = null;
let logSrv = "";
let cookie = "";
let tokenDispositivo = "";

async function iniciarServidor() {
  dados = fs.mkdtempSync(path.join(os.tmpdir(), "jays-e2e-gestor-"));
  const env = { ...process.env, JAYS_PORT: String(PORTA), GESTOR_DATA_DIR: dados, GESTOR_SEM_PLANO: "1", GESTOR_LOG_LLM: "1" };
  delete env.GESTOR_SEM_MONITOR;   // o agendador precisa rodar (banco novo e vazio = seguro)
  delete env.GESTOR_LLM_FAKE;      // modelo REAL, sem roteiro
  delete env.JAYS_DB_ORIGEM;
  logSrv = "";
  srv = spawn(process.execPath, ["server.js"], { cwd: RAIZ, env, windowsHide: true });
  srv.stdout.on("data", d => { logSrv += d; });
  srv.stderr.on("data", d => { logSrv += d; });
  const t = Date.now();
  for (;;) {
    if (Date.now() - t > 90e3) throw new Error("servidor não subiu em 90 s: " + recorta(logSrv, 600));
    if (srv.exitCode !== null) throw new Error("servidor morreu (" + srv.exitCode + "): " + recorta(logSrv, 600));
    try {
      const r = await fetch(BASE + "/healthz");
      if (r.ok) { const j = await r.json().catch(() => ({})); if (j.ok) break; }
    } catch {}
    await sleep(500);
  }
  const lg = await fetch(BASE + "/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ senha: SENHA, aparelho: "E2E" }),
  });
  if (!lg.ok) throw new Error("login falhou: HTTP " + lg.status + " " + recorta(await lg.text().catch(() => ""), 200));
  cookie = (lg.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw new Error("login sem set-cookie");
  tokenDispositivo = cookie.includes("=") ? cookie.slice(cookie.indexOf("=") + 1) : "";
}

function pararServidor() {
  if (srv) {
    try { execFileSync("taskkill", ["/pid", String(srv.pid), "/t", "/f"], { stdio: "ignore" }); } catch { try { srv.kill(); } catch {} }
    srv = null;
  }
  if (dados) { try { fs.rmSync(dados, { recursive: true, force: true }); } catch {} dados = null; }
}

// ---------- cliente HTTP do Gestor ----------
async function apiGestor(url, opts = {}) {
  const r = await fetch(BASE + "/api/gestor" + url, {
    ...opts,
    headers: { "content-type": "application/json", cookie, ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const txt = await r.text();
  let json = null;
  try { json = JSON.parse(txt); } catch {}
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}: ${recorta(txt, 300)}`);
  return json;
}

// Chat do Gestor: SSE (data: {json}). Junta "delta", termina em "done"/"error".
async function chat(texto, { timeoutMs = 120e3 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + "/api/gestor/chat", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ texto }),
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error(`chat HTTP ${r.status}: ${recorta(await r.text().catch(() => ""), 300)}`);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let partes = "";
    let done = null;
    let erro = null;
    const estados = [];
    for (;;) {
      const { value, done: fim } = await reader.read();
      if (fim) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const bruto = buf.slice(0, i);
        buf = buf.slice(i + 2);
        for (const linha of bruto.split("\n")) {
          if (!linha.startsWith("data:")) continue;
          let o;
          try { o = JSON.parse(linha.slice(5).trim()); } catch { continue; }
          if (o.type === "delta") partes += o.text || "";
          else if (o.type === "state") estados.push(String(o.state));
          else if (o.type === "done") done = o;
          else if (o.type === "error") erro = String(o.error || "erro desconhecido");
        }
      }
    }
    return { texto: partes, done, erro, estados };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- helpers de interface (Playwright) ----------
// Erros que NÃO são do app: os avatares ficam em public/avatars/, pasta
// ignorada pelo git (.gitignore:7) e ausente num worktree limpo. O 404 desses
// arquivos é do ambiente de teste, não defeito do Gestor — é registrado à
// parte e NÃO falha o caso. Qualquer outro erro de console/página falha.
const assetAusente = url => /\/avatars\//.test(url || "");
function coletarErros(page) {
  const erros = [];
  const avisos = [];
  page.on("console", m => {
    if (m.type() === "error") {
      const loc = m.location() || {};
      const txt = `console.error: ${recorta(m.text(), 220)}${loc.url ? " @ " + loc.url : ""}`;
      if (/Failed to load resource/i.test(m.text() || "") && assetAusente(loc.url)) avisos.push(txt);
      else erros.push(txt);
    }
  });
  page.on("pageerror", e => erros.push(`pageerror: ${recorta(e?.message || String(e), 220)}`));
  page.on("requestfailed", r => {
    const f = r.failure();
    const txt = `requestfailed: ${r.url()} (${f ? f.errorText : "?"})`;
    if (assetAusente(r.url())) avisos.push(txt);
    else erros.push(txt);
  });
  erros.avisos = avisos;
  return erros;
}

async function entrarOuInjetar(page, context) {
  // tenta login pela própria tela; se não houver formulário, injeta o cookie
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60e3 });
  const temForm = await page.locator("#senha").count().catch(() => 0);
  if (temForm) {
    await page.fill("#senha", SENHA);
    await page.click("#btn");
    await page.waitForURL(u => !String(u.pathname).includes("login.html"), { timeout: 30e3 }).catch(() => {});
    await page.waitForLoadState("domcontentloaded").catch(() => {});
  }
  if (!(await page.locator("#btnStart").count().catch(() => 0))) {
    await context.addCookies([{ name: "jays_dev", value: tokenDispositivo, url: BASE }]);
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 60e3 });
  }
  return temForm ? "formulário de senha da tela de login" : "cookie de sessão injetado";
}

async function verificarStart(page) {
  const btn = page.locator("#btnStart");
  await btn.waitFor({ state: "visible", timeout: 30e3 });
  const visivel = await btn.isVisible();
  const box = await btn.boundingBox();
  const rotulo = await page.locator("#orbLabel").textContent().catch(() => "");
  const vp = page.viewportSize() || { width: 0, height: 0 };
  return { visivel, box, rotulo: String(rotulo || "").trim(), vp };
}

// ---------- casos ----------
const casos = [
  {
    nome: "A1",
    titulo: "Interface desktop: botão START visível e sem erros de console",
    async fn() {
      const browser = await chromium.launch();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "pt-BR" });
      const page = await context.newPage();
      const erros = coletarErros(page);
      const login = await entrarOuInjetar(page, context);
      await page.waitForTimeout(2500);
      const { visivel, box, rotulo } = await verificarStart(page);
      await page.screenshot({ path: path.join(DIR_EVID, "A1-desktop.png"), fullPage: false });
      await browser.close();
      const problemas = [];
      if (!visivel) problemas.push("botão #btnStart não está visível");
      if (!box) problemas.push("#btnStart sem caixa (boundingBox nulo)");
      if (rotulo && rotulo.toUpperCase() !== "START") problemas.push(`rótulo do orbe é "${rotulo}" (esperado START)`);
      if (erros.length) problemas.push(`${erros.length} erro(s) de console/página: ` + erros.slice(0, 5).join(" | "));
      if (problemas.length) throw new Error(problemas.join(" ; ") + ` [login via ${login}]`);
      return `login via ${login}; #btnStart visível em ${box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : "?"}; rótulo "${rotulo}"; 0 erros de console (${erros.avisos.length} 404 de avatar ignorado pelo git, fora do app); screenshot evidencias/e2e/A1-desktop.png`;
    },
  },
  {
    nome: "A2",
    titulo: "Interface celular (iPhone 13 e Pixel 7): START na viewport, PWA manifest e service worker",
    async fn() {
      const browser = await chromium.launch();
      const evidencias = [];
      const problemas = [];
      for (const nomeAparelho of ["iPhone 13", "Pixel 7"]) {
        const device = devices[nomeAparelho];
        const context = await browser.newContext({ ...device, locale: "pt-BR" });
        const page = await context.newPage();
        const erros = coletarErros(page);
        const login = await entrarOuInjetar(page, context);
        await page.waitForTimeout(2500);
        const { visivel, box, vp } = await verificarStart(page);
        const arquivo = path.join(DIR_EVID, "A2-" + nomeAparelho.replace(/\s+/g, "-") + ".png");
        await page.screenshot({ path: arquivo, fullPage: false });
        // rolagem horizontal
        const scroll = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
        if (scroll.scrollWidth > scroll.innerWidth + 1) problemas.push(`${nomeAparelho}: rolagem horizontal (scrollWidth ${scroll.scrollWidth} > innerWidth ${scroll.innerWidth})`);
        // START dentro da viewport
        const dentroDaViewport = !!box && box.y >= 0 && box.y + box.height <= vp.height + 1 && box.x >= 0 && box.x + box.width <= vp.width + 1;
        if (!visivel) problemas.push(`${nomeAparelho}: #btnStart não visível`);
        if (!dentroDaViewport) problemas.push(`${nomeAparelho}: #btnStart fora da viewport ${vp.width}x${vp.height} (caixa ${box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : "nula"})`);
        // manifest PWA
        const hrefManifest = await page.evaluate(() => document.querySelector('link[rel="manifest"]')?.getAttribute("href") || "");
        if (!hrefManifest) problemas.push(`${nomeAparelho}: sem <link rel="manifest">`);
        let manifest = null;
        if (hrefManifest) {
          const mr = await fetch(BASE + hrefManifest);
          if (mr.status !== 200) problemas.push(`${nomeAparelho}: manifest ${hrefManifest} respondeu HTTP ${mr.status}`);
          else {
            manifest = await mr.json().catch(() => null);
            if (!manifest || !manifest.name) problemas.push(`${nomeAparelho}: manifest sem "name"`);
            if (!manifest || !Array.isArray(manifest.icons) || !manifest.icons.length) problemas.push(`${nomeAparelho}: manifest sem "icons"`);
          }
        }
        // service worker registrado
        const sw = await page.evaluate(async () => {
          if (!("serviceWorker" in navigator)) return { ok: false, motivo: "navegador sem suporte a service worker" };
          const reg = await navigator.serviceWorker.getRegistration();
          if (!reg) return { ok: false, motivo: "nenhuma registration de service worker" };
          const pronto = await Promise.race([
            navigator.serviceWorker.ready.then(r => ({ scope: r.scope, ativo: !!r.active })),
            new Promise(r => setTimeout(() => r({ timeout: true }), 15000)),
          ]);
          return { ok: !pronto.timeout && !!pronto.ativo, scope: reg.scope, pronto };
        });
        if (!sw.ok) problemas.push(`${nomeAparelho}: service worker não registrado/ativo (${sw.motivo || "timeout de 15 s"})`);
        if (erros.length) problemas.push(`${nomeAparelho}: ${erros.length} erro(s) de console/página: ` + erros.slice(0, 4).join(" | "));
        evidencias.push(`${nomeApapelhoSafe(nomeAparelho)}: login ${login}; START visível=${visivel} dentro da viewport=${dentroDaViewport}; scrollWidth ${scroll.scrollWidth} <= innerWidth ${scroll.innerWidth}; manifest ${hrefManifest} HTTP 200 name="${manifest?.name || ""}" icons=${manifest?.icons?.length || 0}; service worker ok=${sw.ok} scope=${sw.scope || ""}; erros de console=${erros.length} (${erros.avisos.length} 404 de avatar ignorado pelo git); screenshot ${path.relative(RAIZ, arquivo)}`);
        await context.close();
      }
      await browser.close();
      if (problemas.length) throw new Error(problemas.join(" ; "));
      return evidencias.join(" | ");
    },
  },
  {
    nome: "B1",
    titulo: "Conversa por texto com modelo real",
    async fn() {
      const t0 = Date.now();
      const r = await chat("Quanto é 17 mais 25? Responda só com o número.", { timeoutMs: 120e3 });
      if (r.erro) throw new Error("o chat retornou erro: " + r.erro);
      const texto = (r.texto || "").trim();
      const final = String(r.done?.texto || "").trim();
      const evid = texto || final;
      if (!/42/.test(evid)) throw new Error(`resposta sem "42": ${recorta(evid, 300)}`);
      return `resposta contém 42 em ${Date.now() - t0} ms; modelo=${r.done?.modelo || r.done?.model || "?"}; estados=[${[...new Set(r.estados)].join(",")}]; texto="${recorta(evid, 160)}"`;
    },
  },
  {
    nome: "B2",
    titulo: "Execução real de comando pelo chat (arquivo criado no disco)",
    async fn() {
      const rand = Math.random().toString(36).slice(2, 8);
      const esperado = `CONFIRMA-${rand}`;
      const destino = path.join(dados, `e2e-b2-${rand}.txt`).replace(/\\/g, "/");
      const t0 = Date.now();
      const r = await chat(`Crie o arquivo ${destino} contendo exatamente o texto ${esperado}. Use a ferramenta de escrita de arquivos.`, { timeoutMs: 120e3 });
      if (r.erro) throw new Error("o chat retornou erro: " + r.erro);
      let precisaAutorizacao = false;
      let idsAprovados = [];
      const arquivoOk = () => {
        try { return fs.readFileSync(path.resolve(destino), "utf8").trim() === esperado; } catch { return false; }
      };
      const limite = Date.now() + 120e3;
      while (Date.now() < limite) {
        if (arquivoOk()) break;
        const pendentes = await apiGestor("/autorizacoes").catch(() => []);
        for (const ap of pendentes || []) {
          if (idsAprovados.includes(ap.id)) continue;
          idsAprovados.push(ap.id);
          precisaAutorizacao = true;
          await apiGestor(`/autorizacoes/${ap.id}/aprovar`, { method: "POST" }).catch(e => { throw new Error("falha ao aprovar autorização " + ap.id + ": " + e.message); });
        }
        if (arquivoOk()) break;
        await sleep(1500);
      }
      if (!arquivoOk()) {
        let existe = false;
        let conteudo = "";
        try { existe = fs.existsSync(path.resolve(destino)); conteudo = recorta(fs.readFileSync(path.resolve(destino), "utf8"), 200); } catch {}
        throw new Error(`arquivo não ficou com o conteúdo esperado após 120 s (existe=${existe}, conteúdo="${conteudo}"); resposta do chat="${recorta(r.texto, 300)}"; autorizações aprovadas=${idsAprovados.join(",") || "nenhuma"}`);
      }
      return `arquivo ${destino} criado com "${esperado}" em ${Date.now() - t0} ms; precisou de autorização=${precisaAutorizacao ? "sim (" + idsAprovados.join(",") + ")" : "não"}; resposta do chat="${recorta(r.texto, 200)}"`;
    },
  },
  {
    nome: "B3",
    titulo: "PowerShell real pelo chat (nome do computador)",
    async fn() {
      const esperado = os.hostname();
      const t0 = Date.now();
      const r = await chat("Use o PowerShell para me dizer o nome do computador (variável $env:COMPUTERNAME). Responda só o nome.", { timeoutMs: 120e3 });
      if (r.erro) throw new Error("o chat retornou erro: " + r.erro);
      const evid = (r.texto || String(r.done?.texto || "")).trim();
      if (!evid.toLowerCase().includes(esperado.toLowerCase())) {
        throw new Error(`resposta sem "${esperado}": ${recorta(evid, 300)}`);
      }
      return `resposta contém "${esperado}" (os.hostname()) em ${Date.now() - t0} ms; texto="${recorta(evid, 200)}"`;
    },
  },
];

function nomeApapelhoSafe(n) { return n; }

// ---------- execução ----------
const resultados = [];
const filtrados = casos.filter(c => !soSelecionados || soSelecionados.has(c.nome));

(async () => {
  fs.mkdirSync(DIR_EVID, { recursive: true });
  try {
    await iniciarServidor();
    console.log(`[e2e] servidor no ar em ${BASE} (dados temporários: ${dados})`);
    for (const caso of filtrados) {
      const t0 = Date.now();
      let passou = false;
      let detalhe = "";
      try {
        detalhe = await caso.fn();
        passou = true;
      } catch (e) {
        detalhe = "FALHOU: " + (e?.message || String(e));
      }
      const duracao = Date.now() - t0;
      resultados.push({ nome: caso.nome, titulo: caso.titulo, passou, duracaoMs: duracao, detalhe });
      console.log(`${passou ? "PASSOU" : "FALHOU"} — ${caso.nome} (${duracao} ms) ${passou ? "" : detalhe}`);
    }
  } catch (e) {
    resultados.push({ nome: "infra", titulo: "Servidor de teste", passou: false, duracaoMs: 0, detalhe: "FALHOU: " + (e?.message || String(e)) });
    console.error("FALHOU — infra: " + (e?.message || String(e)));
  } finally {
    pararServidor();
  }

  const aprovados = resultados.filter(r => r.passou).length;
  const resumo = { aprovados, total: resultados.length, falharam: resultados.length - aprovados };
  const saida = { data: new Date().toISOString(), casos: resultados, resumo };
  fs.mkdirSync(path.dirname(ARQ_RESULTADO), { recursive: true });
  fs.writeFileSync(ARQ_RESULTADO, JSON.stringify(saida, null, 2), "utf8");
  console.log(`\n[e2e] ${aprovados}/${resultados.length} casos passaram — resultado em ${path.relative(RAIZ, ARQ_RESULTADO)}`);
  if (logSrv.trim()) {
    try { fs.writeFileSync(path.join(DIR_EVID, "servidor.log"), logSrv, "utf8"); } catch {}
  }
  process.exit(resumo.falharam === 0 ? 0 : 1);
})();
