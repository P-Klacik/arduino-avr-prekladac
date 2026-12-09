#!/bin/sh
# Instalacia / aktualizacia rozsirenia "Arduino -> AVR prekladac" do VS Code (macOS / Linux):  sh nainstaluj.sh
URL="https://github.com/P-Klacik/arduino-avr-prekladac/releases/latest/download/arduino-avr-prekladac.vsix"
VSIX="${TMPDIR:-/tmp}/arduino-avr-prekladac.vsix"
if ! curl -fsSL -o "$VSIX" "$URL"; then
  cd "$(dirname "$0")" || exit 1
  VSIX=$(ls "$PWD"/arduino-avr-prekladac*.vsix 2>/dev/null | tail -n 1)
  [ -n "$VSIX" ] || { echo "Stiahnutie z GitHubu zlyhalo a vedla skriptu nie je .vsix"; exit 1; }
  echo "GitHub nedostupny - instalujem $VSIX"
fi
CODE=$(command -v code)
[ -n "$CODE" ] || [ ! -x "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" ] || CODE="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"
[ -n "$CODE" ] || { echo "VS Code som nenasiel (prikaz code)."; exit 1; }
"$CODE" --install-extension "$VSIX" --force && echo "Hotovo. Zavri VS Code a otvor ho znova."
