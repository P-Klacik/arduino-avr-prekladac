# Instalacia / aktualizacia rozsirenia "Arduino -> AVR prekladac" do VS Code z GitHubu.
# Bez stiahnutia suborov (PowerShell):
#   irm https://raw.githubusercontent.com/P-Klacik/arduino-avr-prekladac/main/instalacia/nainstaluj.ps1 | iex
function Install-AvrPrekladac {
    $ErrorActionPreference = 'Stop'
    $url  = 'https://github.com/P-Klacik/arduino-avr-prekladac/releases/latest/download/arduino-avr-prekladac.vsix'
    $vsix = Join-Path $env:TEMP 'arduino-avr-prekladac.vsix'
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $url -OutFile $vsix -UseBasicParsing
        Write-Host 'Stiahnute z GitHubu (najnovsia verzia).'
    } catch {
        $local = $null
        if ($PSScriptRoot) { $local = Get-ChildItem -Path $PSScriptRoot -Filter 'arduino-avr-prekladac*.vsix' -ErrorAction SilentlyContinue | Select-Object -Last 1 }
        if (-not $local) { Write-Host "Stiahnutie z GitHubu zlyhalo: $($_.Exception.Message)"; return }
        $vsix = $local.FullName
        Write-Host "GitHub nedostupny - instalujem subor $($local.Name) z priecinka."
    }
    $code = $null
    $cmd = Get-Command code.cmd -ErrorAction SilentlyContinue
    if ($cmd) { $code = $cmd.Source }
    foreach ($p in @("$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd",
                     "$env:ProgramFiles\Microsoft VS Code\bin\code.cmd",
                     "${env:ProgramFiles(x86)}\Microsoft VS Code\bin\code.cmd")) {
        if (-not $code -and (Test-Path $p)) { $code = $p }
    }
    if (-not $code) { Write-Host 'VS Code som nenasiel. Nainstaluj ho z https://code.visualstudio.com'; return }
    & $code --install-extension $vsix --force
    if ($LASTEXITCODE -ne 0) { Write-Host 'Instalacia zlyhala. Skus rucne: VS Code - Extensions - ... - Install from VSIX.'; return }
    Write-Host ''
    Write-Host 'Hotovo. Zavri VS Code a otvor ho znova (alebo Ctrl+Shift+P - Developer: Reload Window).'
    Write-Host 'Dalsie aktualizacie ponukne VS Code sam (kontrola na GitHube raz za den).'
}
Install-AvrPrekladac
