param(
  [string]$TargetUin = "",
  [string]$TargetNickname = "",
  [switch]$ClickLogin
)

$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class QqWinFocus {
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@

function Emit-Result($status, $message, $extra = @{}) {
  $obj = @{
    status = $status
    message = $message
    targetUin = $TargetUin
    targetNickname = $TargetNickname
  }
  foreach ($k in $extra.Keys) { $obj[$k] = $extra[$k] }
  $obj | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

$qqProcs = @(Get-Process -Name "QQ" -ErrorAction SilentlyContinue)
if ($qqProcs.Count -eq 0) {
  Emit-Result "not_running" "未检测到 QQ 进程"
}

$qqPids = @($qqProcs | ForEach-Object { $_.Id })
$root = [System.Windows.Automation.AutomationElement]::RootElement
$winCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window
)

$topWins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
$qqWins = @()
foreach ($w in $topWins) {
  try {
    if ($qqPids -contains $w.Current.ProcessId) {
      $rect = $w.Current.BoundingRectangle
      if (-not [double]::IsInfinity($rect.Width) -and $rect.Width -gt 200 -and $rect.Height -gt 200) {
        $qqWins += $w
      }
    }
  } catch {}
}

if ($qqWins.Count -eq 0) {
  Emit-Result "no_visible_window" "QQ 进程在后台或托盘运行，未发现可见窗口" @{ pids = $qqPids }
}

function Scan-QqWindow($w) {
  $rect = $w.Current.BoundingRectangle
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($w, 0))
  $visited = 0
  $loginBtn = $null
  $switchBtn = $null
  $hasMainMarker = $false
  $hasPhoneConfirm = $false
  $matchedTarget = $false

  while ($queue.Count -gt 0 -and $visited -lt 260) {
    $item = $queue.Dequeue()
    $node = $item[0]
    $depth = $item[1]
    $visited++

    $name = ""
    $ct = ""
    try {
      $name = [string]$node.Current.Name
      $ct = [string]$node.Current.ControlType.ProgrammaticName
    } catch { continue }

    if ($name) {
      if (($TargetUin -and $name -like "*$TargetUin*") -or ($TargetNickname -and $name -like "*$TargetNickname*")) {
        $matchedTarget = $true
      }
      if ($name -match "请在手机|手机QQ确认|扫码登录|二维码已失效") {
        $hasPhoneConfirm = $true
      }
      if ($name -match "消息|联系人|群聊|搜索" -and $rect.Width -ge 650 -and $rect.Height -ge 480) {
        $hasMainMarker = $true
      }
      if (($ct -eq "ControlType.Button" -or $ct -eq "ControlType.Text") -and ($name -eq "登录" -or $name -eq "安全登录" -or $name -eq "立即登录")) {
        if (-not $loginBtn) { $loginBtn = $node }
      }
      if ($ct -eq "ControlType.Button" -and ($name -match "切换账号|下拉|更多账号")) {
        if (-not $switchBtn) { $switchBtn = $node }
      }
    }

    if ($depth -lt 12) {
      try {
        $child = $walker.GetFirstChild($node)
        while ($child -ne $null) {
          $queue.Enqueue(@($child, $depth + 1))
          $child = $walker.GetNextSibling($child)
        }
      } catch {}
    }
  }

  return @{
    win = $w
    rect = $rect
    loginBtn = $loginBtn
    switchBtn = $switchBtn
    hasMainMarker = $hasMainMarker
    hasPhoneConfirm = $hasPhoneConfirm
    matchedTarget = $matchedTarget
  }
}

$scans = @($qqWins | ForEach-Object { Scan-QqWindow $_ })

# Prioritize any active login window first (supports multi-open when personal QQ is already open!)
$loginScan = $scans | Where-Object { $_.loginBtn -or $_.hasPhoneConfirm } | Select-Object -First 1
if ($loginScan) {
  $w = $loginScan.win
  try {
    $hwnd = [IntPtr]$w.Current.NativeWindowHandle
    if ($hwnd -ne [IntPtr]::Zero) {
      [QqWinFocus]::ShowWindow($hwnd, 9) | Out-Null
      [QqWinFocus]::SetForegroundWindow($hwnd) | Out-Null
    }
  } catch {}

  if ($loginScan.hasPhoneConfirm -and -not $loginScan.loginBtn) {
    Emit-Result "waiting_user_confirm" "QQ 正在等待手机确认或扫码登录，请完成确认" @{
      matchedTarget = $loginScan.matchedTarget
      windowTitle = $w.Current.Name
    }
  }

  if ($ClickLogin -and $loginScan.loginBtn) {
    $matchedTarget = $loginScan.matchedTarget
    if (-not $matchedTarget -and $loginScan.switchBtn) {
      try {
        $p = $loginScan.switchBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $p.Invoke()
        Start-Sleep -Milliseconds 600
        $rescan = Scan-QqWindow $w
        $matchedTarget = $rescan.matchedTarget
      } catch {}
    }

    if ($matchedTarget) {
      try {
        $inv = $loginScan.loginBtn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $inv.Invoke()
        Emit-Result "clicked_login" "已定位目标账号 ($TargetUin) 并自动触发登录按钮" @{
          matchedTarget = $true
          windowTitle = $w.Current.Name
        }
      } catch {
        Emit-Result "waiting_user_confirm" "已定位目标账号 ($TargetUin)，请手动点击登录按钮" @{
          matchedTarget = $true
          error = $_.Exception.Message
        }
      }
    } else {
      Emit-Result "waiting_user_confirm" "检测到 QQ 登录窗口，但当前选中账号非 $TargetUin ($TargetNickname)，请手动选择目标账号登录" @{
        matchedTarget = $false
        windowTitle = $w.Current.Name
      }
    }
  }

  Emit-Result "login_window_detected" "检测到 QQ 登录窗口" @{
    matchedTarget = $loginScan.matchedTarget
    windowTitle = $w.Current.Name
  }
}

$mainScan = $scans | Where-Object { $_.hasMainMarker -or ($_.rect.Width -ge 650 -and $_.rect.Height -ge 480) } | Select-Object -First 1
if ($mainScan) {
  Emit-Result "already_logged_in" "检测到 QQ 主窗口已打开" @{
    windowTitle = $mainScan.win.Current.Name
    width = [int]$mainScan.rect.Width
    height = [int]$mainScan.rect.Height
  }
}

Emit-Result "unknown_window" "检测到 QQ 窗口但未识别到标准登录控件，请人工确认" @{
  windowTitle = $qqWins[0].Current.Name
}
