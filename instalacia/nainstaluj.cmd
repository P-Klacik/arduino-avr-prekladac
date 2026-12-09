@echo off
rem Instalacia / aktualizacia rozsirenia "Arduino -> AVR prekladac" (staci dvakrat kliknut).
rem Stiahne najnovsiu verziu z GitHubu; bez internetu nainstaluje .vsix z tohto priecinka.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0nainstaluj.ps1"
pause
