# ============================================================
# Jay's Co. — acesso remoto seguro pelo Tailscale (gratuito)
# O app NÃO fica exposto à internet: só aparelhos da SUA rede Tailscale acessam,
# com HTTPS automático (necessário para o microfone no iPhone/Android).
# ============================================================
$ts = "C:\Program Files\Tailscale\tailscale.exe"
if (-not (Test-Path $ts)) {
  Write-Host "0/4 Instalando o Tailscale (instalador oficial assinado)..." -ForegroundColor Cyan
  $inst = Get-ChildItem "$env:USERPROFILE\Downloads\tailscale-setup-*.exe" | Where-Object { (Get-AuthenticodeSignature $_.FullName).SignerCertificate.Subject -match "O=Tailscale Inc\." } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $inst) { Write-Host "Instalador não encontrado em Downloads." -ForegroundColor Red; Read-Host "Enter"; exit 1 }
  Start-Process $inst.FullName -ArgumentList "/install","/quiet","/norestart" -Wait
  Start-Sleep 8
}
Set-Service Tailscale -StartupType Automatic
Write-Host "1/4 Reiniciando o serviço do Tailscale..." -ForegroundColor Cyan
Restart-Service Tailscale -Force; Start-Sleep 6
Write-Host "2/4 Login: uma página vai abrir no navegador. Entre com sua conta (Google/Microsoft/Apple)." -ForegroundColor Cyan
& $ts up --unattended --timeout=300s
$st = & $ts status --json | ConvertFrom-Json
if ($st.BackendState -ne "Running") { Write-Host "Tailscale não conectou ($($st.BackendState)). Rode este script de novo." -ForegroundColor Red; Read-Host "Enter para sair"; exit 1 }
$nome = $st.Self.DNSName.TrimEnd(".")
Write-Host "3/4 Publicando o app dentro da rede privada (HTTPS)..." -ForegroundColor Cyan
Write-Host "    Se aparecer um link pedindo para ativar HTTPS/MagicDNS, abra, ative e rode este script de novo."
& $ts serve --bg --https=443 http://127.0.0.1:3777
& $ts serve status
Write-Host "4/4 Pronto." -ForegroundColor Green
Write-Host ""
Write-Host "ENDEREÇO DO APP (use no celular com o Tailscale ligado):" -ForegroundColor Yellow
Write-Host "   https://$nome" -ForegroundColor Yellow
Set-Content -Path (Join-Path (Split-Path -Parent $PSScriptRoot) "ENDERECO-DO-APP.txt") -Value "https://$nome"
& (Join-Path $PSScriptRoot "gerar-arquivos-celular.ps1") -Endereco "https://$nome"
Read-Host "Enter para fechar"
