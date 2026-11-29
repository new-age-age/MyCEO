// Teste unitário do verificador de afirmações (gestor/verdade.js)
import { checarFrase, PortaoVerdade } from "../gestor/verdade.js";
const casos = [
  ["Mandei a tarefa pro Claude Code agora.", [], true],
  ["Vou mandar isso pro Claude Code.", [], false],
  ["Criei o arquivo teste.txt na área de trabalho.", [], true],
  ["Criei o arquivo teste.txt na área de trabalho.", [{ nome: "arquivo_escrever", ok: true }], false],
  ["Abri o Chrome para você.", [{ nome: "abrir", ok: false }], true],
  ["Ainda não executei isso.", [], false],
  ["Quer que eu abra o navegador?", [], false],
  ["Pronto, está tudo feito.", [], true],
  ["Você tem 8 projetos ativos.", [], false],
  ["Executei o comando e deu certo.", [], true],
  ["Executei o comando e deu certo.", [{ nome: "powershell", ok: true }], false],
];
let falhas = 0;
for (const [f, u, esperaBloq] of casos) {
  const bloq = !!checarFrase(f, u);
  if (bloq !== esperaBloq) falhas++;
  console.log(bloq === esperaBloq ? "OK  " : "ERRO", bloq ? "bloqueia" : "libera  ", "|", f, u.length ? JSON.stringify(u) : "");
}
const out = []; const p = new PortaoVerdade(x => out.push(x), []);
for (const d of "Oi Juliana. Mandei pro Claude a correção. Ele vai avisar.".split(/(?=\s)/)) p.push(d);
p.flush();
const okPortao = out.join("") === "Oi Juliana. " && p.violacoes.length === 1;
console.log(okPortao ? "OK  " : "ERRO", "portão emitiu:", JSON.stringify(out.join("")), "| retidas:", p.retidas.length);
if (!okPortao) falhas++;
console.log(falhas ? `FALHAS: ${falhas}` : "TODOS OS CASOS PASSARAM");
process.exit(falhas ? 1 : 0);
