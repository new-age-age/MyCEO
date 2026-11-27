# ============================================================
# Jay's Co. — supervisor do servidor do Gestor
# Inicia o servidor (se não estiver rodando) e o reinicia após falhas.
# Disparado pelo Agendador de Tarefas: ao fazer logon + a cada 10 min (checagem).
# ============================================================
$ErrorActionPreference = "SilentlyContinue"
$app = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $app "logs"; New-Item -ItemType Directory -Force $logs | Out-Null
$porta = 3777
try { $porta = (Get-Content (Join-Path $app "config.json") -Raw | ConvertFrom-Json).port } catch {}
# já está rodando? sai (evita processos duplicados)
if (Get-NetTCPConnection -LocalPort $porta -State Listen -ErrorAction SilentlyContinue) { exit 0 }
$mutex = New-Object System.Threading.Mutex($false, "Global\JaysCoGestorSupervisor")
if (-not $mutex.WaitOne(0)) { exit 0 }
$falhas = 0
while ($true) {
  $log = Join-Path $logs ("servidor-" + (Get-Date -Format "yyyyMMdd") + ".log")
  Add-Content $log "`n==== $(Get-Date -Format s) iniciando servidor ===="
  $inicio = Get-Date
  $p = Start-Process -FilePath "cmd.exe" -ArgumentList "/d /c node --max-old-space-size=512 server.js >> `"$log`" 2>&1" -WorkingDirectory $app -WindowStyle Hidden -PassThru
  $p.WaitForExit()
  Add-Content $log "==== $(Get-Date -Format s) servidor saiu (código $($p.ExitCode)) ===="
  # se caiu rápido várias vezes, espera mais (evita loop consumindo CPU)
  if (((Get-Date) - $inicio).TotalSeconds -lt 60) { $falhas++ } else { $falhas = 0 }
  Start-Sleep -Seconds ([Math]::Min(300, 5 * [Math]::Pow(2, [Math]::Min($falhas, 6))))
  # limpa logs com mais de 14 dias
  Get-ChildItem $logs -Filter "servidor-*.log" | Where-Object LastWriteTime -lt (Get-Date).AddDays(-14) | Remove-Item
}
