@echo off
title Jay's Co., Ltd.
cd /d "%~dp0"

echo ============================================
echo   Jay's Co., Ltd. - iniciando...
echo ============================================
echo.

REM Sobe o app numa janela separada
start "Jays App" cmd /k "node server.js"

REM Espera o app subir
timeout /t 3 /nobreak >nul

echo.
echo Abrindo o tunel Cloudflare (link publico)...
echo O link https://...trycloudflare.com vai aparecer abaixo.
echo Copie ele e abra no iPhone.
echo.

REM Sobe o tunel apontando pro app local
cloudflared tunnel --url http://localhost:3777

pause
