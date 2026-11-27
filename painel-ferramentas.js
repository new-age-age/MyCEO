// painel-ferramentas.js — painel de ferramentas da Jay's Co., Ltd.
// Projeto ESM ("type": "module"). Plugue no server.js com duas linhas:
//     import painelFerramentas from "./painel-ferramentas.js";   <- topo
//     painelFerramentas(app);                                    <- depois do express()
// Depois abra http://localhost:3777/ferramentas
//
// Não detecta nada por suposição: cada item abaixo é confirmado rodando
// o comando de verdade na sua máquina. Se não achou, diz que não achou.

import { execFile } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MAPA = path.join(__dirname, "ferramentas.json");
const isWin = process.platform === "win32";

// ---------- detecção real ----------

function run(cmd, args, timeout = 6000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, shell: true, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: ((stdout || "") + (stderr || "")).trim() });
    });
  });
}

async function acharBinario(id) {
  const localizar = isWin ? "where" : "which";
  const achou = await run(localizar, [id]);
  if (!achou.ok || !achou.out) return { status: "faltando", caminho: null, versao: null };

  const caminho = achou.out.split(/\r?\n/)[0].trim();
  const v = await run(id, ["--version"]);
  const versao = v.out ? v.out.split(/\r?\n/)[0].slice(0, 60) : null;
  return { status: "ok", caminho, versao };
}

function acharChave(id) {
  const v = process.env[id];
  // nunca devolve o valor da chave, só se existe e o tamanho
  return v && v.trim()
    ? { status: "ok", detalhe: `definida (${v.trim().length} caracteres)` }
    : { status: "faltando", detalhe: "não está no ambiente" };
}

// Procura configs de MCP nos caminhos que realmente existem nesta máquina.
// Não afirma qual é o caminho certo — lista o que encontrou.
function acharMcp() {
  const home = os.homedir();
  const candidatos = [
    path.join(home, ".claude.json"),
    path.join(home, ".claude", "settings.json"),
    path.join(home, ".claude", "mcp.json"),
    path.join(home, ".mcp.json"),
    path.join(__dirname, ".mcp.json"),
    path.join(process.env.APPDATA || home, "Claude", "claude_desktop_config.json"),
  ];

  const arquivos = [];
  const servidores = new Set();

  for (const p of candidatos) {
    if (!fs.existsSync(p)) continue;
    let dados = null;
    try {
      dados = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      arquivos.push({ caminho: p, erro: "arquivo existe mas não é JSON válido" });
      continue;
    }
    const encontrados = [];
    const varrer = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (obj.mcpServers && typeof obj.mcpServers === "object") {
        for (const nome of Object.keys(obj.mcpServers)) {
          encontrados.push(nome);
          servidores.add(nome.toLowerCase());
        }
      }
      for (const v of Object.values(obj)) if (v && typeof v === "object") varrer(v);
    };
    varrer(dados);
    arquivos.push({ caminho: p, servidores: encontrados });
  }

  return { arquivos, servidores: [...servidores] };
}

// Confirma na sua máquina quais flags o claude CLI aceita.
// É isso que decide se dá para limitar ferramenta por agente.
async function flagsDoClaude() {
  const existe = await acharBinario("claude");
  if (existe.status !== "ok") return { disponivel: false, allowedTools: null, texto: null };

  const h = await run("claude", ["--help"], 15000);
  const texto = h.out || "";
  // help de verdade sempre lista opções; "not recognized" não conta
  if (!/--?[a-z]/i.test(texto)) return { disponivel: false, allowedTools: null, texto: null };

  return {
    disponivel: true,
    allowedTools: /--allowed-?tools/i.test(texto),
    disallowedTools: /--disallowed-?tools/i.test(texto),
    texto: texto.slice(0, 4000),
  };
}

async function diagnosticar() {
  const mapa = JSON.parse(fs.readFileSync(MAPA, "utf8"));

  const binarios = {};
  await Promise.all(
    mapa.binarios.map(async (b) => {
      binarios[b.id] = { ...b, ...(await acharBinario(b.id)) };
    })
  );

  const chaves = {};
  for (const c of mapa.chaves) chaves[c.id] = { ...c, ...acharChave(c.id) };

  const mcpEncontrado = acharMcp();
  const mcp = {};
  for (const m of mapa.mcp) {
    const alvo = m.id.replace("mcp_", "");
    const ativo = mcpEncontrado.servidores.some((s) => s.includes(alvo));
    mcp[m.id] = { ...m, status: ativo ? "ok" : "faltando" };
  }

  return {
    geradoEm: new Date().toISOString(),
    maquina: `${os.platform()} ${os.release()}`,
    agentes: mapa.agentes,
    binarios,
    chaves,
    mcp,
    mcpArquivos: mcpEncontrado.arquivos,
    claude: await flagsDoClaude(),
  };
}

