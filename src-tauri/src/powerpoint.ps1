$ErrorActionPreference = 'Stop'
$app = $null
$deck = $null
$hadPowerPoint = [bool](Get-Process POWERPNT -ErrorAction SilentlyContinue)
try {
    $app = New-Object -ComObject PowerPoint.Application
    $app.AutomationSecurity = 3
    $app.DisplayAlerts = 1
    $deck = $app.Presentations.Open($env:HALL_INPUT, -1, 0, 0)
    $deck.SaveAs($env:HALL_OUTPUT, 32)
    if (-not (Test-Path -LiteralPath $env:HALL_OUTPUT)) { throw 'PowerPoint did not create a PDF.' }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($null -ne $deck) { $deck.Close(); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($deck) }
    if ($null -ne $app) {
        if (-not $hadPowerPoint) { $app.Quit() }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
