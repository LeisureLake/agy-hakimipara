# Windows PowerShell 一键启动 hakimi-singer 本地兼容服务端
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $env:HAKIMI_SINGER_PORT) { $env:HAKIMI_SINGER_PORT = '3199' }
Write-Host "[hakimi-singer] 启动本地服务 http://127.0.0.1:$($env:HAKIMI_SINGER_PORT)/healthz ..."
python (Join-Path $scriptDir 'hakimi_singer.py')
