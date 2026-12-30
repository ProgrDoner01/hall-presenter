param([string]$SourceDir = (Split-Path -Parent $PSScriptRoot), [switch]$SkipPrepare, [switch]$SkipTests)
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$logs = Join-Path $SourceDir "build-logs\windows"
$null = New-Item -ItemType Directory -Force -Path $logs
Start-Transcript -Path (Join-Path $logs "build.log") -Force
try {
    if (!$SkipPrepare) { & (Join-Path $PSScriptRoot "prepare-windows-resources.ps1") -SourceDir $SourceDir }
    Push-Location -LiteralPath $SourceDir
    try {
        & rustup target add x86_64-pc-windows-msvc
        if ($LASTEXITCODE) { throw "rustup target install failed" }
        $env:PATH = "$SourceDir\src-tauri\resources\windows;$SourceDir\src-tauri\resources\windows\bin;$SourceDir\src-tauri\resources\windows\LibreOffice\program;$env:PATH"
        $env:HALL_FIXTURES = Join-Path $SourceDir "tests\fixtures"
        if (!$SkipTests) {
            & cargo test --release --manifest-path (Join-Path $SourceDir "src-tauri\Cargo.toml") --target x86_64-pc-windows-msvc --locked
            if ($LASTEXITCODE) { throw "cargo tests failed" }
        } else { Write-Warning "UNTESTED operator-requested build: test suites are explicitly skipped." }
        & (Join-Path $PSScriptRoot "pack-windows-resources.ps1") -SourceDir $SourceDir
        # Build and package separately so a packaging failure keeps a reusable exe.
        & npx --yes --package "@tauri-apps/cli@2.13.1" tauri build --target x86_64-pc-windows-msvc --no-bundle --config (Join-Path $SourceDir "src-tauri\tauri.windows.conf.json") --ci
        if ($LASTEXITCODE) { throw "Tauri Windows executable build failed" }
        & npx --yes --package "@tauri-apps/cli@2.13.1" tauri bundle --target x86_64-pc-windows-msvc --bundles nsis --config (Join-Path $SourceDir "src-tauri\tauri.windows.conf.json") --ci
        if ($LASTEXITCODE) { throw "Tauri Windows NSIS build failed" }
        $output = Join-Path $SourceDir "src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis"
        $config = Get-Content -Raw -LiteralPath (Join-Path $SourceDir "src-tauri\tauri.conf.json") | ConvertFrom-Json
        $fixedPath = Join-Path $output ("Hall-Presenter-{0}-x64-setup.exe" -f $config.version)
        Get-ChildItem -LiteralPath $output -Filter "*setup.exe" |
            Where-Object { $_.FullName -ne $fixedPath } |
            Move-Item -Destination $fixedPath -Force
        Get-FileHash -Algorithm SHA256 -LiteralPath $fixedPath |
            Format-List | Out-File -LiteralPath (Join-Path $logs "artifacts.txt")
    } finally { Pop-Location }
} finally { Stop-Transcript }
