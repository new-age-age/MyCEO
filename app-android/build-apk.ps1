# Gera o APK do Jay's Co. (instalável direto no Android)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Users\JU\tools\android\jdk' }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = 'C:\Users\JU\tools\android\sdk' }
npx cap sync android
Push-Location android
try {
  .\gradlew.bat assembleDebug -q
  if ($LASTEXITCODE) { throw 'gradle falhou' }
  Copy-Item app\build\outputs\apk\debug\app-debug.apk ..\..\JaysCo-Gestor.apk -Force
  Write-Host 'APK: JaysCo-Gestor.apk'
} finally { Pop-Location }
