param([Parameter(Mandatory=$true)][int]$AppPid,[Parameter(Mandatory=$true)][string]$OutputDir)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class HallDesktopProof {
  public delegate bool EnumProc(IntPtr hwnd,IntPtr param);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int L,T,R,B; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb,IntPtr param);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  [DllImport("user32.dll")] public static extern long GetWindowLongPtrW(IntPtr h,int index);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls,string title);
}
'@
$script:hall=[IntPtr]::Zero
$script:main=[IntPtr]::Zero
[void][HallDesktopProof]::EnumWindows({
    param($h,$unused)
    [uint32]$p=0
    [void][HallDesktopProof]::GetWindowThreadProcessId($h,[ref]$p)
    if ($p -eq $AppPid) {
        $s=[Text.StringBuilder]::new(256)
        [void][HallDesktopProof]::GetWindowText($h,$s,256)
        if ($s.ToString().EndsWith('Hall')) { $script:hall=$h }
        elseif ($s.ToString() -eq 'Hall Presenter') { $script:main=$h }
    }
    return $true
},[IntPtr]::Zero)
if ($script:hall -eq [IntPtr]::Zero -or $script:main -eq [IntPtr]::Zero) { throw 'Native hall/control HWNDs not found.' }
$style=[HallDesktopProof]::GetWindowLongPtrW($script:hall,-20)
if (($style -band 8) -eq 0) { throw 'Hall window is not WS_EX_TOPMOST.' }
$r=[HallDesktopProof+Rect]::new()
[void][HallDesktopProof]::GetWindowRect($script:hall,[ref]$r)
$result=@{topmost=$true;bounds=@($r.L,$r.T,$r.R,$r.B);focusChecks=@()}
$shell=[HallDesktopProof]::FindWindow('Shell_TrayWnd',$null)
foreach ($entry in @(@('operator',$script:main),@('taskbar',$shell))) {
    if ($entry[1] -eq [IntPtr]::Zero) {
        $result.focusChecks+=@{target=$entry[0];result='unavailable';reason='Explorer taskbar absent on this runner'}
        continue
    }
    $focused=[HallDesktopProof]::SetForegroundWindow($entry[1])
    Start-Sleep -Milliseconds 600
    $foreground=[HallDesktopProof]::GetForegroundWindow()
    if (!$focused -and $foreground -ne $entry[1]) { throw "Could not place $($entry[0]) in foreground for the real desktop check." }
    $w=$r.R-$r.L;$h=$r.B-$r.T
    $bitmap=[Drawing.Bitmap]::new($w,$h)
    $g=[Drawing.Graphics]::FromImage($bitmap)
    try {
        $g.CopyFromScreen($r.L,$r.T,0,0,$bitmap.Size)
        $file="windows-black-after-$($entry[0])-focus.png"
        $bitmap.Save((Join-Path $OutputDir $file),[Drawing.Imaging.ImageFormat]::Png)
        $nonblack=0;$samples=0
        for ($x=0;$x -lt $w;$x+=3) { for ($y=0;$y -lt $h;$y+=3) {
            $p=$bitmap.GetPixel($x,$y);$samples++
            if ($p.R -gt 2 -or $p.G -gt 2 -or $p.B -gt 2) { $nonblack++ }
        }}
        $result.focusChecks+=@{target=$entry[0];result='passed';foreground=$foreground.ToInt64();samples=$samples;nonblack=$nonblack;screenshot=$file}
        if ($nonblack) { throw "Hall desktop has $nonblack non-black samples after $($entry[0]) focus." }
    } finally { $g.Dispose();$bitmap.Dispose() }
}
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $OutputDir 'windows-taskbar-proof.json')
