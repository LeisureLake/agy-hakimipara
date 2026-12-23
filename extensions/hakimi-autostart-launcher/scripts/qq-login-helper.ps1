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

$UinPattern = '^[1-9][0-9]{4,11}$'
$TargetUin = [string]$TargetUin
$TargetUin = $TargetUin.Trim()
$HasValidTargetUin = ($TargetUin -cmatch $UinPattern)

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

function Get-VisibleQqWindows {
  $qqProcs = @(Get-Process -Name "QQ" -ErrorAction SilentlyContinue)
  if ($qqProcs.Count -eq 0) {
    return @{ hasProcess = $false; pids = @(); windows = @() }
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
  return @{ hasProcess = $true; pids = $qqPids; windows = $qqWins }
}

function Scan-QqWindow($w) {
  $rect = $w.Current.BoundingRectangle
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($w, 0))
  $visited = 0
  $loginBtns = @()
  $switchBtns = @()
  $selectedAccounts = @()
  $hasMainMarker = $false
  $hasPhoneConfirm = $false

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

    if ($ct -eq 'ControlType.ListItem' -and $name) {
      $patternObj = $null
      try {
        if ($node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$patternObj)) {
          $sel = [System.Windows.Automation.SelectionItemPattern]$patternObj
          if ($sel.Current.IsSelected) {
            $selectedAccounts += $name.Trim()
          }
        }
      } catch {}
    }

    if ($name) {
      if ($name -match "请在手机|手机QQ确认|手机确认|扫码登录|扫描二维码|二维码已失效|安全验证|身份验证|确认登录") {
        $hasPhoneConfirm = $true
      }
      if ($name -match "消息|联系人|群聊|搜索" -and $rect.Width -ge 650 -and $rect.Height -ge 480) {
        $hasMainMarker = $true
      }
      if (($ct -eq "ControlType.Button" -or $ct -eq "ControlType.Text") -and ($name -match "^(登\s*录|安全登录|立即登录)$")) {
        $loginBtns += $node
      }
      if ($ct -eq "ControlType.Button" -and ($name -match "^切换(账号|帐号|QQ号)$")) {
        $switchBtns += $node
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

  $matchedTarget = ($HasValidTargetUin -and $selectedAccounts.Count -eq 1 -and ($selectedAccounts[0] -ceq $TargetUin))
  $loginBtn = if ($loginBtns.Count -eq 1) { $loginBtns[0] } else { $null }
  $switchBtn = if ($switchBtns.Count -eq 1) { $switchBtns[0] } else { $null }

  return @{
    win = $w
    rect = $rect
    loginBtn = $loginBtn
    loginBtnCount = $loginBtns.Count
    switchBtn = $switchBtn
    switchBtnCount = $switchBtns.Count
    selectedAccounts = $selectedAccounts
    hasMainMarker = $hasMainMarker
    hasPhoneConfirm = $hasPhoneConfirm
    matchedTarget = $matchedTarget
  }
}

function Test-CanClickLogin($scan, $windowCount) {
  if ($null -eq $scan) { return $false }
  if ($windowCount -ne 1) { return $false }
  if (-not $HasValidTargetUin) { return $false }
  if ($scan.hasPhoneConfirm) { return $false }
  if (-not $scan.matchedTarget) { return $false }
  if ($scan.selectedAccounts.Count -ne 1) { return $false }
  if (-not ($scan.selectedAccounts[0] -ceq $TargetUin)) { return $false }
  if ($scan.loginBtnCount -ne 1 -or $null -eq $scan.loginBtn) { return $false }
  try {
    if (-not $scan.loginBtn.Current.IsEnabled) { return $false }
  } catch { return $false }
  return $true
}

function Invoke-Element($el) {
  if ($null -eq $el) { return $false }
  $patternObj = $null
  try {
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$patternObj)) {
      $inv = [System.Windows.Automation.InvokePattern]$patternObj
      $inv.Invoke()
      return $true
    }
  } catch {}
  return $false
}

$winInfo = Get-VisibleQqWindows
if (-not $winInfo.hasProcess) {
  Emit-Result "not_running" "未检测到 QQ 进程"
}
$qqWins = @($winInfo.windows)
if ($qqWins.Count -eq 0) {
  Emit-Result "no_visible_window" "QQ 进程在后台或托盘运行，未发现可见窗口" @{ pids = $winInfo.pids }
}

