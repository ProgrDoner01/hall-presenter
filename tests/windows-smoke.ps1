param([Parameter(Mandatory=$true)][string]$Executable)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Executable).Path
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root 'test-output'
New-Item -ItemType Directory -Force -Path $out | Out-Null
$env:HALL_TEST_CACHE = Join-Path $env:TEMP ('Hall Presenter test ' + [guid]::NewGuid())
$env:HALL_QUALITY = '1280'
$env:PATH = "$root/src-tauri/resources/windows;$root/src-tauri/resources/windows/bin;$root/src-tauri/resources/windows/LibreOffice/program;$env:PATH"
try {
    # The GUI-subsystem binary is awaited explicitly so exit codes and stdout are reliable.
    $p = Start-Process -FilePath $exe -ArgumentList '--diagnostics' -Wait -PassThru -NoNewWindow `
        -RedirectStandardOutput (Join-Path $out 'windows-diagnostics.json') -RedirectStandardError (Join-Path $out 'windows-diagnostics.stderr')
    if ($p.ExitCode -ne 0) { throw "Diagnostics failed: $($p.ExitCode)" }
    $fixtures = Join-Path $PSScriptRoot 'fixtures'
    foreach ($file in Get-ChildItem -LiteralPath (Join-Path $fixtures 'valid') -File) {
        $stdout = Join-Path $out ($file.Name + '.json')
        $stderr = Join-Path $out ($file.Name + '.stderr')
        $p = Start-Process -FilePath $exe -ArgumentList @('--check-media', ('"' + $file.FullName + '"')) `
            -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError $stderr
        if ($p.ExitCode -ne 0) { throw "Valid file failed: $($file.Name); inspect $stdout and $stderr" }
        $prepared = Get-Content -Raw -LiteralPath $stdout | ConvertFrom-Json
        if ($file.Name -eq 'navigation-200-pages.pdf' -and $prepared[0].pages.Count -ne 200) { throw '200-page document was not completely prepared.' }
    }
    foreach ($file in Get-ChildItem -LiteralPath (Join-Path $fixtures 'broken') -File) {
        $stdout = Join-Path $out ('broken-' + $file.Name + '.json')
        $p = Start-Process -FilePath $exe -ArgumentList @('--check-media', ('"' + $file.FullName + '"')) `
            -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdout -RedirectStandardError (Join-Path $out ('broken-' + $file.Name + '.stderr'))
        if ($p.ExitCode -eq 0) { throw "Broken file was accepted: $($file.Name)" }
    }
    'Windows runtime media smoke passed. This does NOT establish physical dual-monitor, no-admin installation, PowerPoint COM, latency or 4-hour-soak success.' |
        Set-Content -LiteralPath (Join-Path $out 'windows-smoke.txt')
} finally {
    if (Test-Path -LiteralPath $env:HALL_TEST_CACHE) { Remove-Item -LiteralPath $env:HALL_TEST_CACHE -Recurse -Force }
}
