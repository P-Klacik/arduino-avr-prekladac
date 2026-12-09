@echo off
rem Aktualizacia rozsirenia "Arduino -> AVR prekladac" z GitHubu (staci dvakrat kliknut).
rem Funguje samostatne - nepotrebuje ziadne dalsie subory vedla seba.
title Aktualizacia: Arduino -^> AVR prekladac
setlocal
set "URL=https://raw.githubusercontent.com/P-Klacik/arduino-avr-prekladac/main/instalacia/nainstaluj.ps1"
set "CODE=%LOCALAPPDATA%\Programs\Microsoft VS Code\bin\code.cmd"
if not exist "%CODE%" for /f "delims=" %%i in ('where code.cmd 2^>nul') do set "CODE=%%i"
echo Nainstalovana verzia:
call "%CODE%" --list-extensions --show-versions 2>nul | findstr /i "arduino-avr-prekladac" || echo   (zatial nenainstalovane)
echo.
echo Stahujem najnovsiu verziu z GitHubu ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; irm %URL% | iex"
echo.
echo Verzia po aktualizacii:
call "%CODE%" --list-extensions --show-versions 2>nul | findstr /i "arduino-avr-prekladac"
echo.
pause
