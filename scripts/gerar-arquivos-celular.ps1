# Gera os arquivos de instalação do celular a partir do endereço do app.
#  - Android: JaysCo-Gestor.apk
#  - iPhone : JaysCo-iPhone.mobileconfig (perfil que coloca o app na tela inicial, tela cheia)
# Também copia os dois para public/baixar/ (baixáveis em <endereço>/baixar/).
param([string]$Endereco)
$raiz = Split-Path -Parent $PSScriptRoot
if (-not $Endereco) {
  $f = Join-Path $raiz "ENDERECO-DO-APP.txt"
  if (-not (Test-Path $f)) { Write-Host "Falta ENDERECO-DO-APP.txt: rode CONFIGURAR-ACESSO-REMOTO.bat primeiro." -ForegroundColor Red; exit 1 }
  $Endereco = (Get-Content $f -Raw).Trim()
}
$Endereco = $Endereco.TrimEnd('/') + '/'
$icone = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $raiz "public\icons\icon-180.png")))
$u1 = [guid]::NewGuid().ToString().ToUpper(); $u2 = [guid]::NewGuid().ToString().ToUpper()
$xml = @"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
 <key>PayloadContent</key><array><dict>
  <key>FullScreen</key><true/>
  <key>Icon</key><data>$icone</data>
  <key>IsRemovable</key><true/>
  <key>Label</key><string>Jay's Co.</string>
  <key>Precomposed</key><true/>
  <key>URL</key><string>$Endereco</string>
  <key>PayloadType</key><string>com.apple.webClip.managed</string>
  <key>PayloadVersion</key><integer>1</integer>
  <key>PayloadIdentifier</key><string>com.jaysco.gestor.webclip</string>
  <key>PayloadUUID</key><string>$u1</string>
  <key>PayloadDisplayName</key><string>Jay's Co. Gestor</string>
 </dict></array>
 <key>PayloadDisplayName</key><string>Jay's Co. Gestor</string>
 <key>PayloadDescription</key><string>Instala o app Jay's Co. na tela inicial.</string>
 <key>PayloadIdentifier</key><string>com.jaysco.gestor</string>
 <key>PayloadOrganization</key><string>Jay's Co., Ltd.</string>
 <key>PayloadRemovalDisallowed</key><false/>
 <key>PayloadType</key><string>Configuration</string>
 <key>PayloadUUID</key><string>$u2</string>
 <key>PayloadVersion</key><integer>1</integer>
</dict></plist>
"@
$ios = Join-Path $raiz "JaysCo-iPhone.mobileconfig"
[IO.File]::WriteAllText($ios, $xml, (New-Object Text.UTF8Encoding $false))
$pasta = Join-Path $raiz "public\baixar"; New-Item -ItemType Directory -Force $pasta | Out-Null
Copy-Item $ios $pasta -Force
$apk = Join-Path $raiz "JaysCo-Gestor.apk"; if (Test-Path $apk) { Copy-Item $apk $pasta -Force }
Write-Host "Arquivos do celular prontos para $Endereco" -ForegroundColor Green
Write-Host "   iPhone : $ios"; Write-Host "   Android: $apk"
Write-Host "   No celular: ${Endereco}baixar/" -ForegroundColor Yellow
