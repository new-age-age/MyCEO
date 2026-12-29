import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { freemem, homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

let child;
let starting;
let unload,users=0;
export function reservar(){ users++; clearTimeout(unload); return ()=>{users--; releaseVoiceModel()}; }
const apiKey = randomBytes(32).toString("hex");
export const localVoiceHeaders = () => ({ authorization: "Bearer " + apiKey });

export function prepareVoiceModel(cfg) {
  clearTimeout(unload);
  if (!cfg?.binary) return Promise.resolve();
  if (starting) return starting;
  starting = (async () => {
    const models = cfg.baseUrl + "/models";
    const ready = async () => {
      try {
        const r = await fetch(models, { headers: localVoiceHeaders(), signal: AbortSignal.timeout(2000) });
        return r.ok && (await r.json()).data?.some(m => m.id === cfg.model);
      } catch { return false; }
    };
    if (await ready()) return;
    let details = "";
    if (!child) {
      if (!existsSync(cfg.binary) || !existsSync(cfg.weights)) throw new Error("Arquivos do modelo local ausentes.");
      if (freemem() < 3.5 * 1024 ** 3) throw new Error("Memoria livre insuficiente para carregar o modelo local.");
      const port = new URL(cfg.baseUrl).port;
      const p = spawn(cfg.binary, ["-m", cfg.weights, "--alias", cfg.model, "--host", "127.0.0.1", "--port", port,
        "-c", "4096", "-t", "3", "-tb", "3", "-np", "1", "-ngl", "0", "-b", "256", "-ub", "128",
        "--no-repack", "--no-warmup", "--load-mode", "mmap", "--jinja", "--reasoning", "off", "--api-key", apiKey],
        { cwd: path.dirname(cfg.binary), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      p.stderr.on("data", data => { details = (details + data.toString()).slice(-1400); });
      child = p;
      const clear = () => { if (child === p) child = undefined; };
      p.once("error", clear);
      p.once("exit", clear);
    }
    const deadline = Date.now() + 75000;
    while (child && Date.now() < deadline) {
      if (await ready()) return;
      await delay(300);
    }
    child?.kill();
    if (details) console.error("[voz local] " + details);
    throw new Error("Não consegui iniciar o modelo local.");
  })().finally(() => { starting = undefined; });
  return starting;
}

export function releaseVoiceModel() {
  clearTimeout(unload);
  if(users)return;
  unload = setTimeout(() => { if(!users)child?.kill(); }, 300000);
  unload.unref();
}
process.once("exit", () => child?.kill());

const APPS = new Map([
  ["calculadora", { alvo: "calc.exe", processo: "CalculatorApp", nome: "Calculadora" }],
  ["bloco de notas", { alvo: "notepad.exe", processo: "notepad", nome: "Bloco de Notas" }],
  ["explorador de arquivos", { alvo: "explorer.exe", processo: "explorer", nome: "Explorador de Arquivos" }],
  ["paint", { alvo: "mspaint.exe", processo: "mspaint", nome: "Paint" }],
  ["chrome", { alvo: "chrome.exe", processo: "chrome", nome: "Chrome" }],
  ["edge", { alvo: "msedge.exe", processo: "msedge", nome: "Edge" }],
  ["powershell", { alvo: "powershell.exe", argumentos: "-NoProfile", processo: "powershell", nome: "PowerShell" }],
  ["claude", { app: "Claude", processo: "Claude", nome: "Claude Desktop" }],
  ["chatgpt", { app: "ChatGPT", processo: "ChatGPT", nome: "ChatGPT" }],
]);

const FOLDERS = new Map([
  ["downloads", "Downloads"],
  ["documentos", "Documents"],
  ["area de trabalho", "Desktop"],
]);

const PAGES = new Map([
  ["github", "github.com"], ["google", "www.google.com"], ["youtube", "www.youtube.com"],
  ["gmail", "mail.google.com"], ["chatgpt", "chatgpt.com"], ["claude", "claude.ai"],
]);

function normalizeCommand(text) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[,!?;]+/g, " ").trim().replace(/\.+$/, "").replace(/\s+/g, " ")
    .replace(/^(?:(?:oi|ola|gestor|entao|agora|por favor|voce pode|pode|eu quero que voce|quero que voce) )+/, "")
    .replace(/ (?:por favor|pra mim|para mim)$/, "")
    .replace(/\b(?:google chrome|crome|crom|gugou chrome)\b/g, "chrome")
    .replace(/\b(?:git hub|git-hub|git hubi|github ponto com|github\.com)\b/g, "github")
    .replace(/\b(?:(?:cloud|claude|claudio|claudia) (?:desktop|desk top|d[ei]sse que top))\b/g, "claude")
    .replace(/\b(?:windows )?power ?shell\b/g, "powershell")
    .replace(/\bchat ?g ?p ?t\b/g, "chatgpt")
    .replace(/\bmicrosoft edge\b/g, "edge");
}

function openTarget(target) {
  const browser = target.match(/\b(?:chrome|edge)\b/)?.[0];
  const key = target.replace(/ (?:no|do) (?:meu )?(?:pc|computador|windows)$/, "")
    .replace(/^(?:o |a |um |uma )?(?:app |aplicativo |programa |pasta (?:de )?)?/, "");
  const app = APPS.get(key);
  if (app) return ["abrir", app];
  if (FOLDERS.has(key)) return ["abrir", { alvo: path.join(homedir(), FOLDERS.get(key)), nome: key }];
  const site = key.replace(/\b(?:no|na|pelo|pelo navegador|pelo browser|usando o|com o) (?:navegador |browser )?(?:chrome|edge)\b/g, "")
    .replace(/\b(?:no navegador|navegador|a pagina do|a pagina da|pagina do|pagina da|site do|site da|o site do|o site da)\b/g, " ")
    .trim().replace(/^(?:e )?(?:o|a|do|da|no|na) /, "").trim();
  // O ASR pode abreviar um nome estrangeiro. So aceite a variante com navegador explicito.
  const nomeSite = browser && /^(?:gitu|gtu|gitub|git huby|git hubby|git hab)$/.test(site) ? "github" : site;
  const host = PAGES.get(nomeSite);
  if (host) {
    const navegador = APPS.get(browser || "chrome");
    return ["abrir", { ...navegador, argumentos: "https://" + host + "/", site: host }];
  }
  return ["indisponivel", {}];
}

export function voicePcAction(text) {
  const t = normalizeCommand(text);
  if (/^(?:voce |o gestor )?(?:tem acesso|esta conectado|consegue (?:acessar|controlar|mexer)) (?:ao |no |o |meu |seu )*(?:pc|computador|windows)$/.test(t)) {
    return ["recursos_pc", { acesso: true }];
  }
  const abrir = /^(?:abra|abre|abrir|abri|inicie|inicia|iniciar|acesse|acessa|entre|entra|vai|ir|quero abrir)\s+(.+)$/.exec(t);
  if (abrir) return openTarget(abrir[1]);
  const status = /^(?:(?:veja|verifica|verifique|confira|me diz|me diga) se )?(?:o |a )?(.+?) (?:esta |ta |ja esta |esta sendo )?(?:abert[oa]|rodando|em execucao|executando|ativo)(?: no (?:pc|computador))?$/.exec(t);
  const app = APPS.get(status?.[1]);
  if (app) return ["processos", { janela: app.processo, nome: app.nome }];
  if ((status && /\b(?:esta|ta|verifica|veja|confira)\b/.test(t)) || /^(?:o |a |e o |e a |you )?(?:powershell|chrome|github|chatgpt|claude|edge)$/.test(t)) {
    return ["esclarecer", {}];
  }
  if (/^(?:quais|mostra|mostre|lista|liste|que|o que).*\b(?:aplicativos|programas|janelas|apps)\b/.test(t)
    || /^(?:o )?que (?:tem |esta |ta )?aberto(?: no (?:meu )?(?:pc|computador))?$/.test(t)) {
    return ["processos", { janelas: true }];
  }
  const listar = /^(?:liste|lista|listar|mostre|mostra|veja)\s+(?:os\s+)?arquivos\s+(?:da pasta|de|do|da|em|no|na)\s+(downloads|documentos|area de trabalho)$/.exec(t);
  if (listar) return ["arquivo_ler", { caminho: path.join(homedir(), FOLDERS.get(listar[1])) }];
  if (/^(?:liste|lista|listar|mostre|mostra|verifique|quais sao)(?:\s+(?:os|todos os))?\s+processos\b/.test(t)) return ["processos", { resumo: true }];
  if (/\b(?:ram|memoria\b.{0,24}\b(?:pc|computador)|memoria (?:r[iãae]m|tem no|tem o|livre|disponivel|do pc|do computador|tem|resta|sobrou)|recursos do pc)\b/.test(t)
      && /^(?:verifi(?:que|car)|veja|mostr[ae]|me diga|como|quanto|quanta|qual|memoria|ram|recursos|consulte|checa|tem)\b/.test(t)) return ["recursos_pc", {}];
  return null;
}
