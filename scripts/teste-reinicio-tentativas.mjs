// Teste: reinício do servidor não consome tentativas do executor (até 5 reinícios por tarefa).
// Banco temporário (GESTOR_DATA_DIR), sem monitor. Uso: node scripts/teste-reinicio-tentativas.mjs
import fs from "fs"; import os from "os"; import path from "path";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jays-rein-"));
process.env.GESTOR_DATA_DIR = tmp; process.env.GESTOR_SEM_MONITOR = "1";
const { createTask, getTask, recoverTasks } = await import("../gestor/tasks.js");
const { db } = await import("../gestor/db.js");
let falhas = 0;
const ok = (c, m) => { console.log((c ? "PASSOU: " : "FALHOU: ") + m); if (!c) falhas++; };
const t = createTask({ titulo: "teste reinicio", objetivo: "x", executor: "claude_gratis", diretorio: tmp, max_tentativas: 3 });
const simula = () => {
  db.prepare("UPDATE tasks SET estado='recebida', tentativas=4, finalizado=NULL WHERE id=?").run(t.id);
  recoverTasks();
  return getTask(t.id);
};
let r = simula();
ok(r.estado === "fila" && r.tentativas === 3, `1º reinício com tentativas=4 (max 3) volta à fila com 3 (estado=${r.estado}, tent=${r.tentativas})`);
for (let i = 2; i <= 5; i++) r = simula();
ok(r.estado === "fila" && r.tentativas === 3, `5º reinício ainda devolve a tentativa (estado=${r.estado})`);
r = simula();
ok(r.estado === "interrompida" && !!r.finalizado, `6º reinício com tentativas esgotadas encerra, sem laço infinito (estado=${r.estado})`);
console.log(falhas ? "RESULTADO: FALHOU" : "RESULTADO: TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
