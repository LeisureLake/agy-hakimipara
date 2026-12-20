param(
  [string]$NodeExe,
  [string]$EntryScript,
  [string]$WorkDir
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$cacheDir = Join-Path $PSScriptRoot ".cache"
$dllPath = Join-Path $cacheDir "SilentSpawnWin32_v1.dll"

$code = @"
using System;
using System.Runtime.InteropServices;

public class SilentSpawnWin32 {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CreateProcess(
        string lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    public const uint CREATE_NO_WINDOW = 0x08000000;
    public const uint CREATE_NEW_PROCESS_GROUP = 0x00000200;
    public const int STARTF_USESHOWWINDOW = 0x00000001;

    public static int StartHiddenDetached(string exePath, string args, string workDir) {
        var si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = STARTF_USESHOWWINDOW;
        si.wShowWindow = 0; // SW_HIDE

        PROCESS_INFORMATION pi;
        string cmdLine = "\"" + exePath + "\" " + args;
        bool ok = CreateProcess(
            null,
            cmdLine,
            IntPtr.Zero,
            IntPtr.Zero,
            false, // bInheritHandles = FALSE (NEVER inherits stdout/stderr pipes!)
            CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
            IntPtr.Zero,
            workDir,
            ref si,
            out pi
        );
        if (!ok) {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        int pid = pi.dwProcessId;
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return pid;
    }
}
"@

if (-not (Test-Path -LiteralPath $dllPath)) {
  if (-not (Test-Path -LiteralPath $cacheDir)) { New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null }
  Add-Type -TypeDefinition $code -OutputAssembly $dllPath -OutputType Library
}

try {
  [void][System.Reflection.Assembly]::Load([System.IO.File]::ReadAllBytes($dllPath))
} catch {
  Remove-Item -LiteralPath $dllPath -Force -ErrorAction SilentlyContinue
}
if (-not ("SilentSpawnWin32" -as [type])) {
  Add-Type -TypeDefinition $code
}

$pidOut = [SilentSpawnWin32]::StartHiddenDetached($NodeExe, "`"$EntryScript`"", $WorkDir)
@{
  ok = $true
  pid = $pidOut
} | ConvertTo-Json -Compress
