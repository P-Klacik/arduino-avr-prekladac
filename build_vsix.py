"""Zabalí rozšírenie do .vsix (bez Node.js/vsce) a vytvorí inštalačný .zip.  Použitie:  python build_vsix.py"""
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
FILES = ["package.json", "extension.js", "translator.js", "registers.js", "oprava.js", "aktualizacia.js", "kontrola.js", "casovac.js", "preklad.js", "README.md",
         "templates/uart.c", "templates/uart_arduino.h", "snippets/isr.code-snippets"]

pkg = json.load(open(os.path.join(ROOT, "package.json"), encoding="utf-8"))
name, version, publisher = pkg["name"], pkg["version"], pkg["publisher"]

manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{name}" Version="{version}" Publisher="{publisher}" />
    <DisplayName>{pkg["displayName"]}</DisplayName>
    <Description xml:space="preserve">{pkg["description"]}</Description>
    <Tags>{",".join(pkg.get("keywords", []))}</Tags>
    <Categories>{",".join(pkg.get("categories", []))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg["engines"]["vscode"]}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
  </Assets>
</PackageManifest>
"""

content_types = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".c" ContentType="text/plain" />
  <Default Extension=".h" ContentType="text/plain" />
  <Default Extension=".code-snippets" ContentType="application/json" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
"""

os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
out = os.path.join(ROOT, "dist", f"{name}-{version}.vsix")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("extension.vsixmanifest", manifest)
    z.writestr("[Content_Types].xml", content_types)
    for f in FILES:
        z.write(os.path.join(ROOT, f), "extension/" + f)
print("OK:", out)

# inštalačný balík pre iný počítač: .vsix + skript na dvojklik + návod
bundle = os.path.join(ROOT, "dist", f"{name}-instalacia.zip")
folder = f"{name}-instalacia-{version}"
with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED) as z:
    z.write(out, f"{folder}/{os.path.basename(out)}")
    for f in ["nainstaluj.cmd", "aktualizuj.cmd", "nainstaluj.ps1", "nainstaluj.sh", "NAVOD.txt"]:
        z.write(os.path.join(ROOT, "instalacia", f), f"{folder}/{f}")
print("OK:", bundle)

# stály názov pre GitHub Releases (…/releases/latest/download/arduino-avr-prekladac.vsix)
import shutil
shutil.copyfile(out, os.path.join(ROOT, "dist", f"{name}.vsix"))
print("OK:", os.path.join(ROOT, "dist", f"{name}.vsix"))
