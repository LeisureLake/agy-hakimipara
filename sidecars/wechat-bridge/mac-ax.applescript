-- macOS 微信原生辅助功能驱动 (osascript / System Events，免 Python 与外部依赖)
-- 用法：
--   osascript mac-ax.applescript check
--   osascript mac-ax.applescript poll
--   osascript mac-ax.applescript send <chatName> <text>

on run argv
  set actionName to "check"
  if (count of argv) >= 1 then set actionName to item 1 of argv

  if actionName is "check" then
    set isRunning to false
    tell application "System Events"
      set isRunning to exists process "WeChat"
    end tell
    set axOk to true
    try
      tell application "System Events" to get name of first process
    on error
      set axOk to false
    end try
    return "{\"ok\":true,\"platform\":\"darwin\",\"nativeEngine\":\"macos-ax\",\"nativeReady\":" & (axOk as string) & ",\"wechatRunning\":" & (isRunning as string) & ",\"wechatProcess\":\"WeChat.app\"}"
  end if

  if actionName is "poll" then
    tell application "System Events"
      if not (exists process "WeChat") then return "[]"
      try
        tell process "WeChat"
          if (count of windows) is 0 then return "[]"
          set wTitle to name of front window
          set rowTexts to {}
          set sessionNames to {}
          try
            set sessTbl to table 1 of scroll area 1 of front window
            set sessRows to count of rows of sessTbl
            if sessRows > 20 then set sessRows to 20
            repeat with si from 1 to sessRows
              try
                set sName to value of static text 1 of UI element 1 of row si of sessTbl
                if sName is not missing value then set end of sessionNames to (sName as string)
              end try
            end repeat
          end try
          try
            set tbl to table 1 of scroll area 1 of splitter group 1 of front window
            set maxRows to count of rows of tbl
            if maxRows > 15 then set maxRows to 15
            repeat with i from 1 to maxRows
              try
                set cellVal to value of static text 1 of UI element 1 of row i of tbl
                if cellVal is not missing value then set end of rowTexts to (cellVal as string)
              end try
            end repeat
          end try
          return "{\"window\":" & (my jsonQuote(wTitle)) & ",\"sessions\":" & (my jsonArray(sessionNames)) & ",\"items\":" & (my jsonArray(rowTexts)) & "}"
        end tell
      on error
        return "[]"
      end try
    end tell
  end if

  if actionName is "send" then
    if (count of argv) < 3 then error "missing chatName or text"
    set chatName to item 2 of argv
    set msgText to item 3 of argv
    tell application "WeChat" to activate
    delay 0.15
    set the clipboard to chatName
    tell application "System Events"
      keystroke "f" using command down
      delay 0.12
      keystroke "v" using command down
      delay 0.3
      key code 36
      delay 0.2
      set the clipboard to msgText
      keystroke "v" using command down
      delay 0.1
      key code 36
    end tell
    return "{\"ok\":true,\"channel\":\"macos-ax\"}"
  end if

  error "unknown action: " & actionName
end run

on jsonQuote(s)
  set t to s as string
  set t to my replaceText(t, "\\", "\\\\")
  set t to my replaceText(t, "\"", "\\\"")
  set t to my replaceText(t, return, "\\n")
  set t to my replaceText(t, linefeed, "\\n")
  return "\"" & t & "\""
end jsonQuote

on jsonArray(lst)
  set parts to {}
  repeat with x in lst
    set end of parts to my jsonQuote(x as string)
  end repeat
  set AppleScript's text item delimiters to ","
  set joined to parts as string
  set AppleScript's text item delimiters to ""
  return "[" & joined & "]"
end jsonArray

on replaceText(str, findStr, repStr)
  set AppleScript's text item delimiters to findStr
  set itemsList to text items of str
  set AppleScript's text item delimiters to repStr
  set outStr to itemsList as string
  set AppleScript's text item delimiters to ""
  return outStr
end replaceText
