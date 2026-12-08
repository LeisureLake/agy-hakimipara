param(
  [ValidateSet('check', 'poll', 'send')]
  [string]$Action = 'check',
  [string]$ChatName = '',
  [string]$TextBase64 = '',
  [string]$ImagesJsonBase64 = '',
  [string]$WatchCsv = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class WxWin32Native {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool SetForegroundWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

  public const uint WM_CHAR = 0x0102;
  public const uint WM_KEYDOWN = 0x0100;
  public const uint WM_KEYUP = 0x0101;
  public const int VK_RETURN = 0x0D;

  public static List<Tuple<IntPtr, string, string, uint>> ListVisibleWindows() {
    var list = new List<Tuple<IntPtr, string, string, uint>>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      var sbTitle = new StringBuilder(512);
      GetWindowText(hWnd, sbTitle, sbTitle.Capacity);
      var title = sbTitle.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      var sbCls = new StringBuilder(256);
      GetClassName(hWnd, sbCls, sbCls.Capacity);
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      list.Add(Tuple.Create(hWnd, title, sbCls.ToString().Trim(), pid));
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@

function Find-WeChatProcess {
  $p4 = Get-Process -Name 'Weixin' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p4) { return @{ running = $true; name = 'Weixin.exe (4.x)'; pid = $p4.Id; is4x = $true } }
  $p3 = Get-Process -Name 'WeChat' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p3) { return @{ running = $true; name = 'WeChat.exe (3.9)'; pid = $p3.Id; is4x = $false } }
  return @{ running = $false; name = ''; pid = 0; is4x = $false }
}

function Find-MainWindowElement {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  foreach ($cls in @('Qt51514QWindowIcon', 'Weixin', 'WeChatMainWndForPC')) {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, $cls)
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
    if ($el) { return $el }
  }
  foreach ($t in @('微信', 'WeChat', 'Weixin')) {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $t)
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
    if ($el) { return $el }
  }
  return $null
}

function Get-DetachedChatWindows {
  $wxPids = New-Object System.Collections.Generic.HashSet[uint32]
  foreach ($pname in @('Weixin', 'WeChat')) {
    foreach ($p in (Get-Process -Name $pname -ErrorAction SilentlyContinue)) {
      [void]$wxPids.Add([uint32]$p.Id)
    }
  }
  if ($wxPids.Count -eq 0) { return @() }
  $out = @()
  foreach ($w in [WxWin32Native]::ListVisibleWindows()) {
    $pid = [uint32]$w.Item4
    if (-not $wxPids.Contains($pid)) { continue }
    $title = $w.Item2
    $cls = $w.Item3
    if ($title -eq '微信' -or $title -eq 'WeChat' -or $title -eq 'Weixin') { continue }
    if ($cls -eq 'ChatWnd' -or ($cls -like '*Qt*' -and $cls -like '*QWindow*')) {
      $out += $w
    }
  }
  return $out
}

function Post-TextBackground([IntPtr]$hwnd, [string]$text) {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $targetHwnd = $hwnd
    if ($el) {
      $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
      $edit = $el.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $editCond)
      if ($edit -and $edit.Current.NativeWindowHandle -ne 0) {
        $targetHwnd = [IntPtr]$edit.Current.NativeWindowHandle
      }
    }
    $lines = $text -replace "`r`n", "`n" -split "`n"
    for ($i = 0; $i -lt $lines.Length; $i++) {
      foreach ($ch in $lines[$i].ToCharArray()) {
        [void][WxWin32Native]::PostMessage($targetHwnd, [WxWin32Native]::WM_CHAR, [IntPtr][int][char]$ch, [IntPtr]0)
        Start-Sleep -Milliseconds 2
      }
      if ($i -lt ($lines.Length - 1)) {
        [void][WxWin32Native]::PostMessage($targetHwnd, [WxWin32Native]::WM_KEYDOWN, [IntPtr][WxWin32Native]::VK_RETURN, [IntPtr]0)
        [void][WxWin32Native]::PostMessage($targetHwnd, [WxWin32Native]::WM_KEYUP, [IntPtr][WxWin32Native]::VK_RETURN, [IntPtr]0)
        Start-Sleep -Milliseconds 30
      }
    }
    [void][WxWin32Native]::PostMessage($targetHwnd, [WxWin32Native]::WM_KEYDOWN, [IntPtr][WxWin32Native]::VK_RETURN, [IntPtr]0)
    [void][WxWin32Native]::PostMessage($targetHwnd, [WxWin32Native]::WM_KEYUP, [IntPtr][WxWin32Native]::VK_RETURN, [IntPtr]0)
    return $true
  } catch {
    return $false
  }
}

