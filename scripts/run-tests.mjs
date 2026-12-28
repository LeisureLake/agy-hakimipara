#!/usr/bin/env node
/**
 * 多核并发测试池调度器 (scripts/run-tests.mjs)
 * - 支持 CLI 显式传入测试文件列表（`node scripts/run-tests.mjs a.mjs b.mjs ...`）或自动解析 `package.json` `scripts.test`
 * - 采用 LPT（按脚本字节体积降序优先派发）调度策略，让万行巨型套件（如 test-second-batch.mjs）在 t=0 立即上核，消除长尾等待
 * - 任一子进程退出码非 0 时原样输出其完整 stdout/stderr 并以非 0 状态码退出，兼容 Linux/macOS/Windows CI
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');
export function resolveDefaultTestConcurrency(cpuCount = os.cpus()?.length || 4) {
    const envVal = Number(process.env.HAKIMI_TEST_CONCURRENCY || 0);
    if (Number.isInteger(envVal) && envVal >= 1)
        return Math.min(16, envVal);
    return Math.min(6, Math.max(2, cpuCount - 1));
}
export function parseTestSuiteList(rawInput) {
    const out = [];
    const seen = new Set();
    const pushFile = (tok) => {
        const clean = String(tok || '')
            .trim()
            .replace(/^['"]|['"]$/g, '');
        if (!clean || clean === 'node' || clean.startsWith('-'))
            return;
        if (!clean.endsWith('.mjs') && !clean.endsWith('.js'))
            return;
        if (clean === 'scripts/run-tests.mjs' || clean.endsWith('/run-tests.mjs'))
            return;
        if (!seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    };
    if (Array.isArray(rawInput)) {
        for (const item of rawInput)
            pushFile(item);
        return out;
    }
    const str = String(rawInput || '').trim();
    if (!str)
        return out;
    for (const segment of str.split('&&')) {
        for (const part of segment.trim().split(/\s+/)) {
            pushFile(part);
        }
    }
    return out;
}
export function orderSuitesLongestFirst(files, rootDir = DEFAULT_ROOT) {
    return [...files]
        .map((rel, idx) => {
        let size = 0;
        try {
            size = fs.statSync(path.join(rootDir, rel)).size;
        }
        catch {
            traceFallback('scripts.run-tests:lookup:orderSuitesLongestFirst.statSync');
        }
        return { rel, idx, size };
    })
        .sort((a, b) => b.size - a.size || a.idx - b.idx)
        .map((x) => x.rel);
}
function executeSuite(file, rootDir, serial, timeoutMs, allowSkip = false, env) {
    const started = performance.now();
    return new Promise((resolve) => {
        const output = [];
        const child = spawn(process.execPath, [file], {
            cwd: rootDir,
            env: env ?? process.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        let timedOut = false;
        const timer = timeoutMs > 0
            ? setTimeout(() => {
                timedOut = true;
                child.kill();
            }, timeoutMs)
            : undefined;
        const collect = (chunk) => {
            output.push(chunk);
            if (serial)
                process.stdout.write(chunk);
        };
        child.stdout?.on('data', collect);
        child.stderr?.on('data', collect);
        child.once('error', (error) => collect(Buffer.from(error.message + '\n')));
        child.once('close', (status, signal) => {
            clearTimeout(timer);
            const report = Buffer.concat(output);
            const pattern = allowSkip
                ? /^(?:ℹ|#)\s+(?:fail|cancelled|todo)\s+[1-9]\d*\s*$/m
                : /^(?:ℹ|#)\s+(?:fail|cancelled|skipped|todo)\s+[1-9]\d*\s*$/m;
            const incomplete = pattern.test(report.toString().replace(/\x1b\[[0-9;]*m/g, ''));
            const code = timedOut ? 124 : (status ?? 1) || (incomplete ? 1 : 0);
            if (incomplete) {
                console.error((allowSkip ? '[run-tests] 存在失败、取消或待办：' : '[run-tests] 存在失败、取消、跳过或待办：') + file);
            }
            if (code !== 0 && !serial)
                process.stderr.write(report);
            resolve({
                file,
                code,
                signal,
                timedOut,
                durationMs: Math.round(performance.now() - started),
            });
        });
    });
}
export async function runTestSuitePool(files, options = {}) {
    const { rootDir = DEFAULT_ROOT, logPrefix = '[run-tests]', timeoutMs = 0, allowSkip = false } = options;
    const limit = options.concurrency ?? resolveDefaultTestConcurrency();
    if (!Number.isSafeInteger(limit) || limit < 1)
        throw new RangeError('Invalid test concurrency');
    const serial = options.serial === true || limit === 1;
    const inputs = parseTestSuiteList(files);
    if (!inputs.length)
        throw Error('[run-tests] 未选中任何测试，不能报告通过');
    const missing = inputs.filter(file => !fs.statSync(path.resolve(rootDir, file), { throwIfNoEntry: false })?.isFile());
    if (missing.length) {
        throw Error('[run-tests] 缺少 ' + missing.length + ' 份测试（首项 ' + missing[0] + '），未执行。' +
            '独立包请用 npm run check:runtime 自检。开发回归请设置 HAKIMI_TEST_GIT_REPO 指向包含 v4.9.10 标签的本地 Git 仓库。');
    }
    const queue = serial ? inputs : orderSuitesLongestFirst(inputs, rootDir);
    const started = performance.now();
    const results = [];
    let cursor = 0;
    async function worker() {
        while (cursor < queue.length) {
            const file = queue[cursor++];
            const result = await executeSuite(file, rootDir, serial, timeoutMs, allowSkip, options.env);
            results.push(result);
            const label = result.timedOut ? '⏱ 测试超时' : result.code ? '❌ 测试失败' : '✔';
            console.log(logPrefix +
                ' ' +
                label +
                ' [' +
                results.length +
                '/' +
                queue.length +
                '] ' +
                file +
                ' (' +
                result.durationMs +
                'ms)');
            if (serial && result.code)
                break;
        }
    }
    await Promise.all(Array.from({ length: Math.min(serial ? 1 : limit, queue.length) }, worker));
    const failedFiles = results.filter((r) => r.code !== 0).map((r) => r.file);
    return {
        ok: failedFiles.length === 0,
        total: queue.length,
        elapsedMs: Math.round(performance.now() - started),
        failedFiles,
        results,
    };
}
const originalCommit = '8b8878eab1ced5b8e4d557e9f41afa59c7604b84';
const registryCommit = '0169d308a15d46ef653d45cd5d1766f4657e8663';
function readTaggedTests(repo, files) {
    const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], {
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
    if (String(git('rev-parse', 'v4.9.10^{commit}')).trim() !== originalCommit)
        throw Error('本地 Git 标签 v4.9.10 与正式提交不符');
    const pkg = JSON.parse(String(git('show', originalCommit + ':package.json')));
    const suites = parseTestSuiteList(pkg.scripts.test);
    if (suites.length !== 196 || files.some(file => !suites.includes(file)))
        throw Error('仅可载入 v4.9.10 package.json 列出的 196 组原测');
    const refs = [
        ...suites,
        'scripts/fixtures/demo-greet-plugin.mjs',
        'scripts/fixtures/probe-sandbox-ext.mjs',
        'scripts/helpers/console-view-vm.mjs',
        'scripts/helpers/read-bridge-source.mjs',
    ].map(file => [file, originalCommit + ':' + file]);
    if (files.includes('scripts/test-v462-phase2-issue254-and-speedups.mjs')) {
        for (const file of ['extensions/sing-cover/index.mjs', 'extensions/sing-cover/server/hakimi_singer.py'])
            refs.push(['../mods-registry-wt/' + file, registryCommit + ':' + file]);
    }
    const data = execFileSync('git', ['--no-replace-objects', '-C', repo, 'cat-file', '--batch'], {
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        windowsHide: true,
        input: refs.map(([, ref]) => ref + '\n').join(''),
        maxBuffer: 64 * 1024 * 1024,
    });
    let offset = 0;
    return refs.map(([file, ref]) => {
        const end = data.indexOf(10, offset);
        const match = /^\w+ blob (\d+)$/.exec(data.toString('ascii', offset, end));
        if (!match)
            throw Error('本地 Git 缺少测试或扩展文件 ' + ref);
        const start = end + 1;
        offset = start + Number(match[1]);
        if (data[offset++] !== 10)
            throw Error('Git 数据不完整 ' + ref);
        return { file, bytes: data.subarray(start, offset - 1) };
    });
}
function isolatedEnvironment(scratch) {
    const env = { ...process.env, QQ_CAT_SIDECAR_MODE: '0' };
    for (const key of Object.keys(env)) {
        if (/^(HAKIMI_|AGY_|BOT_AGY_|ANTIGRAVITY_|NODE_OPTIONS|NODE_TEST_CONTEXT)|_(API_KEY|TOKEN)$/i.test(key))
            delete env[key];
    }
    for (const key of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'QQ_CAT_DATA_DIR']) {
        const dir = path.join(scratch, key === 'USERPROFILE' ? 'HOME' : key);
        fs.mkdirSync(dir, { recursive: true });
        env[key] = dir;
    }
    return env;
}
async function runTaggedTests(repo, files, options) {
    const blobs = readTaggedTests(path.resolve(repo), files);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-tests-'));
    const app = path.join(scratch, 'app');
    try {
        fs.mkdirSync(app);
        // Copy code and static assets only. Never install tests in the active runtime.
        const roots = [
            'assets', 'cat-workspace', 'desktop', 'docs', 'hooks', 'market-catalog', 'mods',
            'public', 'roles', 'scripts', 'sidecars', 'skills', 'src', '.github', 'node_modules',
            'package.json', 'package-lock.json', 'config.example.json', 'hooks.json', 'mcp_config.json',
            'plugin.json', 'README.md', 'CHANGELOG.md', 'SECURITY.md', 'RULES.md', 'LICENSE', 'NOTICE.md',
            '.gitattributes', '.gitignore', '.npmrc', '.coderabbit.yaml',
            '一键启动猫猫.bat', '一键停止猫猫.bat', '打开猫猫控制台.bat',
        ];
        for (const entry of roots) {
            const src = path.join(DEFAULT_ROOT, entry);
            if (fs.existsSync(src))
                fs.cpSync(src, path.join(app, entry), { recursive: true });
        }
        for (const { file, bytes } of blobs) {
            const dest = path.join(app, file);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, bytes);
        }
        console.log('[run-tests] 已在临时目录载入 Git v4.9.10 原测 ' + originalCommit);
        const outcome = await runTestSuitePool(files, {
            ...options, rootDir: app, env: isolatedEnvironment(scratch),
        });
        for (const { file, bytes } of blobs) {
            if (!fs.readFileSync(path.join(app, file)).equals(bytes))
                throw Error('测试或夹具已变化 ' + file);
        }
        return outcome;
    }
    finally {
        fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    }
}
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
async function main() {
    const argv = process.argv.slice(2);
    let serial = false;
    let allowSkip = process.env.GITHUB_ACTIONS === 'true' &&
        process.env.HAKIMI_STRICT_NO_SKIP !== '1' &&
        !process.env.HAKIMI_TEST_GIT_REPO?.trim();
    let concurrency = resolveDefaultTestConcurrency();
    if (process.env.GITHUB_ACTIONS === 'true' &&
        process.platform === 'win32' &&
        !process.env.HAKIMI_TEST_CONCURRENCY) {
        concurrency = Math.min(concurrency, 2);
    }
    const explicitFiles = [];
    for (const arg of argv) {
        if (arg === '--serial') {
            serial = true;
        }
        else if (arg === '--allow-skip') {
            allowSkip = true;
        }
        else if (arg.startsWith('--concurrency=')) {
            const n = Number(arg.split('=')[1]);
            if (Number.isInteger(n) && n >= 1)
                concurrency = n;
        }
        else {
            explicitFiles.push(arg);
        }
    }
    let targetFiles = parseTestSuiteList(explicitFiles);
    if (targetFiles.length === 0) {
        const pkg = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'package.json'), 'utf8'));
        targetFiles = parseTestSuiteList(pkg?.scripts?.test || '');
    }
    console.log(`[run-tests] 启动测试池（套件数=${targetFiles.length}, 并发=${serial ? 1 : concurrency}）...`);
    const options = { rootDir: DEFAULT_ROOT, concurrency, serial, allowSkip, logPrefix: '[run-tests]' };
    const repo = process.env.HAKIMI_TEST_GIT_REPO?.trim();
    const res = repo ? await runTaggedTests(repo, targetFiles, options)
        : await runTestSuitePool(targetFiles, options);
    if (!res.ok) {
        console.error(`[run-tests] ❌ 共 ${res.failedFiles.length} 组测试失败: ${res.failedFiles.join(', ')}`);
        process.exit(1);
    }
    console.log(`[run-tests] ✅ 全部 ${res.total} 组测试通过（总耗时 ${(res.elapsedMs / 1000).toFixed(1)}s）`);
}
if (isDirectCli)
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