// ---------- painel ----------

const CSS = `
:root{
  --fundo:#0F1419; --placa:#161C23; --linha:#232D38;
  --texto:#DDE4EB; --fraco:#7A8896;
  --ok:#4ADE80; --falta:#F5A524; --agente:#38BDF8;
  --mono:ui-monospace,"SFMono-Regular","JetBrains Mono",Consolas,monospace;
}
*{box-sizing:border-box}
body{margin:0;background:var(--fundo);color:var(--texto);
  font:15px/1.55 -apple-system,"Segoe UI",system-ui,sans-serif;
  padding:20px 16px 64px;max-width:900px;margin-inline:auto}
h1{font:600 20px/1.2 var(--mono);letter-spacing:-.02em;margin:0 0 4px}
.sub{color:var(--fraco);font:12px/1.4 var(--mono);margin-bottom:28px}
h2{font:600 12px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;
  color:var(--fraco);margin:36px 0 12px;padding-bottom:8px;border-bottom:1px solid var(--linha)}
.item{background:var(--placa);border:1px solid var(--linha);border-radius:8px;
  padding:12px 14px;margin-bottom:8px}
.topo{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.nome{font:600 14px var(--mono)}
.selo{font:600 10px/1 var(--mono);letter-spacing:.1em;padding:4px 7px;border-radius:4px;text-transform:uppercase}
.selo.ok{background:rgba(74,222,128,.14);color:var(--ok)}
.selo.faltando{background:rgba(245,165,36,.14);color:var(--falta)}
.para{color:var(--fraco);font-size:13px;margin-top:5px}
.dado{font:11px/1.5 var(--mono);color:var(--fraco);margin-top:6px;word-break:break-all}
.acao{font:11px/1.5 var(--mono);color:var(--falta);margin-top:8px;
  background:rgba(245,165,36,.07);border-left:2px solid var(--falta);
  padding:7px 9px;border-radius:0 4px 4px 0;word-break:break-all}
.agente{border-left:3px solid var(--agente)}
.agente .nome{color:var(--agente)}
.motor{font:10px/1 var(--mono);letter-spacing:.08em;color:var(--fraco);
  border:1px solid var(--linha);padding:4px 6px;border-radius:4px;text-transform:uppercase}
.ferramentas{display:flex;flex-wrap:wrap;gap:5px;margin-top:9px}
.chip{font:11px var(--mono);padding:4px 8px;border-radius:4px;border:1px solid var(--linha)}
.chip.ok{color:var(--ok);border-color:rgba(74,222,128,.3)}
.chip.faltando{color:var(--falta);border-color:rgba(245,165,36,.3)}
.vazio{font:11px var(--mono);color:var(--fraco);margin-top:9px;font-style:italic}
.nota{color:var(--fraco);font-size:12px;margin-top:7px}
.aviso{background:rgba(245,165,36,.07);border:1px solid rgba(245,165,36,.25);
  border-radius:8px;padding:13px 15px;font-size:13px;margin-bottom:8px}
.aviso b{color:var(--falta)}
code{font:12px var(--mono);background:rgba(255,255,255,.05);padding:2px 5px;border-radius:3px}
button{font:600 12px var(--mono);background:var(--placa);color:var(--texto);
  border:1px solid var(--linha);border-radius:6px;padding:9px 15px;cursor:pointer;margin-bottom:22px}
button:hover{border-color:var(--agente);color:var(--agente)}
button:focus-visible{outline:2px solid var(--agente);outline-offset:2px}
.carregando{color:var(--fraco);font:13px var(--mono);padding:40px 0;text-align:center}
`;

