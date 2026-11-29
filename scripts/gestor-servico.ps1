﻿# ============================================================
# Jay's Co. — VIGIA INDEPENDENTE do servidor do Gestor (não usa IA)
# - Inicia o servidor e o reinicia se cair OU travar (checa /healthz a cada 30 s).
# - Religa o OmniRoute (cérebro) se estiver desligado.
# - ROLLBACK AUTOMÁTICO: se uma publicação nova (data/publicacao.json) fizer o servidor
#   cair/travar repetidamente nos primeiros minutos, volta para o commit anterior e reinicia.
# Disparado pelo Agendador de Tarefas: ao fazer logon + a cada 10 min (se já estiver rodando, sai).
# ============================================================
$ErrorActionPreference = "SilentlyContinue"
$app = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $app "logs"; New-Item -ItemType Directory -Force $logs | Out-Null
$porta = 3777
try { $porta = (Get-Content (Join-Path $app "config.json") -Raw | ConvertFrom-Json).port } catch {}
$pubArq = Join-Path $app "data\publicacao.json"
$vigiaLog = Join-Path $logs "vigia.log"
function Registrar($t) { Add-Content $vigiaLog "$(Get-Date -Format s) $t" }

function Garantir-OmniRoute {
  if (-not (Get-NetTCPConnection -LocalPort 20128 -State Listen -ErrorAction SilentlyContinue)) {
    $omni = Join-Path $env:APPDATA "npm\omniroute.cmd"
    if (Test-Path $omni) {
      Registrar "OmniRoute desligado: iniciando"
      Start-Process -FilePath $omni -ArgumentList "serve","--daemon","--no-open","--no-tray" -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logs "omniroute-saida.log") -RedirectStandardError (Join-Path $logs "omniroute-erro.log")
    }
  }
}
function Saudavel {
  try { $r = Invoke-WebRequest -Uri "http://127.0.0.1:$porta/healthz" -UseBasicParsing -TimeoutSec 15; return $r.StatusCode -eq 200 } catch { return $false }
}
function Tentar-Rollback($motivo) {
  if (-not (Test-Path $pubArq)) { return $false }
  try { $pub = Get-Content $pubArq -Raw | ConvertFrom-Json } catch { return $false }
  if ($pub.revertida -or -not $pub.anterior) { return $false }
  $idade = ((Get-Date).ToUniversalTime() - [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$pub.quando).UtcDateTime).TotalMinutes
  if ($idade -gt 30) { return $false }   # só reverte publicações recentes
  Registrar "ROLLBACK: $motivo — voltando de $($pub.nova) para $($pub.anterior)"
  Push-Location $app
  git reset --hard $pub.anterior 2>&1 | Out-Null
  Pop-Location
  $pub | Add-Member -NotePropertyName revertida -NotePropertyValue $true -Force
  $pub | Add-Member -NotePropertyName motivo_rollback -NotePropertyValue $motivo -Force
  $pub | ConvertTo-Json | Set-Content $pubArq -Encoding UTF8
  return $true
}

Garantir-OmniRoute
# já há servidor na porta? Só o considera travado depois de 3 checagens seguidas sem resposta
# (PC ocupado pode atrasar uma resposta; derrubar um servidor saudável seria pior)
if (Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue) {
  for ($i = 0; $i -lt 3; $i++) { if (Saudavel) { exit 0 }; Start-Sleep -Seconds 20 }
}
$mutex = New-Object System.Threading.Mutex($false, "Global\JaysCoGestorSupervisor-$porta")
if (-not $mutex.WaitOne(0)) { exit 0 }
# porta ocupada por um servidor que não responde (travado): encerra antes de subir outro
$preso = Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($preso) { Registrar "servidor na porta $porta não responde: encerrando PID $($preso.OwningProcess)"; Stop-Process -Id $preso.OwningProcess -Force; Start-Sleep 3 }

$falhas = 0
while ($true) {
  $log = Join-Path $logs ("servidor-" + (Get-Date -Format "yyyyMMdd") + ".log")
  Add-Content $log "`n==== $(Get-Date -Format s) iniciando servidor ===="
  $inicio = Get-Date
  $p = Start-Process -FilePath "cmd.exe" -ArgumentList "/d /c node --max-old-space-size=512 server.js >> `"$log`" 2>&1" -WorkingDirectory $app -WindowStyle Hidden -PassThru
  # vigia: espera subir; depois confere a saúde a cada 30 s (3 falhas seguidas = travado)
  $semResposta = 0; $subiu = $false
  while (-not $p.HasExited) {
    Start-Sleep -Seconds 30
    if ($p.HasExited) { break }
    if (Saudavel) { $semResposta = 0; $subiu = $true }
    else {
      $semResposta++
      if (($subiu -and $semResposta -ge 3) -or (-not $subiu -and $semResposta -ge 6)) {
        Registrar "servidor travado (sem resposta em /healthz): reiniciando"
        $alvo = Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($alvo) { Stop-Process -Id $alvo.OwningProcess -Force }
        Start-Process taskkill -ArgumentList "/pid",$p.Id,"/t","/f" -WindowStyle Hidden -Wait
        break
      }
    }
    if (((Get-Date) - $inicio).TotalMinutes -gt 5) { Garantir-OmniRoute }
  }
  Add-Content $log "==== $(Get-Date -Format s) servidor saiu (código $($p.ExitCode)) ===="
  $rapido = ((Get-Date) - $inicio).TotalSeconds -lt 120
  if ($rapido -or -not $subiu) { $falhas++ } else { $falhas = 0 }
  # publicação nova derrubando o app: rollback automático para a última versão funcional
  if ($falhas -ge 2 -and (Tentar-Rollback "servidor caiu/travou $falhas vez(es) logo após a publicação")) { $falhas = 0; continue }
  Start-Sleep -Seconds ([Math]::Min(300, 5 * [Math]::Pow(2, [Math]::Min($falhas, 6))))
  Garantir-OmniRoute
  Get-ChildItem $logs -Filter "servidor-*.log" | Where-Object LastWriteTime -lt (Get-Date).AddDays(-14) | Remove-Item
}
