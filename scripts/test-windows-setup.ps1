param(
    [Parameter(Mandatory=$true)][string]$Setup,
    [string]$SourceDir = (Split-Path -Parent $PSScriptRoot),
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Hall Presenter Setup Smoke Space"),
    [switch]$WithoutLibreOffice
)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$Setup = (Resolve-Path -LiteralPath $Setup).Path
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$logs = Join-Path $SourceDir "build-logs\windows\installed-smoke"
$null = New-Item -ItemType Directory -Force -Path $logs
if (Test-Path -LiteralPath $InstallDir) { throw "Smoke destination already exists; choose a new empty InstallDir." }
Start-Transcript -Path (Join-Path $logs "installed-smoke.log") -Force
try {
    # NSIS requires /D last, without surrounding quotes, even for spaces.
    # RequestExecutionLevel remains 'user'; no elevation or policy bypass flags.
    $proc = Start-Process -FilePath $Setup -ArgumentList "/S /D=$InstallDir" -PassThru
    if (!$proc.WaitForExit(900000)) { throw "Setup did not complete within 15 minutes." }
    if ($proc.ExitCode -ne 0) { throw "Setup exited with $($proc.ExitCode)" }
    $exe = Join-Path $InstallDir "hall-presenter.exe"
    $required = @("hall-presenter.exe", "tools\pdfinfo.exe", "tools\pdftoppm.exe", "tools\ffprobe.exe", "tools\ffmpeg.exe", "tools\THIRD-PARTY-NOTICES.md")
    if (!$WithoutLibreOffice) { $required += "tools\LibreOffice\program\soffice.exe" }
    foreach ($relative in $required) {
        if (!(Test-Path -LiteralPath (Join-Path $InstallDir $relative))) { throw "Installed file missing: $relative" }
    }
    $stdout = Join-Path $logs "diagnostics.json"
    $proc = Start-Process -FilePath $exe -ArgumentList "--diagnostics" -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError (Join-Path $logs "diagnostics.stderr")
    if ($proc.ExitCode) { throw "Installed executable diagnostics failed." }
    $diagnostics = Get-Content -Raw -LiteralPath $stdout | ConvertFrom-Json
    $tools = @("pdfinfo", "pdftoppm", "ffprobe", "ffmpeg")
    if (!$WithoutLibreOffice) { $tools += "libreoffice" }
    if ($WithoutLibreOffice -and (Test-Path -LiteralPath (Join-Path $InstallDir "tools\LibreOffice"))) { throw "EARLY setup unexpectedly included LibreOffice." }
    foreach ($name in $tools) {
        if (!$diagnostics.$name -or !$diagnostics.$name.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase)) {
            throw "Installed executable resolved external $name instead of its bundled tools."
        }
    }
    $env:HALL_TEST_CACHE = Join-Path $env:TEMP ("Hall Installed Smoke " + [guid]::NewGuid())
    foreach ($category in @("valid", "broken")) {
        foreach ($file in Get-ChildItem -LiteralPath (Join-Path $SourceDir "tests\fixtures\$category") -File) {
            $out = Join-Path $logs "$category-$($file.Name).json"
            $proc = Start-Process -FilePath $exe -ArgumentList @("--check-media", ('"' + $file.FullName + '"')) -Wait -PassThru -NoNewWindow -RedirectStandardOutput $out -RedirectStandardError (Join-Path $logs "$category-$($file.Name).stderr")
            if ($WithoutLibreOffice -and $category -eq "valid" -and $file.Extension -in @(".ppt", ".pptx")) {
                if (!$proc.ExitCode) { throw "Unexpected PowerPoint success on the no-Office runner; add a real Office verification before claiming this." }
                $errorText = Get-Content -Raw -LiteralPath $out
                if ($errorText -notmatch "EARLY edition does not include LibreOffice") { throw "Missing clear PowerPoint/LibreOffice requirement for $($file.Name)." }
                Write-Host "Expected clear no-Office message for $($file.Name); actual PowerPoint conversion not tested."
                continue
            }
            if ($category -eq "valid" -and $proc.ExitCode) { throw "Installed media failed: $($file.Name)" }
            if ($category -eq "broken" -and !$proc.ExitCode) { throw "Installed media accepted broken: $($file.Name)" }
            if ($file.Name -eq "navigation-200-pages.pdf") {
                $items = Get-Content -Raw -LiteralPath $out | ConvertFrom-Json
                if ($items[0].pages.Count -ne 200) { throw "Installed PDF did not prepare every page." }
            }
        }
    }
    $preparedDocument = if ($WithoutLibreOffice) { "valid-forum-handout.pdf.json" } else { "valid-forum-slides.pptx.json" }
    & (Join-Path $SourceDir "tests\capture-windows-ui.ps1") -Executable $exe -PreparedPptx (Join-Path $logs $preparedDocument) -OutputDir (Join-Path $SourceDir "test-output\native-windows")
    & node (Join-Path $SourceDir "tests\windows-hall-regression.mjs") $exe (Join-Path $logs $preparedDocument) (Join-Path $SourceDir "test-output\native-windows-hall")
    if ($LASTEXITCODE) { throw "Native Windows hall-window regression failed." }
    Write-Host "Installed-layout media smoke passed. This does not prove a standard-user clean Windows PC, absent-WebView installation, PowerPoint COM, physical dual monitors, latency, or four-hour stability."
} finally {
    if (Test-Path -LiteralPath $InstallDir) {
        $uninstaller = Join-Path $InstallDir "uninstall.exe"
        if (Test-Path -LiteralPath $uninstaller) {
            Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait
            $deadline = [DateTime]::UtcNow.AddSeconds(45)
            while ((Test-Path -LiteralPath (Join-Path $InstallDir "tools")) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 500 }
            if (Test-Path -LiteralPath (Join-Path $InstallDir "tools")) { throw "Uninstall left the expanded converter tree behind." }
        }
    }
    if (Test-Path Env:HALL_TEST_CACHE) {
        if (Test-Path -LiteralPath $env:HALL_TEST_CACHE) { Remove-Item -LiteralPath $env:HALL_TEST_CACHE -Recurse -Force }
        Remove-Item Env:HALL_TEST_CACHE
    }
    Stop-Transcript
}
