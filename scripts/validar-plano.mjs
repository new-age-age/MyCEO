// Valida o planejamento produzido por um executor para um projeto, antes da importação:
//  - <pasta>/docs/PLANO-ETAPAS.json: etapas completas (objetivo, critério, verificação), dependências
//    existentes e sem ciclo, tipo tarefa|usuario, agente com perfil em agentes/<id>.md
//  - <pasta>/docs/EQUIPE.md e ao menos 1 perfil em agentes/
// Não toca o banco de produção (GESTOR_DATA_DIR temporário). Saída 0 = aprovado.
// Uso: node scripts/validar-plano.mjs <pasta-do-projeto> [CODIGOS,JA,EXISTENTES]
import fs from "fs";
import os from "os";
import path from "path";

process.env.GESTOR_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jays-valplano-"));
process.env.GESTOR_SEM_MONITOR = "1";
const { problemasPlano } = await import("../gestor/plano.js");

const dir = path.resolve(process.argv[2] || ".");
const existentes = String(process.argv[3] || "").split(",").map(s => s.trim()).filter(Boolean);
const arq = path.join(dir, "docs", "PLANO-ETAPAS.json");
const probs = [];
let lista = null;
if (!fs.existsSync(arq)) probs.push("falta docs/PLANO-ETAPAS.json");
else { try { lista = JSON.parse(fs.readFileSync(arq, "utf8")); if (lista && !Array.isArray(lista)) lista = lista.etapas; } catch (e) { probs.push("JSON inválido: " + e.message); } }
if (!fs.existsSync(path.join(dir, "docs", "EQUIPE.md"))) probs.push("falta docs/EQUIPE.md");
const perfis = fs.existsSync(path.join(dir, "agentes")) ? fs.readdirSync(path.join(dir, "agentes")).filter(f => f.endsWith(".md")) : [];
if (!perfis.length) probs.push("nenhum perfil em agentes/*.md");
if (lista) probs.push(...problemasPlano(lista, { existentes, diretorio: dir }));
try { fs.rmSync(process.env.GESTOR_DATA_DIR, { recursive: true, force: true }); } catch {}
if (probs.length) {
  console.log(`PLANO REPROVADO (${probs.length} problema(s)):\n- ` + probs.join("\n- "));
  process.exit(1);
}
const tipos = lista.reduce((m, e) => (m[e.tipo || "tarefa"] = (m[e.tipo || "tarefa"] || 0) + 1, m), {});
const semDep = lista.filter(e => (e.tipo || "tarefa") === "tarefa" && !(Array.isArray(e.depende) ? e.depende : String(e.depende || "").split(",").filter(Boolean)).length);
console.log(`PLANO APROVADO: ${lista.length} etapas (${Object.entries(tipos).map(([k, v]) => v + " " + k).join(", ")}), ${perfis.length} perfis de agente, ${semDep.length} etapa(s) executável(is) de imediato: ${semDep.map(e => e.codigo).join(", ")}`);
process.exit(semDep.length ? 0 : 1);
