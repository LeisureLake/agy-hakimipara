import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  INSTALL_META_FILE,
  checkPluginUpdate,
  clearLocalVersionInfoCache,
  compareVersions,
  formatDisplayVersion,
  getLocalVersionInfo,
  inferUpdateChannel,
  isSafeGitBranchName,
  normalizeUpdaterConfig,
  performOnlineUpdate,
  resolveUpdaterTarget,
} from '../src/self-updater.js';
import { createUsageAndSystemRoutes } from '../src/routes/usage-and-system.js';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import { resolveNextSemver } from './bump-version.mjs';

function seedMinimalPluginDir(dir, version = '3.2.0') {
  fs.mkdirSync(path.join(dir, 'node_modules', '@modelcontextprotocol', 'sdk'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'agy-hakimipara', version, dependencies: { zod: '^4.6.7' } }),
    'utf8',
  );
  for (const rel of [
    ['src', 'bridge.js'],
    ['src', 'self-updater.js'],
    ['src', 'codex-imagegen.js'],
    ['src', 'mcp-onebot-safe.js'],
    ['src', 'mcp-console-app.js'],
    ['sidecars', 'cat_studio', 'main.mjs'],
    ['public', 'console.html'],
  ]) {
    const p = path.join(dir, ...rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, `// ${version}\n`, 'utf8');
  }
}

test('BetaUpdater-1: SemVer 2.0.0 预发布版本号比较、展示格式化与安全分支名校验', () => {
  assert.equal(formatDisplayVersion('3.2.0'), '3.2');
  assert.equal(formatDisplayVersion('3.2.1'), '3.2.1');
  assert.equal(formatDisplayVersion('v3.3.0-beta.1'), '3.3.0-beta.1');
  assert.equal(formatDisplayVersion('3.3.0-rc.2+build9'), '3.3.0-rc.2');

  // 3.3.0 > 3.3.0-rc.1 > 3.3.0-beta.10 > 3.3.0-beta.2 > 3.3.0-beta.1 > 3.2.0
  assert.equal(compareVersions('3.3.0-beta.1', '3.2.0'), 1);
  assert.equal(compareVersions('3.3.0-beta.2', '3.3.0-beta.1'), 1);
  assert.equal(compareVersions('3.3.0-beta.10', '3.3.0-beta.2'), 1);
  assert.equal(compareVersions('3.3.0-rc.1', '3.3.0-beta.9'), 1);
  assert.equal(compareVersions('3.3.0', '3.3.0-beta.5'), 1, '同版本号正式版必须高于 Beta 预发布版');
  assert.equal(compareVersions('3.3.0-beta.5', '3.3.0'), -1);
  assert.equal(compareVersions('3.3.0-beta.2', '3.3.0-beta.2'), 0);

  // 分支安全校验：拦截参数注入与路径穿越
  for (const okBr of ['main', 'beta', 'beta-v3.3', 'feat/v3.2-hybrid-speedup', 'release_3.3']) {
    assert.equal(isSafeGitBranchName(okBr), true, `应放行合法分支名: ${okBr}`);
  }
  for (const badBr of ['', '--upload-pack=evil', '-b', '../etc/passwd', 'foo..bar', '.hidden', 'a//b', 'ref.lock', 'bad branch']) {
    assert.equal(isSafeGitBranchName(badBr), false, `应拦截非法分支名: ${badBr}`);
  }

  // 配置归一化：默认 betaEnabled=false，并兼容旧版 channel='beta' 或 branch='beta'
  const defCfg = normalizeUpdaterConfig({});
  assert.deepEqual(defCfg, { betaEnabled: false, channel: 'stable', branch: 'main', betaBranch: 'beta', repo: '', notifyOwnerQQ: false });

  const explicitToggleOn = normalizeUpdaterConfig({ betaEnabled: true, betaBranch: 'beta-v3.3' });
  assert.equal(explicitToggleOn.betaEnabled, true);
  assert.equal(explicitToggleOn.channel, 'beta');
  assert.equal(explicitToggleOn.betaBranch, 'beta-v3.3');

  const legacyBeta = normalizeUpdaterConfig({ branch: 'beta', notifyOwnerQQ: true });
  assert.equal(legacyBeta.betaEnabled, true);
  assert.equal(legacyBeta.channel, 'beta');
  assert.equal(legacyBeta.branch, 'main', '旧版 branch=beta 迁移后应保留正式版分支为 main，确保随时能切回正式版');
  assert.equal(legacyBeta.betaBranch, 'beta');
  assert.equal(legacyBeta.notifyOwnerQQ, true);

  assert.equal(resolveUpdaterTarget(defCfg, { betaEnabled: true }).branch, 'beta');
  assert.equal(resolveUpdaterTarget(explicitToggleOn, { betaEnabled: false }).branch, 'main');
  assert.equal(inferUpdateChannel({ version: '3.3.0-beta.1' }), 'beta');
  assert.equal(inferUpdateChannel({ branch: 'beta' }), 'beta');
  assert.equal(inferUpdateChannel({ branch: 'main', version: '3.2.0' }), 'stable');

  // bump-version.mjs 发版版本号递进与转正
  assert.equal(resolveNextSemver('--beta', '3.2.0'), '3.3.0-beta.1');
  assert.equal(resolveNextSemver('--beta', '3.3.0-beta.1'), '3.3.0-beta.2');
  assert.equal(resolveNextSemver('--release', '3.3.0-beta.2'), '3.3.0');
  assert.equal(resolveNextSemver('3.3-beta.1', '3.2.0'), '3.3.0-beta.1');
  assert.equal(resolveNextSemver('3.3', '3.3.0-beta.2'), '3.3.0');
});

