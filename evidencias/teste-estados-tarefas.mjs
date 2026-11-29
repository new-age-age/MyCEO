// Teste da MÁQUINA DE ESTADOS e das EVIDÊNCIAS das tarefas, criadas pelo próprio Gestor
// (fala → brain.turn → ferramenta tarefa_criar → fila → executor real → validação independente).
// Uso: node evidencias/teste-estados-tarefas.mjs   (instância de teste na porta 3778)
import fs from "fs";
import path from "path";
import os from "os";

const BASE = "http://127.0.0.1:3778";
const RAIZ = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..");
const ROTEIRO = path.join(RAIZ, "evidencias", "roteiro-llm.json");
const cfg = JSON.parse(fs.readFileSync(path.join(RAIZ, "config.json"), "utf8"));
const SO = process.argv[2] || ""; // filtro opcional de casos

let cookie = "";
const api = async (p, opt = {}) => { const r = await fetch(BASE + "/api/gestor" + p, { ...opt, headers: { "content-type": "application/json", cookie } }); return r.json(); };
async function login() {
  const r = await fetch(BASE + "/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ senha: cfg.senha, aparelho: "Teste de estados (automatizado)" }) });
  cookie = (r.headers.get("set-cookie") || "").split(";")[0];
}
async function chat(texto) {
  const r = await fetch(BASE + "/api/gestor/chat", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ texto }) });
  let s = ""; for await (const ch of r.body) s += new TextDecoder().decode(ch);
  return s.split("\n\n").filter(p => p.startsWith("data: ")).map(p => JSON.parse(p.slice(6))).filter(e => e.type === "delta").map(e => e.text).join("");
}
const dados = j => j.dados ?? j.data ?? j;
async function esperarFim(id, limiteMs) {
  const fim = ["concluida", "nao_confirmada", "falhou", "bloqueada", "cancelada", "interrompida"];
  const t0 = Date.now();
  for (;;) {
    const t = dados(await api("/tarefas/" + id));
    if (fim.includes(t.estado) || Date.now() - t0 > limiteMs) return t;
    await new Promise(r => setTimeout(r, 2000));
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const resultados = [];
async function caso(nome, tarefa, esperado, limiteMs = 240000) {
  if (SO && !nome.includes(SO)) return;
  fs.writeFileSync(ROTEIRO, JSON.stringify([{ text: "Vou registrar a tarefa.", tool_calls: [{ name: "tarefa_criar", args: tarefa }] }, { text: "Tarefa registrada e na fila." }]));
  const resp = await chat("Gestor, faça: " + tarefa.titulo);
  await sleep(500);
  const lista = dados(await api("/tarefas"));
  const t0 = lista.find(t => t.titulo === tarefa.titulo);
  if (!t0) { resultados.push({ caso: nome, ok: false, motivo: "tarefa não foi criada pelo Gestor", resposta: resp }); console.log("FALHOU", nome, "— tarefa não criada"); return; }
  const t = await esperarFim(t0.id, limiteMs);
  const trans = (t.eventos || []).filter(e => e.tipo === "estado").map(e => e.texto.split(":")[0]);
  let ev = {}; try { ev = JSON.parse(t.evidencias || "{}"); } catch {}
  const problemas = [];
  if (t.estado !== esperado.estado) problemas.push(`estado final ${t.estado}, esperado ${esperado.estado}`);
  for (const passo of esperado.passa || []) if (!trans.some(x => x.trim().endsWith("→ " + passo))) problemas.push("não passou por " + passo);
  if (esperado.evid) for (const k of esperado.evid) if (!(k in ev)) problemas.push("sem evidência " + k);
  if (esperado.extra) { const m = esperado.extra(t, ev); if (m !== true) problemas.push(m); }
  const ok = !problemas.length;
  resultados.push({ caso: nome, ok, id: t.id, estado: t.estado, transicoes: trans, veredito: t.veredito, evidencias: ev, problemas, respostaDoGestor: resp });
  console.log(`${ok ? "PASSOU" : "FALHOU"}  ${nome}\n        ${t.id}: ${trans.join("  |  ")}\n        veredito: ${String(t.veredito).slice(0, 160)}${problemas.length ? "\n        problemas: " + problemas.join("; ") : ""}`);
}

await login();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jays-estados-"));
const marca = "MARCA-" + Date.now();

await caso("A. PowerShell com validação que passa → concluída e verificada",
  { executor: "powershell", titulo: "teste-estados A " + marca, diretorio: dir, objetivo: `Set-Content -Path a.txt -Value '${marca}'`, verificacao: `if ((Get-Content a.txt) -eq '${marca}') { exit 0 } else { exit 1 }` },
  { estado: "concluida", passa: ["executando", "verificando", "concluida"], evid: ["comandos", "arquivos", "validacao", "resultado_validacao"] });

await caso("B. PowerShell que falha (código 3) → falhou, nunca concluída",
  { executor: "powershell", titulo: "teste-estados B " + marca, diretorio: dir, objetivo: "Write-Output 'vou falhar'; exit 3" },
  { estado: "falhou", passa: ["executando", "verificando", "falhou"], extra: t => t.codigo_retorno !== 0 || "código de retorno não registrado" });

await caso("C. Claude Code (modelos gratuitos) cria arquivo, validação independente → concluída",
  { executor: "claude_gratis", titulo: "teste-estados C " + marca, diretorio: dir, objetivo: `Crie o arquivo c.txt nesta pasta contendo exatamente o texto ${marca} (sem mais nada). Não faça mais nada.`, criterio: "c.txt existe com o texto exato", verificacao: `if ((Get-Content c.txt -Raw).Trim() -eq '${marca}') { exit 0 } else { exit 1 }` },
  { estado: "concluida", passa: ["enviada", "recebida", "executando", "verificando", "concluida"], evid: ["envio", "recebimento", "processo", "arquivos", "validacao"] }, 420000);

await caso("D. Executor diz que terminou, mas sem validação independente → NÃO confirmada",
  { executor: "claude_gratis", titulo: "teste-estados D " + marca, diretorio: dir, objetivo: "Responda apenas: quanto é 7 vezes 6? Não altere arquivos." },
  { estado: "nao_confirmada", passa: ["enviada", "verificando", "nao_confirmada"] }, 420000);

await caso("E. Codex (ChatGPT Plus) recebe, executa e cria arquivo; validação independente → concluída",
  { executor: "codex", titulo: "teste-estados E " + marca, diretorio: dir, objetivo: `Crie o arquivo e.txt nesta pasta contendo exatamente o texto ${marca}-codex (sem mais nada). Não faça mais nada.`, criterio: "e.txt existe com o texto exato", verificacao: `if ((Get-Content e.txt -Raw).Trim() -eq '${marca}-codex') { exit 0 } else { exit 1 }` },
  { estado: "concluida", passa: ["enviada", "recebida", "executando", "verificando", "concluida"], evid: ["envio", "recebimento", "arquivos", "validacao"] }, 600000);

fs.rmSync(dir, { recursive: true, force: true });
const passou = resultados.filter(r => r.ok).length;
fs.writeFileSync(path.join(RAIZ, "evidencias", `resultado-teste-estados${SO ? "-" + SO.replace(/\W/g, "") : ""}.json`), JSON.stringify({ quando: new Date().toISOString(), passou, total: resultados.length, resultados }, null, 2));
console.log(`\n${passou}/${resultados.length} casos passaram.`);
process.exit(passou === resultados.length ? 0 : 1);
