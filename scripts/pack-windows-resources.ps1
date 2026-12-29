param([string]$SourceDir = (Split-Path -Parent $PSScriptRoot), [switch]$WithoutLibreOffice)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$cache = Join-Path $SourceDir ".windows-downloads"
$manifest = Get-Content -Raw -LiteralPath (Join-Path $SourceDir "WINDOWS-DEPENDENCIES.json") | ConvertFrom-Json
$extra = Join-Path $cache $manifest.sevenzip.archive
if (!(Test-Path -LiteralPath $extra)) { throw "Run prepare-windows-resources.ps1 first." }
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $extra).Hash.ToLowerInvariant() -ne $manifest.sevenzip.sha256) {
    throw "7-Zip extraction helper checksum mismatch."
}
$bootstrap = Get-Command 7z.exe -ErrorAction SilentlyContinue
if (!$bootstrap) {
    $standard = Join-Path ${env:ProgramFiles} "7-Zip\7z.exe"
    if (!(Test-Path -LiteralPath $standard)) { throw "Building setup needs 7-Zip installed (https://www.7-zip.org). It is not needed on the hall PC." }
    $bootstrapExe = $standard
} else { $bootstrapExe = $bootstrap.Source }
$helperDir = Join-Path $cache "7zip-extra"
& $bootstrapExe x -y "-o$helperDir" $extra | Out-Host
if ($LASTEXITCODE) { throw "Cannot extract the pinned 7-Zip helper." }
$bundleDir = if ($WithoutLibreOffice) { "windows-bundle-early" } else { "windows-bundle" }
$dest = Join-Path $SourceDir "src-tauri\resources\$bundleDir"
$raw = Join-Path $SourceDir "src-tauri\resources\windows"
$null = New-Item -ItemType Directory -Force -Path $dest
Copy-Item -LiteralPath (Join-Path $helperDir "x64\7za.exe") -Destination $dest -Force
$lic = Join-Path $raw "licenses\7-Zip"
$null = New-Item -ItemType Directory -Force -Path $lic
foreach ($name in @("License.txt", "readme.txt", "History.txt")) {
    $file = Join-Path $helperDir $name
    if (Test-Path -LiteralPath $file) { Copy-Item -LiteralPath $file -Destination $lic -Force }
}
if (!(Test-Path -LiteralPath (Join-Path $lic "License.txt"))) { throw "7-Zip licence is missing." }
$bytes = (Get-ChildItem -LiteralPath $raw -File -Recurse | Measure-Object Length -Sum).Sum
Write-Host "Raw converter tree: $bytes bytes. Preserving all filters, fonts and licences."
$archive = Join-Path $dest "tools.7z"
if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
Push-Location -LiteralPath $raw
try {
    $arguments = @("a", "-t7z", "-mx=3", "-mmt=2", $archive, ".\*")
    if ($WithoutLibreOffice) { $arguments += "-xr!LibreOffice" }
    & (Join-Path $dest "7za.exe") @arguments | Out-Host
    if ($LASTEXITCODE) { throw "Cannot compress offline converter tree." }
} finally { Pop-Location }
& (Join-Path $dest "7za.exe") t $archive | Out-Host
if ($LASTEXITCODE) { throw "Offline converter archive did not pass integrity verification." }
$packed = (Get-Item -LiteralPath $archive).Length
Write-Host "Packed converter tree: $packed bytes."
if ($packed -gt 1400MB) { throw "Converter archive is too large for the NSIS packaging memory budget." }
