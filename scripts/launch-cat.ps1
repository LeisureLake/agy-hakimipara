param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$entry = Join-Path $PSScriptRoot 'open-console.mjs'
if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) {
    [Console]::Error.WriteLine("缺少启动脚本 $entry，请检查安装目录。")
    exit 1
}
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($node) {
    & $node.Source -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22 || a===22 && b>=13 ? 0 : 1)"
}
if (-not $node -or $LASTEXITCODE -ne 0) {
    [Console]::Error.WriteLine('请安装 Node.js 22.13.0 或更高版本，并检查 PATH。')
    exit 1
}
$nodeArgs = @($entry)
if ($NoBrowser) { $nodeArgs += '--no-browser' }
& $node.Source @nodeArgs
$result = $LASTEXITCODE
if ($result -ne 0) {
    [Console]::Error.WriteLine("启动失败，退出码 $result。请核对上方错误并在安装目录执行 npm run check:runtime。")
}
exit $result
