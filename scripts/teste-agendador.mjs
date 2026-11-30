// ============================================================
// Teste automatizado do agendador de automações (gestor/automations.js).
// Cobre o defeito de 29/11/2025:
//  (1) gestor/index.js chamava startScheduler() mesmo com GESTOR_SEM_MONITOR=1
//      (a verificação de integridade sobe uma cópia do servidor com uma CÓPIA
//      do banco de produção e o agendador disparava a automação "Monitoramento
//      Stickers LINE" de hora em hora, em paralelo com a produção);
//  (2) createAutomation aceitava comando PowerShell com caminho de unidade sem
//      barras ("C:UsersJUx.py"), que o Windows interpreta como unidade CURRENT
//      + nome relativo.
// Roda com banco temporário (GESTOR_DATA_DIR) e sem monitor, NUNCA toca nos
// dados reais. Uso: node scripts/teste-agendador.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-agendador-"));
process.env.GESTOR_SEM_MONITOR = "1";

const casos = [];
const caso = (nome, fn) => casos.push({ nome, fn });

// ---------- (a) gestor/index.js protege startScheduler() ----------
caso("gestor/index.js só chama startScheduler quando NÃO há GESTOR_SEM_MONITOR", () => {
  const src = fs.readFileSync(path.join(RAIZ, "gestor", "index.js"), "utf8");
  if (/^\s*startScheduler\(\);?\s*$/m.test(src)) {
    throw new Error("há uma chamada startScheduler() desprotegida (sem condição)");
  }
  const protegido = src.match(/if\s*\(\s*!process\.env\.GESTOR_SEM_MONITOR\s*\)\s*startScheduler\(\s*\)\s*;/);
  if (!protegido) throw new Error("não encontrei `if (!process.env.GESTOR_SEM_MONITOR) startScheduler();`");
  return "startScheduler() está dentro de if (!process.env.GESTOR_SEM_MONITOR)";
});

// ---------- (b) createAutomation rejeita caminho de unidade sem barras ----------
caso("createAutomation rejeita comando powershell com caminho sem barras", async () => {
  const { createAutomation } = await import("../gestor/automations.js");
  const base = {
    nome: "Teste caminho sem barras",
    objetivo: "verificar rejeição",
    agenda: { tipo: "intervalo", minutos: 60 },
    acao: { tipo: "powershell", comando: 'python -I "C:UsersJUx.py"' },
  };
  let erro = null;
  try { createAutomation(base, "teste"); }
  catch (e) { erro = e; }
  if (!erro) throw new Error("createAutomation ACEITOU o comando com caminho sem barras (deveria ter lançado erro)");
  if (!/caminho sem barras/i.test(erro.message)) {
    throw new Error(`erro pouco claro: "${erro.message}" (esperava menção a "caminho sem barras")`);
  }
  return `rejeitado com erro claro: "${erro.message}"`;
});

caso("createAutomation aceita comando powershell com caminho com barras", async () => {
  const { createAutomation, deleteAutomation } = await import("../gestor/automations.js");
  const a = createAutomation({
    nome: "Teste caminho com barras",
    objetivo: "verificar aceitação",
    agenda: { tipo: "intervalo", minutos: 60 },
    acao: { tipo: "powershell", comando: 'python -I "C:/Users/JU/x.py"' },
  }, "teste");
  if (!a?.id) throw new Error("createAutomation não devolveu a automação criada");
  if (!/C:\/Users\/JU\/x\.py/.test(a.acao)) throw new Error("comando gravado diferente do enviado: " + a.acao);
  deleteAutomation(a.id, "teste");
  return `aceito e gravado: ${a.acao}`;
});

let falhas = 0;
for (const c of casos) {
  try { const r = await c.fn(); console.log("PASSOU " + c.nome + (r ? " — " + r : "")); }
  catch (e) { falhas++; console.log("FALHOU " + c.nome + " — " + e.message); }
}

const { db } = await import("../gestor/db.js");
try { db.close(); } catch {}
try { fs.rmSync(process.env.GESTOR_DATA_DIR, { recursive: true, force: true }); } catch {}
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
