@echo off
title Instalar Camara
cd /d "%~dp0"
echo ============================================
echo   INSTALAR CAMARA (solo la primera vez)
echo   Descarga ffmpeg y cloudflared en bin\
echo ============================================
echo.

if not exist bin mkdir bin

REM --- Config local a partir del ejemplo ---
if not exist config.json (
  copy /Y config.example.json config.json >nul
  echo Config creada: config.json
)

REM --- cloudflared (un solo .exe) ---
echo Descargando cloudflared...
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile 'bin\cloudflared.exe' } catch { Write-Host 'ERROR al bajar cloudflared'; exit 1 }"
if errorlevel 1 goto error

REM --- ffmpeg (zip, se extrae) ---
echo Descargando ffmpeg (pesa ~120 MB, puede tardar)...
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile 'bin\ffmpeg.zip' } catch { Write-Host 'ERROR al bajar ffmpeg'; exit 1 }"
if errorlevel 1 goto error
echo Extrayendo ffmpeg...
powershell -NoProfile -Command "Expand-Archive -Force 'bin\ffmpeg.zip' 'bin\ffmpeg_tmp'"
powershell -NoProfile -Command "$f = Get-ChildItem -Recurse 'bin\ffmpeg_tmp' -Filter ffmpeg.exe | Select-Object -First 1; Copy-Item $f.FullName 'bin\ffmpeg.exe' -Force"
powershell -NoProfile -Command "Remove-Item -Recurse -Force 'bin\ffmpeg_tmp','bin\ffmpeg.zip'"

echo.
if exist bin\ffmpeg.exe if exist bin\cloudflared.exe (
  echo LISTO. Ya puedes usar INICIAR.bat
  echo.
  echo IMPORTANTE: necesitas Node.js instalado (https://nodejs.org)
  goto fin
)

:error
echo.
echo Hubo un problema con la descarga. Revisa tu internet y vuelve a intentar.

:fin
echo.
pause
