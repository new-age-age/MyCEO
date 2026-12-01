// ============================================================
// Teste unitário: execução obrigatória quando o usuário pede explicitamente
// Usa GESTOR_LLM_FAKE para roteiro determinístico sem chamar LLM real
// Roda com banco temporário (GESTOR_DATA_DIR), sem monitor, NÃO toca dados reais
// Uso: node scripts/teste-execucao-obrigatoria.mjs
// ============================================================
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-execucao-"));
process.env.GESTOR_DATA_DIR = tmp;
process.env.GESTOR_SEM_MONITOR = "1";
process.env.GESTOR_LLM_FAKE = path.join(tmp, "llm-roteiro.json");

// Roteiro: 1ª resposta = inventa valor (SEM tool call), 2ª resposta = tool call real, 3ª = hostname real
const roteiro = [
  { text: "JU-PC" }, // modelo inventa resposta sem executar
  { tool_calls: [{ name: "powershell", args: { comando: "$env:COMPUTERNAME", timeout: 5000 } }] },
  { text: "JU-PC" }, // resultado real do powershell
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro));

const { gestorTurn } = await import("../gestor/brain.js");
const { db } = await import("../gestor/db.js");

console.log("=== TESTE 1: Execução obrigatória detectada (primeiro turno mente, segundo executa) ===");
const r1 = await gestorTurn({
  userText: "Execute o PowerShell e me diga o $env:COMPUTERNAME",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (!r1.texto.includes("JU-PC")) {
  console.log("FALHOU: esperava hostname real na resposta final, veio:", r1.texto);
  process.exit(1);
}
if (r1.ferramentas.length !== 1 || r1.ferramentas[0].nome !== "powershell") {
  console.log("FALHOU: esperava 1 tool call 'powershell', veio:", JSON.stringify(r1.ferramentas));
  process.exit(1);
}
console.log("PASSOU: resposta final =", r1.texto, "; tools =", r1.ferramentas.map(u => u.nome).join(","));

// ============================================================
// TESTE 2: Mesmo padrão, mas modelo NÃO executa nem na correção
// ============================================================
console.log("\n=== TESTE 2: Modelo não executa nem após correção (resposta honesta) ===");
const roteiro2 = [
  { text: "JU-PC" }, // 1ª: inventa
  { text: "Já fiz isso" }, // 2ª: finge que fez (sem tool call)
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro2));

const r2 = await gestorTurn({
  userText: "Rode o comando $env:COMPUTERNAME no PowerShell",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (!r2.texto.includes("Não executei") && !r2.texto.includes("nenhuma foi acionada")) {
  console.log("FALHOU: esperava resposta honesta de não execução, veio:", r2.texto);
  process.exit(1);
}
if (r2.ferramentas.length !== 0) {
  console.log("FALHOU: não deveria ter tool calls, veio:", r2.ferramentas);
  process.exit(1);
}
console.log("PASSOU: resposta honesta =", r2.texto);

// ============================================================
// TESTE 3: NÃO exige execução — pergunta sem verbo de execução
// ============================================================
console.log("\n=== TESTE 3: Pergunta sem exigência de execução (não deve forçar tool call) ===");
const roteiro3 = [
  { text: "O hostname é JU-PC." }, // resposta direta, sem tool call
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro3));

const r3 = await gestorTurn({
  userText: "Qual é o nome do computador?",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (r3.ferramentas.length > 0) {
  console.log("FALHOU: não deveria chamar ferramenta para pergunta, veio:", r3.ferramentas);
  process.exit(1);
}
console.log("PASSOU: resposta sem tool call =", r3.texto);

// ============================================================
// TESTE 4: Frase condicional — "se quiser", "pode" — NÃO exige execução
// ============================================================
console.log("\n=== TESTE 4: Frase condicional não dispara execução obrigatória ===");
const roteiro4 = [
  { text: "Se quiser, posso rodar." },
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro4));

const r4 = await gestorTurn({
  userText: "Se quiser, pode rodar $env:COMPUTERNAME?",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (r4.ferramentas.length > 0) {
  console.log("FALHOU: condicional não deve exigir execução, veio:", r4.ferramentas);
  process.exit(1);
}
console.log("PASSOU: condicional não forçou tool call =", r4.texto);

// ============================================================
// TESTE 5: "Não use PowerShell" — NEGAÇÃO explícita
// ============================================================
console.log("\n=== TESTE 5: Negação explícita 'não use' não dispara execução ===");
const roteiro5 = [
  { text: "Entendido, não vou usar." },
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro5));

const r5 = await gestorTurn({
  userText: "Não use o PowerShell, só me diga o que sabe",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (r5.ferramentas.length > 0) {
  console.log("FALHOU: negação não deve exigir execução, veio:", r5.ferramentas);
  process.exit(1);
}
console.log("PASSOU: negação não forçou tool call =", r5.texto);

// ============================================================
// TESTE 6: "Use o PowerShell" — execução explícita com "use"
// ============================================================
console.log("\n=== TESTE 6: 'Use o PowerShell' dispara execução obrigatória ===");
const roteiro6 = [
  { text: "JU-PC" }, // inventa
  { tool_calls: [{ name: "powershell", args: { comando: "$env:COMPUTERNAME", timeout: 5000 } }] },
  { text: "JU-PC" },
];
fs.writeFileSync(process.env.GESTOR_LLM_FAKE, JSON.stringify(roteiro6));

const r6 = await gestorTurn({
  userText: "Use o PowerShell para pegar o COMPUTERNAME",
  canal: "texto",
  origem: "ceo:teste",
  permitidas: ["powershell"],
});

if (!r6.texto.includes("JU-PC") || r6.ferramentas.length !== 1) {
  console.log("FALHOU: 'Use o PowerShell' deveria forçar execução real", r6);
  process.exit(1);
}
console.log("PASSOU: 'Use o PowerShell' forçou execução real");

// ============================================================
// Limpeza
// ============================================================
try {
  for (const t of db.prepare("SELECT id FROM tasks").all()) {
    try { db.prepare("DELETE FROM tasks WHERE id=?").run(t.id); } catch {}
  }
  db.close();
} catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

console.log("\n=== TODOS OS CASOS PASSARAM ===");