function Invoke-ClickElement([System.Windows.Automation.AutomationElement]$el) {
  if (-not $el) { return $false }
  $invokePat = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$invokePat)) {
    $invokePat.Invoke()
    return $true
  }
  $selPat = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selPat)) {
    $selPat.Select()
    return $true
  }
  return $false
}

if ($Action -eq 'check') {
  $proc = Find-WeChatProcess
  $obj = @{
    ok = $true
    platform = 'win32'
    nativeEngine = 'dotnet-uia'
    nativeReady = $true
    wechatRunning = $proc.running
    wechatProcess = $proc.name
    wechatIs4x = $proc.is4x
  }
  Write-Output ($obj | ConvertTo-Json -Compress)
  exit 0
}

if ($Action -eq 'poll') {
  $watchSet = New-Object System.Collections.Generic.HashSet[string]
  if ($WatchCsv) {
    foreach ($part in ($WatchCsv -split ',')) {
      $p = $part.Trim()
      if ($p) { [void]$watchSet.Add($p) }
    }
  }
  $items = New-Object System.Collections.ArrayList

  # 1. 读取已独立弹出的聊天窗口尾条
  foreach ($w in (Get-DetachedChatWindows)) {
    $title = $w.Item2
    if ($watchSet.Count -gt 0 -and -not $watchSet.Contains($title)) { continue }
    try {
      $winEl = [System.Windows.Automation.AutomationElement]::FromHandle($w.Item1)
      if (-not $winEl) { continue }
      $listCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::List)
      $lists = $winEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCond)
      $targetList = $null
      foreach ($l in $lists) {
        if ($l.Current.Name -eq '消息') { $targetList = $l; break }
      }
      if (-not $targetList -and $lists.Count -gt 0) { $targetList = $lists[$lists.Count - 1] }
      if (-not $targetList) { continue }
      $itemCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
      $children = $targetList.FindAll([System.Windows.Automation.TreeScope]::Children, $itemCond)
      $startIdx = [Math]::Max(0, $children.Count - 6)
      for ($i = $startIdx; $i -lt $children.Count; $i++) {
        $li = $children[$i]
        $raw = ($li.Current.Name + '').Trim()
        if (-not $raw -or $raw -eq '查看更多消息' -or $raw -eq '[图片]' -or $raw -eq '[动画表情]') { continue }
        $textCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
        $texts = $li.FindAll([System.Windows.Automation.TreeScope]::Descendants, $textCond)
        $subList = @()
        foreach ($t in $texts) {
          $tv = ($t.Current.Name + '').Trim()
          if ($tv) { $subList += $tv }
        }
        $senderName = $title
        $msgText = $raw
        $isGroup = $false
        if ($subList.Count -ge 2 -and $subList[0] -ne $raw) {
          $senderName = $subList[0]
          $msgText = ($subList[1..($subList.Count - 1)] -join ' ').Trim()
          $isGroup = ($senderName -ne $title)
        }
        [void]$items.Add(@{
          source = 'window'
          chatKey = $title
          chatName = $title
          isGroup = $isGroup
          senderName = $senderName
          text = $msgText
        })
      }
    } catch {}
  }

  # 2. 读取主窗口左侧会话列表预览
  $mainEl = Find-MainWindowElement
  if ($mainEl) {
    try {
      $listCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::List)
      $lists = $mainEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $listCond)
      $sessList = $null
      foreach ($l in $lists) {
        if ($l.Current.Name -eq '会话') { $sessList = $l; break }
      }
      if (-not $sessList -and $lists.Count -gt 0) { $sessList = $lists[0] }
      if ($sessList) {
        $itemCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
        $rows = $sessList.FindAll([System.Windows.Automation.TreeScope]::Children, $itemCond)
        $lim = [Math]::Min(20, $rows.Count)
        for ($i = 0; $i -lt $lim; $i++) {
          $raw = ($rows[$i].Current.Name + '').Trim()
          if (-not $raw) { continue }
          $lines = @($raw -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
          $cname = if ($lines.Count -ge 1) { $lines[0] } else { $raw }
          if ($watchSet.Count -gt 0 -and -not $watchSet.Contains($cname)) { continue }
          $preview = if ($lines.Count -ge 2) { $lines[$lines.Count - 1] } else { '' }
          if (-not $preview) { continue }
          $isGroup = $false
          $senderName = $cname
          $txt = $preview
          if ($preview -match '^([^:：]{1,24})[:：]\s*(.+)$' -and -not ($preview -like 'http*')) {
            $senderName = $Matches[1].Trim()
            $txt = $Matches[2].Trim()
            $isGroup = ($senderName -ne $cname)
          }
          [void]$items.Add(@{
            source = 'session'
            chatKey = $cname
            chatName = $cname
            isGroup = $isGroup
            senderName = $senderName
            text = $txt
            rawSummary = $raw
          })
        }
      }
    } catch {}
  }

  Write-Output (ConvertTo-Json -InputObject @($items) -Compress -Depth 4)
  exit 0
}

