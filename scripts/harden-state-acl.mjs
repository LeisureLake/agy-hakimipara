// state/ 目录与 config.json 权限收紧的「可提权」入口。
// 用法：node scripts/harden-state-acl.mjs [--quiet]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hardenDir, hardenFile, isHardened, manualDirCommand } from '../src/state-acl.mjs';
import { resolveDataDir } from '../src/runtime-paths.js';
const DATA_DIR = resolveDataDir();
const STATE_DIR = path.join(DATA_DIR, 'state');
const quiet = process.argv.includes('--quiet');
const isElevatedRun = process.argv.includes('--elevated');
function say(msg) {
    if (!quiet)
        console.log(msg);
}
function sayAlways(msg) {
    console.log(msg);
}
// state/ 之外的凭据文件：config.json 含有 OneBot accessToken 与控制台令牌，一并收紧。
const SECRET_FILES = ['config.json']
    .map((name) => path.join(DATA_DIR, name))
    .filter((file) => fs.existsSync(file));
function elevateAndRetry() {
    if (process.platform !== 'win32')
        return { ok: false, detail: '非 Windows 平台不需要提权' };
    const script = fileURLToPath(import.meta.url);
    const ps = [
        '$ErrorActionPreference = "Stop";',
        'try {',
        '  Start-Process -FilePath $env:CAT_HARDEN_NODE -ArgumentList @($env:CAT_HARDEN_SCRIPT,"--elevated","--quiet") -Verb RunAs -Wait -WindowStyle Hidden;',
        '  exit 0',
        '} catch { exit 2 }',
    ].join(' ');
    const res = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        timeout: 120000,
        windowsHide: true,
        env: {
            ...process.env,
            QQ_CAT_DATA_DIR: DATA_DIR,
            CAT_HARDEN_NODE: process.execPath,
            CAT_HARDEN_SCRIPT: script,
        },
    });
    if (res.error)
        return { ok: false, detail: `无法启动提权进程：${res.error.message}` };
    if (res.status === 2)
        return { ok: false, detail: '用户取消了 UAC 提权' };
    if (isHardened(STATE_DIR))
        return { ok: true, detail: '提权后已收紧' };
    return {
        ok: false,
        detail: res.status === 0 ? '提权进程结束但权限仍未收紧' : `提权进程退出码 ${res.status}`,
    };
}
function hardenSecretFiles() {
    let stillOpen = 0;
    for (const file of SECRET_FILES) {
        const label = path.relative(DATA_DIR, file);
        if (isHardened(file)) {
            say(`[harden-acl] ${label} 权限已收紧，无需处理`);
            continue;
        }
        const result = hardenFile(file);
        if (result.ok)
            sayAlways(`[harden-acl] ✅ 已收紧 ${label} 权限（只保留当前用户 / SYSTEM / Administrators）。`);
        else {
            stillOpen += 1;
            sayAlways(`[harden-acl] ⚠️ 未能收紧 ${label}（${result.detail}）。`);
        }
    }
    return stillOpen;
}
hardenSecretFiles();
if (!fs.existsSync(STATE_DIR)) {
    say(`[harden-acl] state/ 还不存在（首次启动时桥接会创建并自行收紧）：${STATE_DIR}`);
    process.exit(0);
}
if (isHardened(STATE_DIR)) {
    say(`[harden-acl] state/ 权限已收紧，无需处理：${STATE_DIR}`);
    process.exit(0);
}
sayAlways('[harden-acl] state/ 权限未收紧：其中的控制台令牌、OneBot 令牌、各会话令牌与 QQ 聊天记录，本机任何已登录用户都可能读到。');
sayAlways(`[harden-acl] 正在尝试收紧：${STATE_DIR}`);
let result = hardenDir(STATE_DIR);
if (!result.ok && !isElevatedRun) {
    sayAlways(`[harden-acl] 直接收紧失败（${result.detail}），改用管理员权限重试（会弹出 UAC 确认框）…`);
    result = elevateAndRetry();
}
if (result.ok) {
    sayAlways('[harden-acl] ✅ 已收紧 state/ 权限（只保留当前用户 / SYSTEM / Administrators）。');
    process.exit(0);
}
sayAlways(`[harden-acl] ⚠️ 未能收紧（${result.detail}）。桥接仍会正常启动，但这台机器上的其他登录用户可能读到 state/ 里的令牌与聊天记录。`);
sayAlways('[harden-acl] 你可以手动执行下面这几条命令（管理员终端，一次即可）：');
sayAlways(`             ${manualDirCommand(STATE_DIR)}`);
