$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitOperatingSystem -or $env:OS -ne 'Windows_NT') { throw 'Windows x64 is required.' }
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\extension.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($manifest.id -ne 'napcat-assistant' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid plugin manifest.' }
$source = Join-Path $PSScriptRoot 'NapCatPanel.cs'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) { throw 'Install the .NET Framework 4.x C# compiler.' }
$root = Join-Path $env:LOCALAPPDATA 'HakimiNapCat'
if ($env:LOCALAPPDATA -ne (Join-Path $env:USERPROFILE 'AppData\Local')) { throw 'Only the default local user profile layout is supported.' }
foreach ($name in 'node.exe','index.js') {
    if (-not (Test-Path -LiteralPath (Join-Path $root "v4.18.42\$name") -PathType Leaf)) { throw 'Install the NapCat v4.18.42 Node runtime first.' }
}
$folder = Join-Path $root 'capsule'
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid runtime directory.' }
[void][IO.Directory]::CreateDirectory($folder)
if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Invalid component directory.' }
$encoding = [Text.UTF8Encoding]::new($false)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $bytes = $encoding.GetBytes([IO.File]::ReadAllText($source).Replace([Environment]::NewLine,[string][char]10))
    $sourceHash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
} finally { $sha.Dispose() }
# Match index.mjs. Editing the store version does not change the native build.
$target = Join-Path $folder ("NapCatPanel-" + $sourceHash.Substring(0,16) + ".exe")
if (Test-Path -LiteralPath $target) {
    $build = Get-Content -Raw -LiteralPath "$target.build.json" | ConvertFrom-Json
    if ($build.binary -ne (Get-FileHash -LiteralPath $target).Hash -or $build.source -ne $sourceHash) {
        throw 'The existing component does not match its build receipt. Check the capsule directory.'
    }
    Write-Output 'Component verified.'
    return
}
if (Test-Path -LiteralPath "$target.build.json") { throw 'An orphaned build receipt exists. Check the capsule directory.' }
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll "/out:$target" $source
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed.' }
$record = [ordered]@{source=$sourceHash; binary=(Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant()}
[IO.File]::WriteAllText("$target.build.json", ($record | ConvertTo-Json -Compress), $encoding)
Write-Output 'Component installed. No account was opened.'
