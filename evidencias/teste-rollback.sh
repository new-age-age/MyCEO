#!/usr/bin/env bash
# Teste CONTROLADO do rollback automático do vigia independente (não toca na produção):
# 1) clona o app numa pasta temporária, porta 3780, banco de dados copiado
# 2) "publica" uma versão QUEBRADA (server.js lança erro ao iniciar) com data/publicacao.json
# 3) roda o vigia (scripts/gestor-servico.ps1) dessa cópia
# 4) espera: o vigia detecta as quedas, volta para a versão anterior e o servidor sobe saudável
set -u
APP="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)/jays-rollback"
git clone -q "$APP" "$T"
node -e 'require("fs").symlinkSync(process.argv[1], process.argv[2], "junction")' "$(cygpath -w "$APP/node_modules")" "$(cygpath -w "$T/node_modules")"
node -e 'const c=require(process.argv[1]);c.port=3780;require("fs").writeFileSync(process.argv[2],JSON.stringify(c,null,2))' "$APP/config.json" "$T/config.json"
mkdir -p "$T/data"
node -e 'new (require("node:sqlite").DatabaseSync)(process.argv[1],{readOnly:true}).exec("VACUUM INTO \x27"+process.argv[2].replace(/\\/g,"/")+"\x27")' "$(cygpath -w "$APP/data/gestor.db")" "$(cygpath -w "$T/data/gestor.db")" 2>/dev/null
cd "$T"
ANTERIOR=$(git rev-parse HEAD)
# versão quebrada
sed -i '1i throw new Error("VERSAO QUEBRADA DE TESTE");' server.js
git -c user.name="teste" -c user.email="teste@local" commit -qam "versão quebrada (teste de rollback)"
NOVA=$(git rev-parse HEAD)
echo "{\"id\":\"teste-rollback\",\"quando\":$(date +%s)000,\"anterior\":\"$ANTERIOR\",\"nova\":\"$NOVA\",\"objetivo\":\"teste de rollback\",\"validada\":false}" > data/publicacao.json
echo "anterior=${ANTERIOR:0:8} quebrada=${NOVA:0:8}"
# vigia desta cópia (sem monitor de IA)
GESTOR_SEM_MONITOR=1 powershell -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$T/scripts/gestor-servico.ps1")" > /dev/null 2>&1 &
VPID=$!
OK=""
for i in $(seq 1 60); do
  sleep 5
  H=$(curl -s -m 3 http://127.0.0.1:3780/healthz)
  if [ -n "$H" ]; then OK="$H"; break; fi
done
echo "healthz depois: ${OK:-SEM RESPOSTA}"
echo "HEAD da cópia agora: $(git rev-parse --short HEAD)"
echo "--- vigia.log"; cat logs/vigia.log 2>/dev/null
echo "--- publicacao.json"; cat data/publicacao.json
# limpeza: encerra o vigia e o servidor da cópia
P=$(netstat -ano | grep "127.0.0.1:3780 .*LISTENING" | awk '{print $5}' | head -1)
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"name='powershell.exe'\" | ? { \$_.CommandLine -match 'jays-rollback' } | % { Stop-Process -Id \$_.ProcessId -Force }" 2>/dev/null
[ -n "$P" ] && taskkill //PID "$P" //T //F > /dev/null 2>&1
if [ -n "$OK" ] && [ "$(git rev-parse HEAD)" = "$ANTERIOR" ]; then echo "RESULTADO: ROLLBACK AUTOMÁTICO FUNCIONOU"; else echo "RESULTADO: FALHOU"; fi
