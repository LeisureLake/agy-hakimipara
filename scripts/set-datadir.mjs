#!/usr/bin/env node
/**
 * 一键迁移并切换 QQ 猫猫运行数据与工作区目录 (scripts/set-datadir.mjs)
 *
 * 用法：
 *   npm run set-datadir -- <新数据目录路径>
 *   npm run set-datadir -- --reset   （取消重定向，切回默认目录）
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureRuntimeInitialized, resolveDataDir } from '../src/runtime-paths.js';
import { copyTreeSafeSync } from '../src/self-updater.js';
import { hardenDir, hardenFile } from '../src/state-acl.mjs';
const rawArg = String(process.argv[2] || '').trim();
if (!rawArg) {
    console.log(`当前生效数据目录: ${resolveDataDir()}`);
    console.log('切换数据目录用法: npm run set-datadir -- <新目录绝对路径>');
    process.exit(0);
}
const pointerFile = path.join(os.homedir(), '.gemini', 'agy-hakimipara-datadir.json');
if (rawArg === '--reset') {
    try {
        fs.unlinkSync(pointerFile);
    }
    catch {
        traceFallback('scripts.set-datadir:cleanup:unlinkSync');
    }
    console.log(`[datadir] 已清除自定义重定向，恢复默认数据目录: ${resolveDataDir()}`);
    process.exit(0);
}
const oldDir = resolveDataDir();
const targetDir = path.resolve(rawArg);
fs.mkdirSync(targetDir, { recursive: true });
if (fs.existsSync(oldDir) && path.resolve(oldDir) !== targetDir) {
    console.log(`[datadir] 正在将现有配置、会话记忆与工作区无损复制到: ${targetDir} ...`);
    copyTreeSafeSync(oldDir, targetDir, {
        filter: (p) => !p.endsWith('bridge.lock') && !p.endsWith('.tmp'),
    });
}
fs.mkdirSync(path.dirname(pointerFile), { recursive: true });
fs.writeFileSync(pointerFile, `${JSON.stringify({ dataDir: targetDir, updatedAt: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
ensureRuntimeInitialized(targetDir);
if (process.platform === 'win32') {
    try {
        hardenDir(path.join(targetDir, 'state'));
        hardenFile(path.join(targetDir, 'config.json'));
    }
    catch {
        traceFallback('scripts.set-datadir:fallback:hardenDir');
    }
}
console.log(`[datadir] ✅ 数据目录已成功切换并初始化至: ${resolveDataDir()}`);
