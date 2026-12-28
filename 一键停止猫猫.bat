@echo off
setlocal
chcp 65001 >nul
set "entry=%~dp0scripts\stop-bridge-instance.mjs"
if not exist "%entry%" (
  echo [错误] 缺少停止脚本 "%entry%"，请检查安装目录。
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22 || a===22 && b>=13 ? 0 : 1)"
if errorlevel 1 (
  echo [错误] 找不到可用的 Node.js，请安装 22.13.0 或更高版本并检查 PATH。
  pause
  exit /b 1
)
node "%entry%"
set "result=%errorlevel%"
if not "%result%"=="0" (
  echo [错误] 停止失败，退出码 %result%。请核对上方错误并在安装目录执行 npm run check:runtime。
  pause
)
exit /b %result%
