#!/usr/bin/env node
/**
 * 多核并发测试池调度器 (scripts/run-tests.mjs)
 * - 支持 CLI 显式传入测试文件列表（`node scripts/run-tests.mjs a.mjs b.mjs ...`）或自动解析 `package.json` `scripts.test`
 * - 采用 LPT（按脚本字节体积降序优先派发）调度策略，让万行巨型套件（如 test-second-batch.mjs）在 t=0 立即上核，消除长尾等待
 * - 任一子进程退出码非 0 时原样输出其完整 stdout/stderr 并以非 0 状态码退出，兼容 Linux/macOS/Windows CI
 */
import { debuglog, promisify } from 'node:util';
const traceFallback = debuglog('hakimi');
import { createHash } from 'node:crypto';
import { spawn, execFileSync, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
const command = promisify(execFile);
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
function reportCounters(report) {
    const clean = report.toString().replace(/\x1b\[[0-9;]*m/g, '');
    const counts = {};
    for (const part of clean.matchAll(/^(?:ℹ|#)\s+(tests|pass|fail|cancelled|skipped|todo)\s+(\d+)\s*$/gm)) {
        const name = part[1];
        counts[name] = (counts[name] ?? 0) + Number(part[2]);
    }
    return counts;
}
function badCounts(counts, allowSkip = false) {
    if (counts.fail || counts.cancelled || counts.todo || (!allowSkip && counts.skipped))
        return true;
    return counts.tests !== undefined && counts.tests !== (counts.pass ?? 0) + (counts.skipped ?? 0);
}
function exactNames(expected, actual) {
    const wanted = new Set(expected);
    if (wanted.size !== 196 || expected.length !== 196 || actual.length !== 196 ||
        new Set(actual).size !== actual.length || actual.some(name => !wanted.has(name))) {
        throw Error('测试清单与固定版本的 196 个唯一入口不符');
    }
}
export function verifyFullReport(expected, files, results) {
    exactNames(expected, files);
    exactNames(expected, results.map(row => row.file));
    for (const row of results) {
        if (row.code !== 0 || row.timedOut !== false || row.signal !== null || badCounts(row.counts)) {
            throw Error('测试结果不完整 ' + row.file);
        }
    }
}
function executeSuite(file, rootDir, serial, timeoutMs, allowSkip = false, env, importArgs = []) {
    const started = performance.now();
    return new Promise((resolve) => {
        const output = [];
        const child = spawn(process.execPath, [...importArgs, file], {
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
            const counts = reportCounters(report);
            const incomplete = badCounts(counts, allowSkip);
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
                counts,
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
            const result = await executeSuite(file, rootDir, serial, timeoutMs, allowSkip, file === singerSuite ? options.singerEnv ?? options.env : options.env, options.importArgs);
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
function readTaggedTests(repo, files, full) {
    const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], {
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
    });
    if (String(git('rev-parse', 'v4.9.10^{commit}')).trim() !== originalCommit)
        throw Error('本地 Git 标签 v4.9.10 与正式提交不符');
    const pkg = JSON.parse(String(git('show', originalCommit + ':package.json')));
    const suites = pkg.scripts.test.trim().split(/\s+/).slice(2);
    if (full)
        exactNames(suites, files);
    if (suites.length !== 196 || files.some(file => !suites.includes(file)))
        throw Error('仅可载入 v4.9.10 package.json 列出的 196 组原测');
    const fixtures = String(git('ls-tree', '-r', '--name-only', originalCommit, '--', 'scripts/helpers', 'scripts/fixtures')).trim().split(/\r?\n/);
    if (fixtures.length !== 8)
        throw Error('缺少原版夹具');
    const blobs = readBlobs(repo, originalCommit, [...suites, ...fixtures]);
    if (files.includes(singerSuite)) {
        const registry = process.env.HAKIMI_SINGER_REPO || repo;
        const singer = readBlobs(registry, registryCommit, ['extensions/sing-cover/index.mjs', 'extensions/sing-cover/server/hakimi_singer.py']);
        for (const { file, bytes } of singer)
            blobs.push({ file: '../mods-registry-wt/' + file, bytes });
    }
    return { blobs, suites, fixtures };
}
const singerSuite = 'scripts/test-v462-phase2-issue254-and-speedups.mjs';
function readBlobs(repo, commit, files) {
    const refs = files.map(file => [file, commit + ':' + file]);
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
// MSYS maps absolute Windows drive names in the disposable test directory only.
const probe = `
import os, sys, tempfile, importlib.util
from pathlib import Path
# MSYS2 mounts drives as /c, while the extracted interpreter uses /cygdrive/c.
# Resolve the actual drive root and verify identity before installing the local alias.
if sys.argv[1][1:2] == ':':
    drive = sys.argv[1][0].lower()
    candidates = [Path('/' + drive), Path('/cygdrive') / drive]
    mount = next((p for p in candidates if p.is_dir() and os.path.samefile(p, drive + ':/')), None)
    if mount is None:
        raise RuntimeError('Missing MSYS drive mount for ' + drive)
    os.symlink(mount, Path.cwd() / (drive.upper() + ':'))
spec = importlib.util.spec_from_file_location('singer', sys.argv[1])
assert spec.loader.get_data(spec.origin) == Path(sys.argv[1]).read_bytes()
with tempfile.TemporaryDirectory() as tmp:
    target, link = Path(tmp) / 'target', Path(tmp) / 'link'
    target.write_text('before')
    link.symlink_to(target)
    assert link.is_symlink() and link.samefile(target)
    target.write_text('after')
    assert link.read_text() == 'after'
    target.unlink()
    assert link.is_symlink() and not link.exists()
`;
async function testHost(app, scratch, singer) {
    const env = isolatedEnvironment(scratch);
    const bin = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH';
    const singerEnv = { ...env, NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1' };
    const importArgs = [];
    if (process.platform === 'win32') {
        const native = path.join(scratch, 'venv');
        await command('python', ['-m', 'venv', '--without-pip', native], { windowsHide: true });
        const scripts = path.join(native, 'Scripts');
        await fs.promises.copyFile(path.join(scripts, 'python.exe'), path.join(scripts, 'python3.exe'));
        env[bin] = scripts + path.delimiter + env[bin];
        env.PYTHONUTF8 = '1';
        const loader = path.join(scratch, 'absolute-paths.mjs');
        await fs.promises.writeFile(loader, `import { registerHooks } from 'node:module';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
registerHooks({resolve(name, ctx, next) { return next(isAbsolute(name) ? pathToFileURL(name).href : name, ctx); }});`);
        importArgs.push('--import', pathToFileURL(loader).href);
        const posix = process.env.HAKIMI_POSIX_BIN;
        if (singer && !posix)
            throw Error('Windows sing-cover 需要 HAKIMI_POSIX_BIN');
        Object.assign(singerEnv, {
            [bin]: posix + path.delimiter + singerEnv[bin], MSYS: 'winsymlinks:sys', PYTHONUTF8: '1',
            TMP: scratch, TEMP: scratch,
        });
    }
    if (singer) {
        const file = path.join(scratch, 'mods-registry-wt/extensions/sing-cover/server/hakimi_singer.py');
        await command('python3', ['-c', probe, file], { cwd: app, env: singerEnv, windowsHide: true });
        console.log('[run-tests] sing-cover 文件与软链创建、更新、悬空行为已验证');
    }
    return { env, singerEnv, importArgs };
}
async function runTaggedTests(repo, files, options) {
    const full = process.env.HAKIMI_REQUIRE_FULL === '1';
    const { blobs, suites, fixtures } = readTaggedTests(path.resolve(repo), files, full);
    // MSYS parses a quoted Python snippet in the immutable singer fixture. A
    // Windows profile path can introduce a Python Unicode escape before import.
    const temp = process.platform === 'win32' && files.includes(singerSuite)
        ? path.join(process.env.SystemRoot || 'C:/Windows', 'Temp') : os.tmpdir();
    const scratch = await fs.promises.mkdtemp(path.join(temp, 'QA-Hakimi-'));
    const app = path.join(scratch, 'app');
    let artifacts;
    try {
        await fs.promises.mkdir(app);
        // Copy code and static assets only. Never install tests in the active runtime.
        const roots = [
            'assets', 'cat-workspace', 'desktop', 'docs', 'extensions', 'hooks', 'market-catalog', 'mods',
            'public', 'roles', 'scripts', 'sidecars', 'skills', 'src', '.github', 'node_modules',
            'package.json', 'package-lock.json', 'config.example.json', 'hooks.json', 'mcp_config.json',
            'plugin.json', 'README.md', 'CHANGELOG.md', 'SECURITY.md', 'RULES.md', 'LICENSE', 'NOTICE.md',
            '.gitattributes', '.gitignore', '.npmrc', '.coderabbit.yaml',
            '一键启动猫猫.bat', '一键停止猫猫.bat', '打开猫猫控制台.bat',
        ];
        for (const entry of roots) {
            const src = path.join(DEFAULT_ROOT, entry);
            if (await fs.promises.stat(src).catch(() => null))
                await fs.promises.cp(src, path.join(app, entry), { recursive: true });
        }
        for (const { file, bytes } of blobs) {
            if (process.env.HAKIMI_VERIFY_TRACKED === '1' && !file.startsWith('../')) {
                const actual = await fs.promises.readFile(path.join(DEFAULT_ROOT, file));
                // Main carries the reviewed #374 clock fix. Still run the immutable tag bytes below.
                const fixed = file === 'scripts/test-second-batch.mjs' &&
                    createHash('sha256').update(actual).digest('hex') === 'f770db3acf6309a62ca4493a23bb1a66c5694778e7c6e732e4c9db484f163402';
                if (!fixed && !actual.equals(bytes))
                    throw Error('成品测试或夹具与固定标签不符 ' + file);
            }
            const dest = path.join(app, file);
            await fs.promises.mkdir(path.dirname(dest), { recursive: true });
            await fs.promises.writeFile(dest, bytes);
        }
        console.log('[run-tests] 已在临时目录载入 Git v4.9.10 原测 ' + originalCommit);
        const host = await testHost(app, scratch, files.includes(singerSuite));
        // Singer needs the MSYS-safe path above. Media fixtures need a canonical
        // non-system path because wallpaper correctly rejects Windows directories.
        const base = await fs.promises.realpath(process.env.RUNNER_TEMP || os.tmpdir());
        artifacts = await fs.promises.mkdtemp(path.join(base, 'QA-Media-'));
        host.env.TMP = host.env.TEMP = artifacts;
        const outcome = await runTestSuitePool(files, { ...options, rootDir: app, ...host });
        for (const { file, bytes } of blobs) {
            if (!(await fs.promises.readFile(path.join(app, file))).equals(bytes))
                throw Error('测试或夹具已变化 ' + file);
        }
        if (full && process.env.HAKIMI_TEST_REPORT) {
            const hashes = Object.fromEntries(blobs.map(({ file, bytes }) => [file, createHash('sha256').update(bytes).digest('hex')]));
            const fixtureHashes = Object.fromEntries(fixtures.map(file => [file, hashes[file]]));
            const data = { commit: originalCommit, registry: registryCommit, fixtureHashes, hashes, ...outcome };
            await fs.promises.writeFile(process.env.HAKIMI_TEST_REPORT, JSON.stringify(data), { flag: 'wx' });
        }
        if (full)
            verifyFullReport(suites, files, outcome.results);
        return outcome;
    }
    finally {
        const dirs = artifacts ? [scratch, artifacts] : [scratch];
        await Promise.all(dirs.map(dir => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 })));
    }
}
const isDirectCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
function parseOptions(argv) {
    const explicitFiles = [];
    let concurrency = resolveDefaultTestConcurrency();
    let allowSkip = false;
    let serial = false;
    for (const arg of argv) {
        if (arg === '--serial')
            serial = true;
        else if (arg === '--allow-skip') {
            if (process.env.HAKIMI_STRICT_NO_SKIP === '1' || process.env.HAKIMI_TEST_GIT_REPO?.trim() || process.env.HAKIMI_REQUIRE_FULL === '1')
                throw Error('--allow-skip is incompatible with strict or tagged regression runs');
            allowSkip = true;
        }
        else if (arg.startsWith('--concurrency=')) {
            concurrency = Number(arg.split('=')[1]);
        }
        else
            explicitFiles.push(arg);
    }
    if (process.platform === 'win32')
        concurrency = Math.min(2, concurrency);
    return { explicitFiles, concurrency, serial, allowSkip };
}
async function main() {
    const { explicitFiles, serial, concurrency, allowSkip } = parseOptions(process.argv.slice(2));
    const full = process.env.HAKIMI_REQUIRE_FULL === '1';
    if (full && !process.env.HAKIMI_TEST_GIT_REPO?.trim())
        throw Error('全量门禁必须提供固定标签仓库');
    let targetFiles = full ? explicitFiles : parseTestSuiteList(explicitFiles);
    if (targetFiles.length === 0) {
        const pkg = JSON.parse(fs.readFileSync(path.join(DEFAULT_ROOT, 'package.json'), 'utf8'));
        targetFiles = full ? pkg.scripts.test.trim().split(/\s+/).slice(2) : parseTestSuiteList(pkg?.scripts?.test || '');
    }
    console.log(`[run-tests] 启动测试池（套件数=${targetFiles.length}, 并发=${serial ? 1 : concurrency}）...`);
    const options = { rootDir: DEFAULT_ROOT, concurrency, serial, allowSkip, timeoutMs: full ? 90000 : 0, logPrefix: '[run-tests]' };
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
