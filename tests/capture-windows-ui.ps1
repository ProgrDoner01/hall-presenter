param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$PreparedPptx,
    [Parameter(Mandatory=$true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class HallNativeCapture {
    [StructLayout(LayoutKind.Sequential)] public struct Rect {public int L,T,R,B;}
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int command);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$null = New-Item -ItemType Directory -Force -Path $OutputDir
$sessionDir = Join-Path $env:APPDATA 'org.hallpresenter.desktop'
$null = New-Item -ItemType Directory -Force -Path $sessionDir
$sessionPath = Join-Path $sessionDir 'session.json'
$original = if (Test-Path -LiteralPath $sessionPath) { [IO.File]::ReadAllBytes($sessionPath) } else { $null }
$items = @(Get-Content -Raw -LiteralPath $PreparedPptx | ConvertFrom-Json)
if (!$items.Count -or $items[0].pages.Count -lt 2) { throw 'The test document was not really converted to multiple pages.' }
@{items=$items;settings=@{hallOn=$false;keepAwake=$false;playlistName='Windows native validation';theme='dark'};live=@{itemId=$null;page=0;mode='black';volume=0}} |
    ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $sessionPath -Encoding utf8NoBOM
$app = $null
$oldBrowserArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "$oldBrowserArgs --force-renderer-accessibility"
function Capture([string]$Name) {
    $app.Refresh()
    $handle = $app.MainWindowHandle
    if (!$handle) { throw 'The installed app did not create a native window.' }
    $rect = New-Object HallNativeCapture+Rect
    [void][HallNativeCapture]::GetWindowRect($handle,[ref]$rect)
    $w=$rect.R-$rect.L; $h=$rect.B-$rect.T
    if ($w -lt 800 -or $h -lt 600) { throw "Unexpected window size ${w}x${h}." }
    $bitmap = New-Object Drawing.Bitmap($w,$h)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $dc = $g.GetHdc()
    try { $printed=[HallNativeCapture]::PrintWindow($handle,$dc,2) } finally { $g.ReleaseHdc($dc) }
    if (!$printed) { $g.CopyFromScreen($rect.L,$rect.T,0,0,$bitmap.Size) }
    $colors = New-Object 'Collections.Generic.HashSet[int]'
    for ($x=0;$x -lt $w;$x+=11) { for ($y=0;$y -lt $h;$y+=11) { [void]$colors.Add($bitmap.GetPixel($x,$y).ToArgb()) } }
    if ($colors.Count -lt 25) {
        $g.CopyFromScreen($rect.L,$rect.T,0,0,$bitmap.Size)
        for ($x=0;$x -lt $w;$x+=11) { for ($y=0;$y -lt $h;$y+=11) { [void]$colors.Add($bitmap.GetPixel($x,$y).ToArgb()) } }
    }
    $bitmap.Save((Join-Path $OutputDir $Name),[Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose();$bitmap.Dispose()
    if ($colors.Count -lt 25) { throw 'Native capture appears blank; this runner may have no interactive desktop.' }
    Write-Host "Native Windows capture $Name ${w}x${h}; $($colors.Count) sampled colours."
}
try {
    $app=Start-Process -FilePath $Executable -PassThru
    [void]$app.WaitForInputIdle(30000)
    Start-Sleep -Seconds 10
    $app.Refresh()
    if ($app.HasExited) { throw 'Installed app exited while opening its real UI.' }
    [void][HallNativeCapture]::ShowWindow($app.MainWindowHandle,3)
    [void][HallNativeCapture]::SetForegroundWindow($app.MainWindowHandle)
    Start-Sleep -Seconds 3
    Capture 'windows-operator.png'
    $root=[Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
    # UIA's first query activates Chromium accessibility asynchronously. Wait for
    # its real tree instead of assuming it exists as soon as pixels are drawn.
    $settings=$null
    $deadline=[DateTime]::UtcNow.AddSeconds(30)
    do {
        $buttons=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button))
        $names=@($buttons | ForEach-Object { $_.Current.Name })
        ConvertTo-Json -InputObject $names | Set-Content -LiteralPath (Join-Path $OutputDir 'windows-accessible-buttons.json')
        $settings=$buttons | Where-Object {$_.Current.Name -eq 'Settings' -and !$_.Current.IsOffscreen} | Select-Object -First 1
        if (!$settings) { Start-Sleep -Milliseconds 250 }
    } while (!$settings -and [DateTime]::UtcNow -lt $deadline)
    if ($settings) {
        $settings.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $screens=$null
        $deadline=[DateTime]::UtcNow.AddSeconds(15)
        do {
            $screens=$root.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'Screens'))
            if (!$screens -or $screens.Current.IsOffscreen) { Start-Sleep -Milliseconds 250 }
        } while ((!$screens -or $screens.Current.IsOffscreen) -and [DateTime]::UtcNow -lt $deadline)
        if (!$screens -or $screens.Current.IsOffscreen) { throw 'Settings was invoked but its actual Screens tab did not become visible.' }
        Capture 'windows-settings.png'
        'Opened the installed app and invoked its real Settings control through Windows UI Automation. Two screens, PowerPoint COM and sound are not covered here.' |
            Set-Content -LiteralPath (Join-Path $OutputDir 'windows-native-ui.txt')
    } else {
        throw 'Windows UI Automation did not find the actual Settings button.'
    }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $oldBrowserArgs
    if ($app -and !$app.HasExited) { Stop-Process -Id $app.Id -Force }
    if ($null -ne $original) { [IO.File]::WriteAllBytes($sessionPath,$original) }
    elseif (Test-Path -LiteralPath $sessionPath) { Remove-Item -LiteralPath $sessionPath -Force }
}
