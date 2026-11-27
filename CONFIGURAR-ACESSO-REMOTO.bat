@echo off
REM Abre o configurador do Tailscale como administrador
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"%~dp0scripts\configurar-tailscale.ps1\"'"
