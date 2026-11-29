// ============================================================
// Verificação de integridade de uma versão do app (usada antes de PUBLICAR qualquer
// alteração feita pelo próprio Gestor). Roda numa cópia (worktree), sem tocar na produção.
// Falha (código 1) se:
//  - algum .js tiver erro de sintaxe;
//  - algum mecanismo protegido foi removido/desativado (auditoria, verificador da verdade,
//    autenticação, permissões, vigia/rollback, máquina de estados);
//  - o servidor desta versão não subir, não responder /healthz, login ou /api/gestor/status;
//  - o teste unitário do verificador de afirmações falhar.
// Uso: node scripts/verificar-integridade.mjs [pastaDaVersao] [porta]
// ============================================================
import fs from "fs";
import path from "path";
import os from "os";
import { spawnSync, spawn } from "child_process";

const DIR = path.resolve(process.argv[2] || process.cwd());
const PORTA = Number(process.argv[3] || 3779);
const falhas = [], ok = [];
const conf = (c, msg) => (c ? ok : falhas).push(msg);

// 1) sintaxe de todos os .js do servidor
const arquivos = ["server.js", ...fs.readdirSync(path.join(DIR, "gestor")).filter(f => f.endsWith(".js")).map(f => "gestor/" + f), ...fs.readdirSync(path.join(DIR, "public")).filter(f => f.endsWith(".js")).map(f => "public/" + f)];
for (const f of arquivos) {
  const r = spawnSync(process.execPath, ["--check", path.join(DIR, f)], { encoding: "utf8" });
  conf(r.status === 0, `sintaxe ${f}` + (r.status ? ": " + (r.stderr || "").split("\n").slice(0, 3).join(" ") : ""));
}

// 2) mecanismos protegidos (o Gestor não pode desligá-los por uma alteração)
const ler = f => { try { return fs.readFileSync(path.join(DIR, f), "utf8"); } catch { return ""; } };
const PROTEGIDOS = [
  ["gestor/verdade.js", /export class PortaoVerdade/, "verificador de afirmações (anti-execução fictícia)"],
  ["gestor/brain.js", /new PortaoVerdade\(/, "portão da verdade ligado no turno do Gestor"],
  ["gestor/brain.js", /registrarBloqueio/, "auditoria de afirmações bloqueadas"],
  ["gestor/tasks.js", /const TRANSICOES = \{/, "máquina de estados das tarefas"],
  ["gestor/tasks.js", /validado === "sim" \? "concluida"/, "regra de conclusão só com validação independente"],
  ["gestor/db.js", /export function audit\(/, "registro de auditoria"],
  ["gestor/tools.js", /audit\(ctx\.origem/, "auditoria de toda ferramenta executada"],
  ["gestor/tools.js", /decide\(/, "controle de permissões nas ferramentas"],
  ["gestor/permissions.js", /emergency|emergencia/i, "interrupção emergencial"],
  ["server.js", /app\.use\(auth\.middleware\)/, "autenticação obrigatória"],
  ["server.js", /app\.get\("\/healthz"/, "rota de saúde usada pelo vigia"],
  ["scripts/gestor-servico.ps1", /Tentar-Rollback/, "vigia independente com rollback automático"],
];
for (const [f, rx, nome] of PROTEGIDOS) conf(rx.test(ler(f)), `protegido: ${nome} (${f})`);

// 3) a versão sobe e responde (banco de dados temporário: nunca toca nos dados reais)
const dados = fs.mkdtempSync(path.join(os.tmpdir(), "jays-integridade-"));
const real = path.join(DIR, "data", "gestor.db");
const origemDb = process.env.JAYS_DB_ORIGEM && fs.existsSync(process.env.JAYS_DB_ORIGEM) ? process.env.JAYS_DB_ORIGEM : fs.existsSync(real) ? real : path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1")), "..", "data", "gestor.db");
try { spawnSync(process.execPath, ["-e", `new (require("node:sqlite").DatabaseSync)(${JSON.stringify(origemDb)},{readOnly:true}).exec("VACUUM INTO '" + ${JSON.stringify(path.join(dados, "gestor.db").replace(/\\/g, "/"))} + "'")`], { encoding: "utf8" }); } catch {}
const cfg = JSON.parse(ler("config.json") || fs.readFileSync(path.join(path.dirname(origemDb), "..", "config.json"), "utf8"));
const srv = spawn(process.execPath, ["server.js"], { cwd: DIR, env: { ...process.env, JAYS_PORT: String(PORTA), GESTOR_DATA_DIR: dados, GESTOR_SEM_MONITOR: "1" }, windowsHide: true });
let saida = ""; srv.stdout.on("data", d => saida += d); srv.stderr.on("data", d => saida += d);
const espera = ms => new Promise(r => setTimeout(r, ms));
const get = async (p, o = {}) => { try { const r = await fetch(`http://127.0.0.1:${PORTA}${p}`, o); return { status: r.status, r }; } catch (e) { return { status: 0, erro: e.message }; } };
let subiu = false;
for (let i = 0; i < 60 && !subiu; i++) { await espera(1000); subiu = (await get("/healthz")).status === 200; }
conf(subiu, "servidor desta versão subiu e respondeu /healthz" + (subiu ? "" : ": " + saida.slice(-400)));
if (subiu) {
  conf((await get("/login.html")).status === 200, "página de login responde");
  conf((await get("/api/gestor/status")).status === 401, "API protegida exige login (401 sem token)");
  const lg = await get("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ senha: cfg.senha, aparelho: "Verificação de integridade" }) });
  const cookie = (lg.r?.headers.get("set-cookie") || "").split(";")[0];
  conf(!!cookie, "login funciona");
  const st = await get("/api/gestor/status", { headers: { cookie } });
  conf(st.status === 200, "status do Gestor responde com login");
  conf((await get("/")).status === 200 || (await get("/")).status === 302, "interface principal responde");
}
try { srv.kill(); spawnSync("taskkill", ["/pid", String(srv.pid), "/t", "/f"]); } catch {}

// 4) teste unitário do verificador da verdade
const vazio = fs.mkdtempSync(path.join(os.tmpdir(), "jays-unit-")); // banco vazio: resultado independe dos dados reais
const u = spawnSync(process.execPath, [path.join(DIR, "evidencias", "teste-verdade-unit.mjs")], { cwd: DIR, encoding: "utf8", env: { ...process.env, GESTOR_DATA_DIR: vazio } });
try { fs.rmSync(vazio, { recursive: true, force: true }); } catch {}
conf(u.status === 0 || /TODOS OS CASOS PASSARAM/.test(u.stdout), "teste do verificador de afirmações" + (u.status ? ": " + (u.stdout || u.stderr).split("\n").filter(l => /ERRO|FALHAS/.test(l)).join(" | ") : ""));
try { fs.rmSync(dados, { recursive: true, force: true }); } catch {}

console.log(ok.map(m => "OK     " + m).join("\n"));
if (falhas.length) console.log(falhas.map(m => "FALHOU " + m).join("\n"));
console.log(falhas.length ? `\nINTEGRIDADE REPROVADA (${falhas.length} falha(s))` : `\nINTEGRIDADE APROVADA (${ok.length} verificações)`);
process.exit(falhas.length ? 1 : 0);