test('BetaUpdater-2: 远端尚未创建 beta 分支时优雅返回 branchExists=false，执行升级给出明确提示', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-beta-unpub-'));
  try {
    seedMinimalPluginDir(tmpDir, '3.2.0');
    fs.writeFileSync(
      path.join(tmpDir, INSTALL_META_FILE),
      JSON.stringify({
        version: '3.2.0',
        channel: 'stable',
        branch: 'main',
        commitSha: '1111111111111111111111111111111111111111',
        repo: 'LeisureLake/agy-hakimipara',
      }),
      'utf8',
    );
    clearLocalVersionInfoCache(tmpDir);

    const mockNoBetaFetch = async (url) => {
      const u = String(url);
      if (u.includes('/commits/beta')) {
        return { ok: false, status: 422 };
      }
      return { ok: false, status: 404 };
    };

    const chk = await checkPluginUpdate({
      codeRoot: tmpDir,
      channel: 'beta',
      betaBranch: 'beta',
      fetchImpl: mockNoBetaFetch,
    });
    assert.equal(chk.ok, true);
    assert.equal(chk.channel, 'beta');
    assert.equal(chk.branch, 'beta');
    assert.equal(chk.branchExists, false);
    assert.equal(chk.hasUpdate, false);

    await assert.rejects(
      () => performOnlineUpdate({
        codeRoot: tmpDir,
        targetPluginDir: path.join(tmpDir, 'dst'),
        channel: 'beta',
        betaBranch: 'beta',
        fetchImpl: mockNoBetaFetch,
      }),
      /暂未发布分支「beta」/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BetaUpdater-3: 正式版 -> Beta 尝鲜版 -> 切回正式版 / 升级同号正式版全链路闭环', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-beta-flow-'));
  try {
    const installedDir = path.join(tmpDir, 'installed');
    const betaUpstreamDir = path.join(tmpDir, 'upstream-beta');
    seedMinimalPluginDir(installedDir, '3.2.0');
    seedMinimalPluginDir(betaUpstreamDir, '3.3.0-beta.1');
    fs.writeFileSync(
      path.join(installedDir, INSTALL_META_FILE),
      JSON.stringify({
        version: '3.2.0',
        channel: 'stable',
        branch: 'main',
        commitSha: 'aaaaaaa111111111111111111111111111111111',
        commitDate: '2026-12-10T00:00:00Z',
        repo: 'LeisureLake/agy-hakimipara',
      }),
      'utf8',
    );
    clearLocalVersionInfoCache(installedDir);

    let stableRemoteVersion = '3.2.0';
    let stableRemoteSha = 'aaaaaaa111111111111111111111111111111111';
    const betaRemoteSha = 'bbbbbbb222222222222222222222222222222222';

    const mockDualChannelFetch = async (url) => {
      const u = String(url);
      if (u.includes('/commits/beta')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: betaRemoteSha,
            commit: { message: 'feat(beta): experimental turbo engine', committer: { date: '2026-12-11T08:00:00Z' } },
          }),
        };
      }
      if (u.includes('/commits/main')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sha: stableRemoteSha,
            commit: { message: `chore(release): v${stableRemoteVersion}`, committer: { date: '2026-12-10T00:00:00Z' } },
          }),
        };
      }
      if (u.includes(betaRemoteSha)) {
        return { ok: true, status: 200, json: async () => ({ version: '3.3.0-beta.1' }) };
      }
      return { ok: true, status: 200, json: async () => ({ version: stableRemoteVersion }) };
    };

    // 1. 当前在正式版 3.2.0，检查 Beta 通道发现 3.3.0-beta.1
    const chkBeta = await checkPluginUpdate({
      codeRoot: installedDir,
      channel: 'beta',
      fetchImpl: mockDualChannelFetch,
    });
    assert.equal(chkBeta.hasUpdate, true);
    assert.equal(chkBeta.versionBump, true);
    assert.equal(chkBeta.channel, 'beta');
    assert.equal(chkBeta.channelSwitch, true);
    assert.equal(chkBeta.remote.version, '3.3.0-beta.1');

    // 2. 执行升级到 Beta 通道，验证 .install-meta.json 持久化 channel='beta' & branch='beta'
    const updRes = await performOnlineUpdate({
      codeRoot: installedDir,
      targetPluginDir: installedDir,
      channel: 'beta',
      branch: 'beta',
      sourceTarballDir: betaUpstreamDir,
    });
    assert.equal(updRes.ok, true);
    assert.equal(updRes.current.version, '3.3.0-beta.1');
    assert.equal(updRes.current.channel, 'beta');
    assert.equal(updRes.current.branch, 'beta');
    const localAfterBeta = getLocalVersionInfo(installedDir, { force: true });
    assert.equal(localAfterBeta.channel, 'beta');
    assert.equal(localAfterBeta.displayVersion, '3.3.0-beta.1');

    // 3. 处于 3.3.0-beta.1 时切回检查正式版 (3.2.0)：不弹自动新版本报警 (hasUpdate=false)，但开启一键回退正式版 (canSwitchToStable=true)
    const chkRollbackStable = await checkPluginUpdate({
      codeRoot: installedDir,
      channel: 'stable',
      fetchImpl: mockDualChannelFetch,
    });
    assert.equal(chkRollbackStable.hasUpdate, false);
    assert.equal(chkRollbackStable.canSwitchToStable, true);
    assert.equal(chkRollbackStable.channelSwitch, true);
    assert.equal(chkRollbackStable.remote.displayVersion, '3.2');

    // 4. 当正式版发布 v3.3.0 转正后，3.3.0 > 3.3.0-beta.1，检查正式版立即提示有新版可转正升级
    stableRemoteVersion = '3.3.0';
    stableRemoteSha = 'ccccccc333333333333333333333333333333333';
    const chkGraduateStable = await checkPluginUpdate({
      codeRoot: installedDir,
      channel: 'stable',
      fetchImpl: mockDualChannelFetch,
    });
    assert.equal(chkGraduateStable.hasUpdate, true);
    assert.equal(chkGraduateStable.versionBump, true);
    assert.equal(chkGraduateStable.remote.version, '3.3.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BetaUpdater-4: HTTP 路由鉴权、通道与自定义 Beta 分支持久化及 MCP 前端内联完整性', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-beta-routes-'));
  try {
    const cfgFile = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ updater: { channel: 'stable', branch: 'main', betaBranch: 'beta' } }), 'utf8');
    const liveCfg = { updater: { channel: 'stable', branch: 'main', betaBranch: 'beta', notifyOwnerQQ: false } };
    const checkCalls = [];
    const applyCalls = [];

    const handle = createUsageAndSystemRoutes({
      getCfg: () => liveCfg,
      CODE_ROOT: tmpDir,
      ROOT: tmpDir,
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj, null, 2), 'utf8'),
      tokenLedger: { summary: () => ({}), stats: () => ({}) },
      promptAudit: { getReport: () => ({}) },
      runtimeMetrics: { getSnapshot: () => ({}) },
      priceTable: { symbol: '¥' },
      getLocalVersionInfo: () => ({ version: '3.2.0', channel: 'stable', branch: 'main' }),
      getInstalledPluginDir: () => tmpDir,
      checkPluginUpdate: async (opts) => {
        checkCalls.push(opts);
        return { ok: true, channel: opts.channel, branch: opts.branch, branchExists: true, hasUpdate: false, local: { version: '3.2.0' }, remote: { version: '3.2.0' } };
      },
      performOnlineUpdate: async (opts) => {
        applyCalls.push(opts);
        return { ok: true, updated: true, current: { version: '3.3.0-beta.1', shortSha: '1234567', channel: opts.channel, branch: opts.branch } };
      },
      discoverClientLanguageServer: async () => null,
      callClientLsRpc: async () => ({}),
      saveState: () => {},
      saveSocialV2State: () => {},
      releaseLock: () => {},
      spawnDetached: () => ({ unref: () => {} }),
      appendActivity: () => {},
      log: () => {},
    });

    const callRoute = async (method, urlStr, body = {}, headers = {}) => {
      let status = 200;
      let payload = null;
      const handled = await handle(
        { method, headers },
        {},
        new URL(urlStr, 'http://127.0.0.1:3120'),
        {
          readBody: async () => body,
          sendJson: (obj, sc = 200) => { payload = obj; status = sc; },
        },
      );
      return { handled, status, payload };
    };

    // 1. Agent 调用严格返回 403
    const agentBlocked = await callRoute('POST', '/api/system/update-channel', { betaEnabled: true }, { 'x-agent-token': 'tok' });
    assert.equal(agentBlocked.status, 403);

    // 2. 非法开关值、非法通道与非法分支名拦截返回 400
    assert.equal((await callRoute('POST', '/api/system/update-channel', { betaEnabled: 'yes' })).status, 400);
    assert.equal((await callRoute('POST', '/api/system/update-channel', { channel: 'nightly' })).status, 400);
    assert.equal((await callRoute('POST', '/api/system/update-channel', { betaEnabled: true, betaBranch: '--evil' })).status, 400);
    assert.equal((await callRoute('GET', '/api/system/update-check?channel=invalid')).status, 400);
    assert.equal((await callRoute('GET', '/api/system/update-check?beta=invalid')).status, 400);

    // 3. 单独打开 Beta 开关 (betaEnabled: true) 并自定义 betaBranch，验证落盘与 check 默认跟随
    const saveBeta = await callRoute('POST', '/api/system/update-channel', { betaEnabled: true, betaBranch: 'beta-v3.3' });
    assert.equal(saveBeta.status, 200);
    assert.equal(saveBeta.payload.betaEnabled, true);
    assert.equal(saveBeta.payload.updaterConfig.betaEnabled, true);
    assert.equal(saveBeta.payload.updaterConfig.channel, 'beta');
    assert.equal(saveBeta.payload.updaterConfig.betaBranch, 'beta-v3.3');
    const savedOnDisk = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    assert.equal(savedOnDisk.updater.betaEnabled, true);
    assert.equal(savedOnDisk.updater.channel, 'beta');
    assert.equal(savedOnDisk.updater.betaBranch, 'beta-v3.3');

    const chkDefault = await callRoute('GET', '/api/system/update-check');
    assert.equal(chkDefault.status, 200);
    assert.equal(chkDefault.payload.betaEnabled, true);
    assert.equal(checkCalls.at(-1).channel, 'beta');
    assert.equal(checkCalls.at(-1).branch, 'beta-v3.3');

    // 4. 关闭 Beta 开关 / update-apply 指定 betaEnabled=false (restart=false 避免测试进程退出)，验证透传 main 且自动更新持久化开关
    const applyStable = await callRoute('POST', '/api/system/update-apply', { betaEnabled: false, restart: false });
    assert.equal(applyStable.status, 200);
    assert.equal(applyCalls.at(-1).channel, 'stable');
    assert.equal(applyCalls.at(-1).branch, 'main');
    const afterCloseOnDisk = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    assert.equal(afterCloseOnDisk.updater.betaEnabled, false);
    assert.equal(afterCloseOnDisk.updater.channel, 'stable');

    // 5. 验证 MCP App 内联打包采用升级控制页单一视图 + 单独 Beta 开关（不含双通道切分标签）
    const bundled = buildMcpConsoleHtml();
    assert.match(bundled, /id="updBetaEnabledChk"/);
    assert.doesNotMatch(bundled, /id="updChannelTabs"/);
    assert.match(bundled, /id="updBetaBranchInput"/);
    assert.match(bundled, /\/api\/system\/update-channel/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
