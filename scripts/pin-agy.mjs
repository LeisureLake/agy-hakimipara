#!/usr/bin/env node
/**
 * agy CLI 独立锁版与状态管理脚本 (scripts/pin-agy.mjs)
 *
 * 用法：
 *   node scripts/pin-agy.mjs           # 复制当前系统的 agy 二进制至数据目录 pinned-agy/ 并写入 SHA-256 锁版清单
 *   node scripts/pin-agy.mjs --status  # 检查当前锁版状态与完整性校验
 *   node scripts/pin-agy.mjs --unpin   # 移除锁版清单与副本，恢复跟随系统 PATH
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveDataDir } from '../src/runtime-paths.js';
import { resolveAgyBinary, resolvePinnedAgyBinary } from '../src/agy-client.js';
const args = process.argv.slice(2);
const dataDir = resolveDataDir();
const stateDir = path.join(dataDir, 'state');
const pinnedDir = path.join(dataDir, 'pinned-agy');
const manifestPath = path.join(stateDir, 'pinned-agy.json');
function sha256File(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}
function probeVersion(binPath) {
    try {
        return (execFileSync(binPath, ['--version'], {
            encoding: 'utf8',
            timeout: 5000,
            windowsHide: true,
        })
            .trim()
            .split(/\r?\n/)[0] || '');
    }
    catch {
        return '';
    }
}
if (args.includes('--status')) {
    const pinnedPath = resolvePinnedAgyBinary(dataDir);
    if (!fs.existsSync(manifestPath)) {
        console.log(JSON.stringify({ pinned: false, dataDir, manifestPath, systemBinary: resolveAgyBinary('') }, null, 2));
        process.exit(0);
    }
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    console.log(JSON.stringify({
        pinned: Boolean(pinnedPath),
        intact: Boolean(pinnedPath),
        dataDir,
        ...raw,
    }, null, 2));
    process.exit(pinnedPath ? 0 : 1);
}
if (args.includes('--unpin')) {
    if (fs.existsSync(manifestPath))
        fs.unlinkSync(manifestPath);
    if (fs.existsSync(pinnedDir))
        fs.rmSync(pinnedDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    console.log('[pin-agy] ✅ 已移除 agy CLI 锁版，将恢复自动跟随系统 PATH');
    process.exit(0);
}
// 默认：锁版当前 agy 二进制
const sourceIdx = args.indexOf('--source');
const explicitSource = sourceIdx >= 0 ? String(args[sourceIdx + 1] || '').trim() : '';
const sourceBin = explicitSource || resolveAgyBinary('');
if (!sourceBin || !fs.existsSync(sourceBin) || !fs.statSync(sourceBin).isFile()) {
    console.error(`[pin-agy] ❌ 未找到可用的 agy CLI 可执行文件: ${sourceBin || '(空)'}`);
    console.error('提示：默认免 CLI 引擎 (client-ls) 无需锁版；如确需用 CLI 模式，请先安装 agy 或传 --source <path>');
    process.exit(1);
}
fs.mkdirSync(stateDir, { recursive: true });
fs.mkdirSync(pinnedDir, { recursive: true });
const fileName = path.basename(sourceBin);
const targetBin = path.join(pinnedDir, fileName);
fs.copyFileSync(sourceBin, targetBin);
try {
    fs.chmodSync(targetBin, 0o755);
}
catch {
    traceFallback('scripts.pin-agy:fallback:chmodSync');
}
const hash = sha256File(targetBin);
const version = probeVersion(targetBin);
const manifest = {
    pinnedAt: new Date().toISOString(),
    sourceBinary: sourceBin,
    binaryPath: targetBin,
    sha256: hash,
    version: version || 'unknown',
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
});
console.log(`[pin-agy] ✅ 已锁定 agy CLI 副本至: ${targetBin}`);
console.log(`          版本=${manifest.version} · SHA256=${hash.slice(0, 16)}…`);
