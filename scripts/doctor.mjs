#!/usr/bin/env node
/**
 * AGY哈基米控制台 一键环境体检 (scripts/doctor.mjs)
 *
 * 用法：npm run doctor
 * 自动探测本机运行中的桥接端口（或离线读取数据目录配置）并输出 6 项核心链路体检结果。
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../src/runtime-paths.js';

function readJson(file) {
  try {
    let raw = fs.readFileSync(file, 'utf8');
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readToken(dataDir, cfg) {
  const fromCfg = String(cfg?.consoleToken || '').trim();
  if (fromCfg) return fromCfg;
  try {
    return fs.readFileSync(path.join(dataDir, 'state', 'console-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

async function main() {
  const dataDir = resolveDataDir();
  const cfg = readJson(path.join(dataDir, 'config.json')) || {};
  const port = Number(cfg.consolePort) || 3120;
  const token = readToken(dataDir, cfg);

  console.log('\n🩺 AGY哈基米控制台 · 一键环境体检');
  console.log(`   Node.js  : ${process.version}`);
  console.log(`   数据目录 : ${dataDir}`);
  console.log(`   桥接端口 : http://127.0.0.1:${port}\n`);

  const headers = token ? { 'x-console-token': token } : {};
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/doctor`, {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const report = await res.json();
      if (report?.ok && Array.isArray(report.checks)) {
        let fails = 0;
        let warns = 0;
        for (const item of report.checks) {
          const icon = item.status === 'ok' ? '✅' : item.status === 'warn' ? '⚠️ ' : '❌';
          if (item.status === 'fail') fails += 1;
          else if (item.status === 'warn') warns += 1;
          console.log(`${icon} [${item.name}] ${item.summary}`);
          if (item.advice) console.log(`      → 建议：${item.advice}`);
        }
        console.log(`\n体检完成：${report.checks.length - fails - warns} 项正常，${warns} 项警告，${fails} 项异常。`);
        process.exit(fails > 0 ? 1 : 0);
      }
    }
    console.log(`⚠️  在线体检接口返回 HTTP ${res.status}，切换离线基础检查…`);
  } catch (err) {
    console.log(`⚠️  未检测到运行中的桥接进程（${err?.message ?? err}），执行离线基础检查…`);
  }

  // 离线兜底检查
  const hasCfg = fs.existsSync(path.join(dataDir, 'config.json'));
  const groups = cfg.allow?.groups || [];
  const privs = cfg.allow?.private || [];
  console.log(`${hasCfg ? '✅' : '❌'} [配置文件] ${hasCfg ? 'config.json 存在且可读' : '缺失 config.json，请先启动一次控制台'}`);
  console.log(`${(groups.length || privs.length || cfg.ownerQQ) ? '✅' : '⚠️ '} [白名单] 管理员=${cfg.ownerQQ || '未设'}，白名单群 ${groups.length} 个，好友 ${privs.length} 位`);
  console.log(`ℹ️  [引擎模式] backendMode=${cfg.agy?.backendMode || 'auto'}，模型=${cfg.agy?.model || 'default'}`);
}

main().catch((err) => {
  console.error('❌ 体检脚本异常:', err?.message ?? err);
  process.exit(1);
});
