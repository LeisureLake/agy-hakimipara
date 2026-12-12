#!/usr/bin/env node
/**
 * 一键弹出本地 GEMINI 桌宠独立无边框应用小窗 (scripts/open-pet.mjs)
 *
 * 自动确保后台桥接服务已运行，严格对齐 resolveDataDir()（兼容 QQ_CAT_DATA_DIR / .datadir 迁盘）
 * 与 state/console-token 实时令牌，优先委托桥接 /api/pet/open 以内存权威令牌唤起独立应用小窗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { ensureRuntimeInitialized, resolveDataDir } from '../src/runtime-paths.js';
import { ensureBridgeRunning } from '../src/mcp-console-app.js';
import { launchDesktopPetPopupWindow } from '../src/routes/desktop-pet.js';

const printOnly = process.argv.includes('--print-url');
const dataDir = resolveDataDir();
try {
  ensureRuntimeInitialized(dataDir);
} catch {}

const port = await ensureBridgeRunning();
let token = '';

try {
  const cfg = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''));
  const explicit = String(cfg?.consoleToken || '').trim();
  if (/^[A-Za-z0-9_-]{16,128}$/.test(explicit)) {
    token = explicit;
  }
} catch {}

if (!token) {
  try {
    token = fs.readFileSync(path.join(dataDir, 'state', 'console-token'), 'utf8').trim();
  } catch {}
}

const petUrlObj = new URL(`http://127.0.0.1:${port}/pet`);
if (token) petUrlObj.searchParams.set('token', token);
petUrlObj.searchParams.set('mode', 'popup');
const targetUrl = petUrlObj.toString();

if (printOnly) {
  console.log(targetUrl);
  process.exit(0);
}

// 优先委托运行中桥接的 /api/pet/open，确保与桥接进程内存中的实时令牌 100% 一致
if (token) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/pet/open`, {
      method: 'POST',
      headers: { 'x-console-token': token, 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      console.log(`[pet] 🐾 已弹出 GEMINI 桌宠独立小窗 (端口 ${port})`);
      process.exit(0);
    }
  } catch {}
}

const launched = launchDesktopPetPopupWindow(targetUrl);
console.log(`[pet] 🐾 已通过 ${launched.mode} 打开 GEMINI 桌宠 (端口 ${port})`);