if ($Action -eq 'send') {
  $text = if ($TextBase64) { [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TextBase64)) } else { '' }
  $images = @()
  if ($ImagesJsonBase64) {
    $rawJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($ImagesJsonBase64))
    $parsed = $rawJson | ConvertFrom-Json
    if ($parsed) { $images = @($parsed | Where-Object { $_ -and (Test-Path $_) }) }
  }

  # 1. 仅发文字且存在独立窗口时，优先走零焦点后台 PostMessage
  if ($text -and $images.Count -eq 0) {
    foreach ($w in (Get-DetachedChatWindows)) {
      if ($w.Item2 -eq $ChatName -or $w.Item2.Contains($ChatName)) {
        if (Post-TextBackground -hwnd $w.Item1 -text $text) {
          Write-Output (@{ ok = $true; channel = 'zero-focus' } | ConvertTo-Json -Compress)
          exit 0
        }
      }
    }
  }

  # 2. 回退主窗口 UIA 切会话 + 剪贴板粘贴发送（支持文字与图片）
  $mainEl = Find-MainWindowElement
  if (-not $mainEl) {
    throw '未找到运行中的 PC 微信窗口，请先登录微信客户端'
  }
  $mainHwnd = [IntPtr]$mainEl.Current.NativeWindowHandle
  if ($mainHwnd -ne [IntPtr]::Zero) {
    [void][WxWin32Native]::SetForegroundWindow($mainHwnd)
    Start-Sleep -Milliseconds 80
  }

  $switched = $false
  $nameCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $ChatName)
  $liCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)
  $matchItem = $mainEl.FindFirst([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.AndCondition($nameCond, $liCond)))
  if ($matchItem -and (Invoke-ClickElement $matchItem)) {
    $switched = $true
  }
  if (-not $switched) {
    $editCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $edits = $mainEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
    if ($edits.Count -gt 0) {
      $searchEdit = $edits[0]
      $searchEdit.SetFocus()
      [System.Windows.Forms.Clipboard]::SetText($ChatName)
      [System.Windows.Forms.SendKeys]::SendWait('^a^v')
      Start-Sleep -Milliseconds 350
      [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      Start-Sleep -Milliseconds 200
      $switched = $true
    }
  }
  if (-not $switched) {
    throw "未能切换到目标微信会话: $ChatName"
  }

  $editCond2 = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  $edits2 = $mainEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond2)
  $inputEdit = if ($edits2.Count -ge 2) { $edits2[$edits2.Count - 1] } elseif ($edits2.Count -eq 1) { $edits2[0] } else { $null }
  if (-not $inputEdit) {
    throw "未找到微信输入编辑框: $ChatName"
  }
  $inputEdit.SetFocus()
  Start-Sleep -Milliseconds 60

  if ($text) {
    [System.Windows.Forms.Clipboard]::SetText($text)
    [System.Windows.Forms.SendKeys]::SendWait('^v{ENTER}')
    Start-Sleep -Milliseconds 80
  }
  if ($images.Count -gt 0) {
    $drop = New-Object System.Collections.Specialized.StringCollection
    foreach ($imgPath in $images) { [void]$drop.Add([System.IO.Path]::GetFullPath($imgPath)) }
    [System.Windows.Forms.Clipboard]::SetFileDropList($drop)
    [System.Windows.Forms.SendKeys]::SendWait('^v')
    Start-Sleep -Milliseconds 250
    [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  }

  Write-Output (@{ ok = $true; channel = 'uia' } | ConvertTo-Json -Compress)
  exit 0
}