$scans = @($qqWins | ForEach-Object { Scan-QqWindow $_ })
$loginScan = $scans | Where-Object { $_.loginBtnCount -gt 0 -or $_.hasPhoneConfirm } | Select-Object -First 1

if ($loginScan) {
  $w = $loginScan.win
  try {
    $hwnd = [IntPtr]$w.Current.NativeWindowHandle
    if ($hwnd -ne [IntPtr]::Zero) {
      [QqWinFocus]::ShowWindow($hwnd, 9) | Out-Null
      [QqWinFocus]::SetForegroundWindow($hwnd) | Out-Null
    }
  } catch {}

  if ($loginScan.hasPhoneConfirm) {
    Emit-Result "waiting_user_confirm" "QQ 正在等待手机确认、扫码或安全验证，请手动完成确认" @{
      matchedTarget = $loginScan.matchedTarget
      windowCount = $qqWins.Count
      windowTitle = $w.Current.Name
    }
  }

  if ($ClickLogin -and $loginScan.loginBtnCount -gt 0) {
    if (-not $HasValidTargetUin) {
      Emit-Result "waiting_user_confirm" "未配置有效的目标 QQ 号，已跳过自动点击登录（请手动确认）" @{
        matchedTarget = $false
        windowCount = $qqWins.Count
        windowTitle = $w.Current.Name
      }
    }

    if ($qqWins.Count -ne 1) {
      Emit-Result "waiting_user_confirm" "检测到多个 QQ 可见窗口（$($qqWins.Count) 个），为防误点已跳过自动登录，请手动确认" @{
        matchedTarget = $false
        windowCount = $qqWins.Count
        windowTitle = $w.Current.Name
      }
    }

    if (Test-CanClickLogin $loginScan $qqWins.Count) {
      if (Invoke-Element $loginScan.loginBtn) {
        Emit-Result "clicked_login" "已校验唯一选中账号 ($TargetUin) 并触发登录按钮" @{
          matchedTarget = $true
          windowCount = 1
          windowTitle = $w.Current.Name
        }
      }
      Emit-Result "waiting_user_confirm" "已校验目标账号 ($TargetUin)，但无法自动触发登录按钮，请手动点击" @{
        matchedTarget = $true
        windowCount = 1
        windowTitle = $w.Current.Name
      }
    }

    if ($loginScan.switchBtnCount -eq 1 -and $null -ne $loginScan.switchBtn) {
      $switched = Invoke-Element $loginScan.switchBtn
      if ($switched) {
        Start-Sleep -Milliseconds 600
        $winInfo2 = Get-VisibleQqWindows
        $qqWins2 = @($winInfo2.windows)
        if ($qqWins2.Count -ne 1) {
          Emit-Result "waiting_user_confirm" "切换账号后检测到 $($qqWins2.Count) 个 QQ 窗口，已停止自动点击，请手动选择登录" @{
            matchedTarget = $false
            windowCount = $qqWins2.Count
          }
        }
        $rescan = Scan-QqWindow $qqWins2[0]
        if (Test-CanClickLogin $rescan $qqWins2.Count) {
          if (Invoke-Element $rescan.loginBtn) {
            Emit-Result "clicked_login" "切换后已校验唯一选中账号 ($TargetUin) 并触发登录按钮" @{
              matchedTarget = $true
              windowCount = 1
              windowTitle = $qqWins2[0].Current.Name
            }
          }
          Emit-Result "waiting_user_confirm" "切换后已校验目标账号 ($TargetUin)，但无法自动触发登录按钮，请手动点击" @{
            matchedTarget = $true
            windowCount = 1
            windowTitle = $qqWins2[0].Current.Name
          }
        }
      }
    }

    Emit-Result "waiting_user_confirm" "检测到 QQ 登录窗口，但未能唯一精确匹配当前选中账号 $TargetUin，请手动选择目标账号登录" @{
      matchedTarget = $false
      windowCount = $qqWins.Count
      selectedCount = $loginScan.selectedAccounts.Count
      loginBtnCount = $loginScan.loginBtnCount
      windowTitle = $w.Current.Name
    }
  }

  Emit-Result "login_window_detected" "检测到 QQ 登录窗口" @{
    matchedTarget = $loginScan.matchedTarget
    windowCount = $qqWins.Count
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

Emit-Result "unknown_window" "未识别到 QQ 登录控件（新版 QQNT 默认未暴露无障碍控件树，建议使用 QQ 自带自动登录或手动点击）" @{
  windowTitle = $qqWins[0].Current.Name
}
