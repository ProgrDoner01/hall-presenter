param([string]$SourceDir = (Split-Path -Parent $PSScriptRoot), [string]$CacheDir = "")
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
if (!$CacheDir) { $CacheDir = Join-Path $SourceDir ".windows-downloads" }
$null = New-Item -ItemType Directory -Force -Path $CacheDir
$CacheDir = (Resolve-Path -LiteralPath $CacheDir).Path
$manifest = Get-Content -Raw -LiteralPath (Join-Path $SourceDir "WINDOWS-DEPENDENCIES.json") | ConvertFrom-Json
$dest = Join-Path $SourceDir "src-tauri\resources\windows"
$null = New-Item -ItemType Directory -Force -Path $dest
# tauri-build validates the platform resource directory even for cargo test/lint.
# The actual verified archive is populated by pack-windows-resources before bundling.
$null = New-Item -ItemType Directory -Force -Path (Join-Path $SourceDir "src-tauri\resources\windows-bundle")
foreach ($name in @("libreoffice", "poppler", "ffmpeg", "sevenzip")) {
    $item = $manifest.$name
    $archive = Join-Path $CacheDir $item.archive
    if (!(Test-Path -LiteralPath $archive)) {
        Invoke-WebRequest -Uri $item.url -OutFile $archive
    }
    $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
    if ($actual -ne $item.sha256) {
        throw "$name archive checksum mismatch. Use the pinned original archive; do not silently update the manifest."
    }
}
$temp = Join-Path $CacheDir "extract"
$null = New-Item -ItemType Directory -Force -Path $temp
$loTemp = Join-Path $temp "lo"
$null = New-Item -ItemType Directory -Force -Path $loTemp
# Build-machine administrative extraction only. The end-user installer never runs MSI.
$msi = Join-Path $CacheDir "libreoffice.msi"
$msiLog = Join-Path $CacheDir "libreoffice-extraction.log"
$proc = Start-Process -FilePath "msiexec.exe" -ArgumentList @("/a", "`"$msi`"", "/qn", "TARGETDIR=`"$loTemp`"", "/L*v", "`"$msiLog`"") -Wait -PassThru
if ($proc.ExitCode -notin @(0,3010)) { throw "LibreOffice extraction failed ($($proc.ExitCode)); see $msiLog" }
$soffice = Get-ChildItem -LiteralPath $loTemp -Filter soffice.exe -Recurse | Select-Object -First 1
if (!$soffice) { throw "Extracted MSI has no soffice.exe" }
$loRoot = Split-Path -Parent (Split-Path -Parent $soffice.FullName)
$loDest = Join-Path $dest "LibreOffice"
$null = New-Item -ItemType Directory -Force -Path $loDest
Copy-Item -Path (Join-Path $loRoot "*") -Destination $loDest -Recurse -Force
foreach ($name in @("poppler", "ffmpeg")) {
    $out = Join-Path $temp $name
    Expand-Archive -LiteralPath (Join-Path $CacheDir "$name.zip") -DestinationPath $out -Force
}
$popExe = Get-ChildItem -LiteralPath (Join-Path $temp "poppler") -Filter pdftoppm.exe -Recurse | Select-Object -First 1
$popBin = Split-Path -Parent $popExe.FullName
Copy-Item -Path (Join-Path $popBin "*") -Destination $dest -Recurse -Force
$licenseDest = Join-Path $dest "licenses"
$null = New-Item -ItemType Directory -Force -Path $licenseDest
Copy-Item -LiteralPath (Join-Path (Split-Path -Parent $popBin) "share") -Destination (Join-Path $licenseDest "Poppler-share") -Recurse -Force
$popRoot = Split-Path -Parent (Split-Path -Parent $popBin)
Copy-Item -LiteralPath (Join-Path $popRoot "share") -Destination $dest -Recurse -Force
# Use the pinned archive's x64 runtime. The MSI has x86 and ARM64 system DLLs
# too, so copying its System/System64 trees blindly would be incorrect.
Get-ChildItem -LiteralPath $popBin -Filter "*.dll" |
    Where-Object { $_.Name -match "^(msvcp|vcruntime|vccorlib|concrt)" } |
    ForEach-Object {
        $bytes = [IO.File]::ReadAllBytes($_.FullName)
        $peOffset = [BitConverter]::ToInt32($bytes, 0x3c)
        if ([BitConverter]::ToUInt16($bytes, $peOffset + 4) -ne 0x8664) {
            throw "Wrong architecture in bundled runtime: $($_.FullName)"
        }
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $loDest "program") -Force
    }
$privateFonts = Join-Path $loDest "share\fonts\truetype"
$null = New-Item -ItemType Directory -Force -Path $privateFonts
Get-ChildItem -LiteralPath $loTemp -Recurse -File |
    Where-Object { $_.FullName -notlike "$loRoot\*" -and $_.Extension -in @(".ttf", ".otf", ".ttc") } |
    Copy-Item -Destination $privateFonts -Force
$ffExe = Get-ChildItem -LiteralPath (Join-Path $temp "ffmpeg") -Filter ffprobe.exe -Recurse | Select-Object -First 1
$ffBin = Split-Path -Parent $ffExe.FullName
Copy-Item -Path (Join-Path $ffBin "*") -Destination $dest -Recurse -Force
$ffLicense = Join-Path $licenseDest "FFmpeg"
$null = New-Item -ItemType Directory -Force -Path $ffLicense
Get-ChildItem -LiteralPath (Split-Path -Parent $ffBin) | Where-Object { $_.Name -ne "bin" } | Copy-Item -Destination $ffLicense -Recurse -Force
Copy-Item -LiteralPath (Join-Path $SourceDir "THIRD-PARTY-NOTICES.md") -Destination $dest -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "windows-licenses") -Destination $licenseDest -Recurse -Force
foreach ($file in @("pdftoppm.exe", "pdfinfo.exe", "ffmpeg.exe", "ffprobe.exe", "LibreOffice\program\soffice.exe")) {
    if (!(Test-Path -LiteralPath (Join-Path $dest $file))) { throw "Missing bundled tool: $file" }
}
Write-Host "Prepared portable Windows conversion tools and licenses in $dest"