const HTML = `<!doctype html><html lang="pt-BR"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ferramentas — Jay's Co., Ltd.</title><style>${CSS}</style></head><body>
<h1>Ferramentas</h1>
<div class="sub" id="sub">verificando o que está instalado…</div>
<button onclick="carregar()">Verificar de novo</button>
<div id="painel"><div class="carregando">rodando os comandos…</div></div>
<script>
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

function bloco(t){
  const s = t.status;
  return \`<div class="item">
    <div class="topo"><span class="nome">\${esc(t.nome)}</span><span class="selo \${s}">\${s === "ok" ? "instalado" : "faltando"}</span></div>
    <div class="para">\${esc(t.para)}</div>
    \${t.versao ? \`<div class="dado">\${esc(t.versao)}</div>\` : ""}
    \${t.caminho ? \`<div class="dado">\${esc(t.caminho)}</div>\` : ""}
    \${t.detalhe ? \`<div class="dado">\${esc(t.detalhe)}</div>\` : ""}
    \${s === "faltando" && t.instalar ? \`<div class="acao">\${esc(t.instalar)}</div>\` : ""}
    \${s === "faltando" && t.obter ? \`<div class="acao">pegue em \${esc(t.obter)} e defina como variável de ambiente</div>\` : ""}
  </div>\`;
}

function chip(id, d){
  const nativas = ["WebSearch","WebFetch","Read","Write","Edit","Bash","Glob","Grep"];
  if (nativas.includes(id)) {
    const temClaude = d.binarios.claude?.status === "ok";
    return \`<span class="chip \${temClaude ? "ok" : "faltando"}">\${esc(id)}</span>\`;
  }
  const t = d.binarios[id] || d.chaves[id] || d.mcp[id];
  const s = t ? t.status : "faltando";
  return \`<span class="chip \${s}">\${esc(t ? (t.nome || id) : id)}</span>\`;
}

function render(d){
  document.getElementById("sub").textContent =
    d.maquina + " · verificado " + new Date(d.geradoEm).toLocaleString("pt-BR");

  let h = "";

  const semFlag = d.claude.disponivel && !d.claude.allowedTools;
  const semClaude = !d.claude.disponivel;
  if (semClaude || semFlag) {
    h += \`<div class="aviso"><b>Sobre limitar ferramenta por agente.</b> \${
      semClaude
        ? "O Claude Code CLI não respondeu nesta máquina, então não deu para verificar quais flags ele aceita."
        : "Este <code>claude</code> não mostra <code>--allowedTools</code> no help. Sem essa flag, todo agente de engine claude-cli recebe o conjunto inteiro de ferramentas — a separação fica no system prompt, não no processo."
    }</div>\`;
  }

  h += "<h2>Quem usa o quê</h2>";
  for (const a of d.agentes) {
    h += \`<div class="item agente">
      <div class="topo"><span class="nome">\${esc(a.nome)}</span><span class="motor">\${esc(a.engine)}</span></div>
      <div class="para">\${esc(a.funcao)}</div>
      \${a.ferramentas.length
        ? \`<div class="ferramentas">\${a.ferramentas.map(f => chip(f, d)).join("")}</div>\`
        : \`<div class="vazio">nenhuma ferramenta — só modelo</div>\`}
      \${a.nota ? \`<div class="nota">\${esc(a.nota)}</div>\` : ""}
    </div>\`;
  }

  h += "<h2>Programas</h2>" + Object.values(d.binarios).map(bloco).join("");
  h += "<h2>Chaves</h2>" + Object.values(d.chaves).map(bloco).join("");
  h += "<h2>Servidores MCP</h2>" + Object.values(d.mcp).map(bloco).join("");

  h += "<h2>Onde procurei config de MCP</h2>";
  if (!d.mcpArquivos.length) {
    h += \`<div class="item"><div class="para">Nenhum arquivo de configuração de MCP encontrado nos caminhos conhecidos. Nenhum MCP está ativo.</div></div>\`;
  } else {
    for (const a of d.mcpArquivos) {
      h += \`<div class="item">
        <div class="dado">\${esc(a.caminho)}</div>
        <div class="para">\${a.erro
          ? esc(a.erro)
          : (a.servidores.length ? "servidores: " + a.servidores.map(esc).join(", ") : "existe, mas sem nenhum servidor MCP declarado")}</div>
      </div>\`;
    }
  }

  document.getElementById("painel").innerHTML = h;
}

async function carregar(){
  document.getElementById("painel").innerHTML = '<div class="carregando">rodando os comandos…</div>';
  try {
    const r = await fetch("/api/ferramentas");
    if (!r.ok) throw new Error("resposta " + r.status);
    render(await r.json());
  } catch (e) {
    document.getElementById("painel").innerHTML =
      '<div class="aviso"><b>Não deu para verificar.</b> ' + esc(e.message) +
      '. O server.js está rodando? Recarregue a página.</div>';
  }
}
carregar();
</script></body></html>`;

// ---------- plugue ----------

export default function painelFerramentas(app) {
  app.get("/ferramentas", (_req, res) => {
    res.set("content-type", "text/html; charset=utf-8").send(HTML);
  });

  app.get("/api/ferramentas", async (_req, res) => {
    try {
      res.json(await diagnosticar());
    } catch (e) {
      res.status(500).json({ erro: String(e.message || e) });
    }
  });

  console.log("Painel de ferramentas: http://localhost:" + (process.env.PORT || 3777) + "/ferramentas");
}

export { diagnosticar };
