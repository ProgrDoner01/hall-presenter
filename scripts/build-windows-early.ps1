param([string]$SourceDir = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
Push-Location -LiteralPath $SourceDir
try {
    & (Join-Path $PSScriptRoot "pack-windows-resources.ps1") -SourceDir $SourceDir -WithoutLibreOffice
    & npx --yes --package "@tauri-apps/cli@2.13.1" tauri build --target x86_64-pc-windows-msvc --no-bundle --config (Join-Path $SourceDir "src-tauri\tauri.early.conf.json") --ci
    if ($LASTEXITCODE) { throw "EARLY executable build failed." }
    & npx --yes --package "@tauri-apps/cli@2.13.1" tauri bundle --target x86_64-pc-windows-msvc --bundles nsis --config (Join-Path $SourceDir "src-tauri\tauri.early.conf.json") --ci
    if ($LASTEXITCODE) { throw "EARLY setup packaging failed." }
    $out = Join-Path $SourceDir "src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis"
    $setup = Get-ChildItem -LiteralPath $out -Filter "*setup.exe" | Select-Object -First 1
    if (!$setup) { throw "EARLY setup missing." }
    Move-Item -LiteralPath $setup.FullName -Destination (Join-Path $out "Hall-Presenter-0.1.0-EARLY-No-LibreOffice-x64-setup.exe") -Force
} finally { Pop-Location }
