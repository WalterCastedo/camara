@echo off
title Camara
cd /d "%~dp0"
echo ============================================
echo   CAMARA - iniciando (deja esta ventana abierta)
echo ============================================
echo.
node server.js
echo.
echo El servidor se detuvo. Revisa los mensajes de arriba.
pause
