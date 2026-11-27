@echo off
title Jay's Co., Ltd.
cd /d "%~dp0"
echo ============================================
echo   Jay's Co., Ltd. - Gestor
echo ============================================
echo.
echo O servidor do Gestor ja inicia sozinho com o Windows
echo (tarefa "JaysCo-Gestor" no Agendador de Tarefas).
echo Este atalho so garante que ele esteja no ar agora.
echo.
wscript.exe "%~dp0scripts\iniciar-oculto.vbs"
timeout /t 4 /nobreak >nul
echo No PC:      http://localhost:3777
if exist "%~dp0ENDERECO-DO-APP.txt" (
  echo No celular: & type "%~dp0ENDERECO-DO-APP.txt"
) else (
  echo No celular: rode CONFIGURAR-ACESSO-REMOTO.bat uma vez ^(Tailscale^).
)
echo.
echo Observacao: o antigo tunel publico do Cloudflare foi desativado porque
echo deixava o controle do computador acessivel pela internet. O acesso
echo remoto agora e pelo Tailscale (rede privada, criptografada, gratuita).
echo.
pause
