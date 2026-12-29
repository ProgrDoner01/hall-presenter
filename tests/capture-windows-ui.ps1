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
    [DllImport("dwmapi.dll")] public static extern int DwmFlush();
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
$oldProfile = $env:WEBVIEW2_USER_DATA_FOLDER
$profiles = Join-Path $env:TEMP ('Hall UI startup ' + [guid]::NewGuid())
$measurements = @()
$failures = @()
function Capture([string]$Name, $Anchor = $null) {
    $app.Refresh()
    $handle = $app.MainWindowHandle
    if (!$handle) { throw 'The installed app did not create a native window.' }
    $rect = New-Object HallNativeCapture+Rect
    [void][HallNativeCapture]::GetWindowRect($handle,[ref]$rect)
    $w=$rect.R-$rect.L; $h=$rect.B-$rect.T
    if ($w -lt 800 -or $h -lt 600) { throw "Unexpected window size ${w}x${h}." }
    $bitmap = New-Object Drawing.Bitmap($w,$h)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $painted=$false
        $deadline=[DateTime]::UtcNow.AddSeconds(15)
        do {
            foreach ($method in @('PrintWindow','CopyFromScreen')) {
                [void][HallNativeCapture]::DwmFlush()
                if ($method -eq 'PrintWindow') {
                    $dc=$g.GetHdc()
                    try { [void][HallNativeCapture]::PrintWindow($handle,$dc,2) } finally { $g.ReleaseHdc($dc) }
                } else { $g.CopyFromScreen($rect.L,$rect.T,0,0,$bitmap.Size) }
                $colors=New-Object 'Collections.Generic.HashSet[int]'
                for ($x=0;$x -lt $w;$x+=11) { for ($y=0;$y -lt $h;$y+=11) { [void]$colors.Add($bitmap.GetPixel($x,$y).ToArgb()) } }
                $painted=$colors.Count -ge 80
                if ($Anchor) {
                    # The actual Add files button is light on dark. Require its
                    # pixels inside its real UIA bounds, not title-bar colours.
                    $bounds=$Anchor.Current.BoundingRectangle
                    $bright=0; $samples=0
                    for ($x=[int]($bounds.Left-$rect.L+4);$x -lt $bounds.Right-$rect.L-4;$x+=3) {
                        for ($y=[int]($bounds.Top-$rect.T+4);$y -lt $bounds.Bottom-$rect.T-4;$y+=3) {
                            if ($x -ge 0 -and $x -lt $w -and $y -ge 0 -and $y -lt $h) {
                                $p=$bitmap.GetPixel($x,$y);$samples++
                                if ($p.R -gt 160 -and $p.G -gt 160 -and $p.B -gt 150) { $bright++ }
                            }
                        }
                    }
                    $painted=$painted -and $samples -gt 20 -and $bright -gt $samples*0.2
                }
                if ($painted) { break }
            }
            if (!$painted) { Start-Sleep -Milliseconds 250 }
        } while (!$painted -and [DateTime]::UtcNow -lt $deadline)
        $bitmap.Save((Join-Path $OutputDir $Name),[Drawing.Imaging.ImageFormat]::Png)
        if (!$painted) { throw "Native capture $Name did not contain the drawn usable UI (method $method)." }
        Write-Host "Native Windows capture $Name ${w}x${h}; $($colors.Count) sampled colours; $method."
    } finally { $g.Dispose();$bitmap.Dispose() }
}
function Wait-Control([string]$Name, [int]$Seconds=45) {
    $deadline=[DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        $app.Refresh()
        if ($app.HasExited) { throw "App exited before $Name became usable." }
        if ($app.MainWindowHandle) {
            $root=[Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            $control=$root.FindFirst([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Name))
            if ($control -and !$control.Current.IsOffscreen -and $control.Current.IsEnabled) { return $control }
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Real $Name control did not become usable within $Seconds seconds."
}
function Check-Settings {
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
}
try {
    # "Cold" means a new isolated WebView2 profile, not an OS disk-cache flush.
    # Each corresponding second start reuses that exact profile.
    foreach ($mode in @('normal','forced-accessibility')) {
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = if ($mode -eq 'normal') { $oldBrowserArgs } else { "$oldBrowserArgs --force-renderer-accessibility" }
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $profiles $mode
        foreach ($start in @('cold-profile','second-start')) {
            $clock=[Diagnostics.Stopwatch]::StartNew()
            $controlMs=$null
            try {
                $app=Start-Process -FilePath $Executable -PassThru
                [void]$app.WaitForInputIdle(30000)
                $add=Wait-Control 'Add files'
                $controlMs=$clock.ElapsedMilliseconds
                [void][HallNativeCapture]::ShowWindow($app.MainWindowHandle,3)
                [void][HallNativeCapture]::SetForegroundWindow($app.MainWindowHandle)
                $name="windows-launch-$mode-$start.png"
                Capture $name $add
                $paintMs=$clock.ElapsedMilliseconds
                $measurements += @{mode=$mode;start=$start;controlReadyMs=$controlMs;usablePaintMs=$paintMs;status='passed';screenshot=$name}
                Write-Host "STARTUP $mode $start control=${controlMs}ms usable-paint=${paintMs}ms"
                if ($mode -eq 'normal' -and $start -eq 'cold-profile') {
                    Copy-Item -LiteralPath (Join-Path $OutputDir $name) -Destination (Join-Path $OutputDir 'windows-operator.png') -Force
                    Check-Settings
                }
            } catch {
                $failures += "$mode $start : $_"
                $measurements += @{mode=$mode;start=$start;controlReadyMs=$controlMs;elapsedMs=$clock.ElapsedMilliseconds;status='failed';error="$_"}
            } finally {
                if ($app -and !$app.HasExited) { Stop-Process -Id $app.Id -Force; [void]$app.WaitForExit(5000) }
                $app=$null
                $measurements | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutputDir 'windows-startup.json')
            }
        }
    }
    if ($failures.Count) { throw ($failures -join "`n") }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $oldBrowserArgs
    $env:WEBVIEW2_USER_DATA_FOLDER = $oldProfile
    if (Test-Path -LiteralPath $profiles) { Remove-Item -LiteralPath $profiles -Recurse -Force -ErrorAction SilentlyContinue }
    if ($null -ne $original) { [IO.File]::WriteAllBytes($sessionPath,$original) }
    elseif (Test-Path -LiteralPath $sessionPath) { Remove-Item -LiteralPath $sessionPath -Force }
}
