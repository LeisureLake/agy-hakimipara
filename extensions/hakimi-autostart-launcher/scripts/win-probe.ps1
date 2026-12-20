param(
  [string]$ExtraNames = ""
)

$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$cacheDir = Join-Path ([System.IO.Path]::GetTempPath()) "hakimi-autostart-cache"
$dllPath = Join-Path $cacheDir "WinProbeNative_v1.dll"

if (-not (Test-Path -LiteralPath $dllPath)) {
  if (-not (Test-Path -LiteralPath $cacheDir)) {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
  }
  $code = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class WinProbeNative {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    public class WinInfo {
        public uint Pid;
        public long Hwnd;
        public string ClassName;
        public string Title;
        public bool Visible;
        public int Width;
        public int Height;
    }

    public static List<WinInfo> GetWindowsForPids(HashSet<uint> targetPids) {
        var list = new List<WinInfo>();
        EnumWindows((hWnd, lParam) => {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (targetPids.Contains(pid)) {
                var sbClass = new StringBuilder(256);
                var sbTitle = new StringBuilder(512);
                GetClassName(hWnd, sbClass, sbClass.Capacity);
                GetWindowText(hWnd, sbTitle, sbTitle.Capacity);
                RECT r;
                GetWindowRect(hWnd, out r);
                bool vis = IsWindowVisible(hWnd);
                string cls = sbClass.ToString();
                string title = sbTitle.ToString();
                if (vis || cls == "WeChatLoginWndForPC" || cls == "WeChatMainWndForPC") {
                    list.Add(new WinInfo {
                        Pid = pid,
                        Hwnd = hWnd.ToInt64(),
                        ClassName = cls,
                        Title = title,
                        Visible = vis,
                        Width = r.Right - r.Left,
                        Height = r.Bottom - r.Top
                    });
                }
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
"@
  Add-Type -TypeDefinition $code -OutputAssembly $dllPath -OutputType Library
}

try {
  [void][System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($dllPath))
} catch {}

$targetNames = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
foreach ($n in @("QQ", "Weixin", "WeChat")) { [void]$targetNames.Add($n) }
if ($ExtraNames) {
  foreach ($part in ($ExtraNames -split ',')) {
    $clean = $part.Trim() -replace '\.exe$', ''
    if ($clean) { [void]$targetNames.Add($clean) }
  }
}

$procs = @(Get-Process | Where-Object { $targetNames.Contains($_.ProcessName) })

$winTargetPids = New-Object 'System.Collections.Generic.HashSet[uint32]'
foreach ($p in $procs) {
  if ($p.ProcessName -in @("QQ", "Weixin", "WeChat")) {
    [void]$winTargetPids.Add([uint32]$p.Id)
  }
}

$allWindows = @()
if ($winTargetPids.Count -gt 0 -and ("WinProbeNative" -as [type])) {
  $allWindows = [WinProbeNative]::GetWindowsForPids($winTargetPids)
}

function Get-Group($names) {
  $matched = @($procs | Where-Object { $names -contains $_.ProcessName })
  $pids = @($matched | ForEach-Object { [int]$_.Id })
  $wins = @($allWindows | Where-Object { $pids -contains [int]$_.Pid } | ForEach-Object {
    @{
      pid = [int]$_.Pid
      className = $_.ClassName
      title = $_.Title
      visible = $_.Visible
      width = $_.Width
      height = $_.Height
    }
  })
  return @{
    running = ($matched.Count -gt 0)
    count = $matched.Count
    pids = $pids
    windows = $wins
  }
}

$qqGroup = Get-Group @("QQ")
$qqState = "stopped"
if ($qqGroup.running) {
  $visibleQqWins = @($qqGroup.windows | Where-Object { $_.visible -and $_.width -gt 200 -and $_.height -gt 200 })
  $hasLargeMain = @($visibleQqWins | Where-Object { $_.width -ge 650 -and $_.height -ge 500 }).Count -gt 0
  if ($hasLargeMain) {
    $qqState = "logged_in_or_main"
  } elseif ($visibleQqWins.Count -gt 0) {
    $qqState = "login_or_compact"
  } else {
    $qqState = "background_or_tray"
  }
}

$wechatGroup = Get-Group @("Weixin", "WeChat")
$wechatState = "stopped"
if ($wechatGroup.running) {
  $mainWin = $wechatGroup.windows | Where-Object {
    $_.className -eq "WeChatMainWndForPC" -or
    ($_.visible -and $_.width -ge 550 -and $_.height -ge 450 -and ($_.title -match '微信|WeChat|Weixin' -or $_.className -match '^Qt'))
  } | Select-Object -First 1
  $loginWin = $wechatGroup.windows | Where-Object {
    $_.className -eq "WeChatLoginWndForPC" -or
    ($_.visible -and $_.width -ge 200 -and $_.height -ge 200 -and ($_.title -match '微信|登录|WeChat|Weixin' -or $_.className -match '^Qt'))
  } | Select-Object -First 1
  if ($mainWin) {
    $wechatState = "logged_in"
  } elseif ($loginWin) {
    $wechatState = "login_window"
  } else {
    $wechatState = "running"
  }
}

$runningByName = @{}
foreach ($p in $procs) {
  $key = $p.ProcessName.ToLowerInvariant()
  if (-not $runningByName.ContainsKey($key)) {
    $runningByName[$key] = @()
  }
  $runningByName[$key] += [int]$p.Id
}

@{
  timestamp = (Get-Date).ToString("o")
  qq = @{
    running = $qqGroup.running
    count = $qqGroup.count
    pids = $qqGroup.pids
    state = $qqState
  }
  wechat = @{
    running = $wechatGroup.running
    count = $wechatGroup.count
    pids = $wechatGroup.pids
    state = $wechatState
  }
  runningByName = $runningByName
} | ConvertTo-Json -Depth 5 -Compress
