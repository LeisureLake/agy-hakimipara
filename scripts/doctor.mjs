#!/usr/bin/env node
/**
 * AGY哈基米控制台 一键环境与架构体检 (scripts/doctor.mjs)
 *
 * 用法：npm run doctor
 * 优先探测本机运行中的桥接在线体检接口（/api/doctor），若桥接未启动则自动执行完整 10 项离线深度架构体检。
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from '../src/runtime-paths.js';
import { runSystemDoctor } from '../src/doctor.js';
function readJson(file) {
    try {
        let raw = fs.readFileSync(file, 'utf8');
        if (raw.charCodeAt(0) === 0xfeff)
            raw = raw.slice(1);
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
function readToken(dataDir, cfg) {
    const fromCfg = String(cfg?.consoleToken || '').trim();
    if (fromCfg)
        return fromCfg;
    try {
        return fs.readFileSync(path.join(dataDir, 'state', 'console-token'), 'utf8').trim();
    }
    catch {
        return '';
    }
}
function printReport(report, modeLabel) {
    for (const item of report.checks || []) {
        const icon = item.status === 'ok' ? '✅' : item.status === 'warn' ? '⚠️ ' : '❌';
        const lat = Number.isFinite(item.latencyMs) && (item.latencyMs ?? 0) > 0 ? ` (${item.latencyMs}ms)` : '';
        console.log(`${icon} [${item.title || item.name}] ${item.detail || item.summary}${lat}`);
        if (item.advice)
            console.log(`      → 建议：${item.advice}`);
    }
    const scoreStr = Number.isFinite(report.score) ? `${report.score}/100` : '';
    const durStr = Number.isFinite(report.durationMs) ? ` · ${report.durationMs}ms` : '';
    console.log(`\n${modeLabel}体检结论 (${scoreStr}${durStr})：${report.summary || ''}`);
}
async function main() {
    const dataDir = resolveDataDir();
    const cfg = readJson(path.join(dataDir, 'config.json')) || {};
    const port = Number(cfg.consolePort) || 3120;
    const token = readToken(dataDir, cfg);
    console.log('\n🩺 AGY哈基米控制台 · 10 项环境与架构深度体检');
    console.log(`   Node.js  : ${process.version}`);
    console.log(`   数据目录 : ${dataDir}`);
    console.log(`   桥接端口 : http://127.0.0.1:${port}\n`);
    const headers = token ? { 'x-console-token': token } : {};
    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/doctor`, {
            headers,
            signal: AbortSignal.timeout(4500),
        });
        if (res.ok) {
            const report = await res.json();
            if (Array.isArray(report?.checks)) {
                printReport(report, '在线运行态');
                const fails = report.checks.filter((x) => x.status === 'fail').length;
                process.exit(fails > 0 ? 1 : 0);
            }
        }
    }
    catch {
        // 桥接未启动时无缝落入完整离线深度体检
        traceFallback('scripts.doctor:fallback:main.fetch');
    }
    const offline = await runSystemDoctor({ rootDir: dataDir, cfg });
    printReport(offline, '离线深度');
    process.exit(offline.ok ? 0 : 1);
}
main().catch((err) => {
    console.error('❌ 体检脚本异常:', err?.message ?? err);
    process.exit(1);
});
