import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { buildMcpConsoleHtml } from '../src/mcp-console-app.js';
import { packDeveloperKitJson } from '../src/v5/console-sections.js';
import { commitTempFileSync } from '../src/v5/atomic-json-writer.js';
import { REQUIRED_RUNTIME_FILES, verifyPluginRuntimeFiles } from '../src/install-manifest.js';
import { createRemoteTaskRoutes } from '../src/routes/remote-task.js';
import { createMarketAssets } from '../src/v5/soul-market-assets.js';
import { createExtensionPublisher } from '../src/extension-publisher.js';
import { createExtensionManager, extensionHostControls } from '../src/extensions-loader.js';
import { createExtensionMarket } from '../src/extension-market.js';
import { resolveTrpgPolicy } from '../src/v5/trpg-plugin.js';
import { applyTabletopHostStyle, resolveTabletopPolicy } from '../src/v5/tabletop-plugin.js';
import { resolveImageSearchPolicy } from '../src/v5/image-search-plugin.js';
import { renderConsoleAuthHtml } from '../src/bridge/console-shell.js';
import { serveConsolePage } from '../src/bridge/v5-console-pages.js';

function makeTempDir(prefix = 'hakimi-v501-arch-') {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('1. MCP single-file bundle headroom (>= 40 KB below 3445 KB) & packDeveloperKitJson round-trip', () => {
    const html = buildMcpConsoleHtml();
    const kb = Buffer.byteLength(html, 'utf8') / 1024;
    assert.ok(kb < 3405, `Expected >= 40 KB headroom below 3445 KB, got ${kb.toFixed(2)} KB`);

    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
    assert.equal(scripts.length, 4, 'Must preserve exact 4 inline <script> blocks');
    for (const [, code] of scripts) {
        assert.doesNotThrow(() => new vm.Script(code));
    }

    const sampleObj = { version: '5.0.1', guides: { 'A.md': '# Hello\n'.repeat(400) } };
    const sampleJs = `let kit; function getDeveloperKit(){return kit ??= ${JSON.stringify(sampleObj)};}\n`;
    const packedJs = packDeveloperKitJson(sampleJs);
    assert.ok(packedJs.length < sampleJs.length, 'Packed developer kit JS must be smaller than raw JSON');

    const ctx = {
        TextDecoder,
        Uint8Array,
        atob,
        window: {
            __catTinyInflate: (compressed) => zlib.inflateRawSync(Buffer.from(compressed)),
        },
    };
    const roundTrip = vm.runInNewContext(`${packedJs}\ngetDeveloperKit();`, ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(roundTrip)), sampleObj);
});

test('2. Windows sync atomic file commit retries transient EPERM/EBUSY and falls back cleanly', () => {
    const dir = makeTempDir();
    try {
        const target = path.join(dir, 'config.json');
        const tmp1 = `${target}.1.tmp`;
        fs.writeFileSync(tmp1, '{"ok":1}\n', 'utf8');

        let renameCalls = 0;
        const sleeps = [];
        const mode1 = commitTempFileSync(tmp1, target, '{"ok":1}\n', {
            sleepFn: (ms) => sleeps.push(ms),
            renameFn: (src, dst) => {
                renameCalls += 1;
                if (renameCalls < 3) {
                    const err = new Error('busy');
                    err.code = renameCalls === 1 ? 'EPERM' : 'EBUSY';
                    throw err;
                }
                fs.renameSync(src, dst);
            },
        });
        assert.equal(mode1, 'renamed');
        assert.equal(renameCalls, 3);
        assert.deepEqual(sleeps, [4, 10]);
        assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":1}\n');

        // Persistent EACCES lock -> safe in-place write + temp cleanup
        const tmp2 = `${target}.2.tmp`;
        fs.writeFileSync(tmp2, '{"ok":2}\n', 'utf8');
        const mode2 = commitTempFileSync(tmp2, target, '{"ok":2}\n', {
            sleepFn: () => {},
            renameFn: () => {
                const err = new Error('locked by AV');
                err.code = 'EACCES';
                throw err;
            },
        });
        assert.equal(mode2, 'in_place');
        assert.equal(fs.existsSync(tmp2), false);
        assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":2}\n');

        // When CAS beforeInPlace fails, must reject without overwriting target
        const tmp3 = `${target}.3.tmp`;
        fs.writeFileSync(tmp3, '{"ok":3}\n', 'utf8');
        assert.throws(
            () => commitTempFileSync(tmp3, target, '{"ok":3}\n', {
                sleepFn: () => {},
                renameFn: () => {
                    const err = new Error('locked');
                    err.code = 'EPERM';
                    throw err;
                },
                beforeInPlace: () => {
                    throw new Error('CAS mismatch');
                },
            }),
            /CAS mismatch/,
        );
        assert.equal(fs.readFileSync(target, 'utf8'), '{"ok":2}\n');
    }
    finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('3. OTA & runtime manifest covers security hooks, idiom brotli dictionary, and all 10 policy packages', () => {
    verifyPluginRuntimeFiles(process.cwd(), { requireFull: true, includeDeps: true });
    const joined = new Set(REQUIRED_RUNTIME_FILES.map((segs) => segs.join('/')));
    for (const mustTrack of [
        'cat-workspace/.agents/plugins/qq-cat-runtime/guard-hook.mjs',
        'hooks/client-guard.mjs',
        'src/idiom-data.json.br',
        'src/v5/trpg-plugin.js',
        'src/v5/tabletop-plugin.js',
        'src/v5/image-search-plugin.js',
        'market-catalog/packages/trpg-dice-policy-v1.0.0.zip',
        'market-catalog/packages/tabletop-policy-v1.0.0.zip',
        'market-catalog/packages/image-search-policy-v1.0.0.zip',
    ]) {
        assert.equal(joined.has(mustTrack), true, `REQUIRED_RUNTIME_FILES must track ${mustTrack}`);
    }
});

test('4. Defense-in-depth remote-task route auth & non-200 HTTP stream body cancellation', async () => {
    const handler = createRemoteTaskRoutes({
        remoteTaskRunner: { getStatusSnapshot: () => ({ active: null, recent: [] }) },
        getCfg: () => ({}),
    });
    let statusSent = 0;
    const handled = await handler(
        { method: 'GET', headers: { 'x-agent-token': 'agt_test_123' } },
        {},
        new URL('http://127.0.0.1/api/remote-task/config'),
        {
            readBody: async () => ({}),
            sendJson: (_body, code) => { statusSent = code; },
        },
    );
    assert.equal(handled, true);
    assert.equal(statusSent, 403, 'Management route must block requests carrying x-agent-token');

    let cancelled304 = 0;
    let cancelled500 = 0;
    const tmpRoles = makeTempDir('hakimi-roles-');
    try {
        const assets304 = createMarketAssets({
            rolesDir: tmpRoles,
            stateDir: tmpRoles,
            fetchImpl: async () => ({
                status: 304,
                ok: false,
                headers: new Headers(),
                body: { cancel: async () => { cancelled304 += 1; } },
            }),
        });
        const res304 = await assets304.fetchBoundedBytes('https://raw.githubusercontent.com/LeisureLake/agy-hakimipara/main/README.md', {
            allowedHosts: ['raw.githubusercontent.com'],
        });
        assert.equal(res304.status, 304);
        assert.equal(cancelled304, 1, '304 response stream must be cancelled cleanly');

        const assets500 = createMarketAssets({
            rolesDir: tmpRoles,
            stateDir: tmpRoles,
            fetchImpl: async () => ({
                status: 500,
                ok: false,
                headers: new Headers(),
                body: { cancel: async () => { cancelled500 += 1; } },
            }),
        });
        await assert.rejects(
            () => assets500.fetchBoundedBytes('https://raw.githubusercontent.com/LeisureLake/agy-hakimipara/main/README.md', {
                allowedHosts: ['raw.githubusercontent.com'],
            }),
            /HTTP 500/,
        );
    }
    finally {
        fs.rmSync(tmpRoles, { recursive: true, force: true });
    }
    assert.equal(cancelled500, 1, 'Non-OK response stream must be cancelled before throwing');
});

test('5. Sandboxed v5 policy packages (trpg-dice-policy, tabletop-policy, image-search-policy): zero-regression default, live delegation & instant revocation', async () => {
    const dir = makeTempDir('hakimi-v501-policies-');
    const extDir = path.join(dir, 'extensions');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(extDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });

    const mgr = createExtensionManager({
        extensionsDir: extDir,
        stateFile: path.join(stateDir, 'extensions-state.json'),
        stateDir,
        sandboxed: true,
    });
    try {
        await mgr.reload();
        const market = createExtensionMarket({
            extensionManager: mgr,
            localCatalogDir: path.join(process.cwd(), 'market-catalog'),
            pluginVersion: '5.0.1',
            getConfig: () => ({ extensions: { market: { sourceMode: 'local' } } }),
        });

        // Before installation: 100% unmodified host behavior
        const defTrpg = await resolveTrpgPolicy(mgr, { isGroup: true, hasCrit: true, critKind: 'critical_success' });
        assert.equal(defTrpg.adopted, false);
        assert.equal(defTrpg.allowCritRoast, true);

        const defTt = await resolveTabletopPolicy(mgr, { isGroup: false, explicitPrefix: false, isLookupCard: false });
        assert.equal(defTt.adopted, false);
        assert.equal(defTt.blockEntry, false);

        const defImg = await resolveImageSearchPolicy(mgr, { engine: 'serpapi', allowAnime: true }, { isGroup: true, natural: true, hint: '' });
        assert.equal(defImg.adopted, false);
        assert.equal(defImg.allow, true);

        // Install all 3 official optional policy packages from local catalog
        for (const id of ['trpg-dice-policy', 'tabletop-policy', 'image-search-policy']) {
            const inst = await market.install(id, { bundled: true });
            assert.equal(inst.ok, true, `Failed installing ${id}: ${inst.error || inst.message}`);
            const desc = mgr.list().find((x) => x.id === id);
            assert.ok(desc?.fingerprint, `${id} must expose integrity fingerprint`);
            const grant = await extensionHostControls(mgr).setHostAccess(id, ['policy'], desc.fingerprint);
            assert.equal(grant.ok, true, `Failed granting policy to ${id}: ${grant.error}`);
        }

        // Configure & verify trpg-dice-policy
        await mgr.updateConfig('trpg-dice-policy', {
            critRoastScope: 'fumble_only',
            suppressPublicOnHidden: true,
            skipLogOnHidden: true,
        });
        const trpgSuccess = await resolveTrpgPolicy(mgr, {
            isGroup: true,
            hasCrit: true,
            critKind: 'critical_success',
            hasPrivateReply: true,
            isRecordingLog: true,
        });
        assert.equal(trpgSuccess.adopted, true);
        assert.equal(trpgSuccess.allowCritRoast, false, 'fumble_only must mute roast on critical_success');
        assert.equal(trpgSuccess.suppressPublicOnHidden, true);
        assert.equal(trpgSuccess.skipLogOnHidden, true);

        const trpgFumble = await resolveTrpgPolicy(mgr, {
            isGroup: true,
            hasCrit: true,
            critKind: 'fumble',
        });
        assert.equal(trpgFumble.allowCritRoast, true, 'fumble_only must keep roast on fumble');

        // Configure & verify tabletop-policy
        await mgr.updateConfig('tabletop-policy', {
            groupOnly: true,
            requireDotPrefix: true,
            hostStyle: 'concise',
        });
        const ttDmBlocked = await resolveTabletopPolicy(mgr, { isGroup: false, explicitPrefix: true, isLookupCard: false });
        assert.equal(ttDmBlocked.blockEntry, true, 'groupOnly must block private game creation');
        const ttDmLookupAllowed = await resolveTabletopPolicy(mgr, { isGroup: false, explicitPrefix: true, isLookupCard: true });
        assert.equal(ttDmLookupAllowed.blockEntry, false, 'groupOnly must never block private .查词 card lookup');
        assert.match(applyTabletopHostStyle('请裁判本轮提问', ttDmLookupAllowed.hostStyle), /短促干脆/);

        // Configure & verify image-search-policy
        await mgr.updateConfig('image-search-policy', {
            slashOnlyInGroups: true,
            defaultHint: '通用',
        });
        const imgNaturalGroup = await resolveImageSearchPolicy(
            mgr,
            { engine: 'serpapi' },
            { isGroup: true, natural: true, hint: '' },
        );
        assert.equal(imgNaturalGroup.allow, false, 'slashOnlyInGroups must block natural-language group triggers');
        const imgSlashGroup = await resolveImageSearchPolicy(
            mgr,
            { engine: 'serpapi' },
            { isGroup: true, natural: false, hint: '' },
        );
        assert.equal(imgSlashGroup.allow, true);
        assert.equal(imgSlashGroup.hint, '通用');

        // Revoke policy right -> immediate revocation enforcement
        const trpgDesc = mgr.list().find((x) => x.id === 'trpg-dice-policy');
        const rev = await extensionHostControls(mgr).setHostAccess('trpg-dice-policy', [], trpgDesc.fingerprint);
        assert.equal(rev.ok, true);
        const afterRevoke = await resolveTrpgPolicy(mgr, { isGroup: true, hasCrit: true, critKind: 'fumble' });
        assert.equal(afterRevoke.adopted, true);
        assert.equal(afterRevoke.revoked, true);
        assert.equal(afterRevoke.allowCritRoast, false);
    }
    finally {
        await mgr.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('6. Mobile Web Console adaptation: iOS no-zoom auth screen, responsive extension table attributes & HttpOnly SameSite=Strict GET cookie', () => {
    const authHtml = renderConsoleAuthHtml('');
    assert.match(authHtml, /viewport-fit=cover/);
    assert.match(authHtml, /min-height:100dvh/);
    assert.match(authHtml, /font-size:16px/);

    const sectionsCss = fs.readFileSync(path.join(process.cwd(), 'public', 'styles', 'components-sections.css'), 'utf8');
    assert.match(sectionsCss, /@media\s*\(min-width:\s*861px\)\s*\{\s*\.sidebar\s*>\s*#mainNav/);
    assert.match(sectionsCss, /#extList\s+table\.ext-resp-table/);
    assert.match(sectionsCss, /font-size:\s*16px\s*!important/);

    // Verify serveConsolePage issues HttpOnly; SameSite=Strict __cat_console_tok cookie when ?token= matches
    let status = 0;
    let headersOut = {};
    const handled = serveConsolePage({
        req: { method: 'GET', headers: {} },
        url: new URL('http://192.168.1.10:39111/?token=secret_mobile_tok'),
        SECURITY_HEADERS: {},
        CODE_ROOT: process.cwd(),
        getConsoleAssetVer: () => '5.0.1',
        isSidecarReq: false,
        boundBridgePort: 39111,
        tokenEq: (a, b) => a === b,
        runtimeSidecarToken: 'sidecar_tok',
        getConsoleToken: () => 'secret_mobile_tok',
        res: {
            writeHead: (code, hdrs) => { status = code; headersOut = hdrs; },
            end: () => {},
        },
    });
    assert.equal(handled, true);
    assert.equal(status, 200);
    assert.match(String(headersOut['set-cookie'] || ''), /__cat_console_tok=secret_mobile_tok;\s*HttpOnly;\s*SameSite=Strict;\s*Path=\//);
});

test('7. Extension publisher blocks zero-diff duplicate PR submissions (#395 / #402 empty-commit guard)', async () => {
    const tmpDir = makeTempDir('hakimi-pub-guard-');
    try {
        const extDir = path.join(tmpDir, 'extensions');
        const stateDir = path.join(tmpDir, 'state');
        const demoDir = path.join(extDir, 'demo-noop');
        fs.mkdirSync(demoDir, { recursive: true });
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(demoDir, 'extension.json'), JSON.stringify({
            id: 'demo-noop',
            name: 'Demo Noop',
            version: '1.0.0',
            description: 'Zero diff duplicate PR guard test',
            module: 'daily',
            capsuleId: 'demo-noop',
            capsuleLabel: 'Demo',
            tags: ['test'],
            author: 'Tester',
            license: 'MIT',
            api: 1,
            minPluginVersion: '4.1.6',
            capabilities: [],
        }, null, 2) + '\n');
        fs.writeFileSync(path.join(demoDir, 'index.mjs'), "export default { id: 'demo-noop', name: 'Demo Noop', version: '1.0.0', module: 'daily', capabilities: [] };\n");
        fs.writeFileSync(path.join(demoDir, 'README.md'), '# Demo Noop\n\nTest plugin.\n');
        fs.writeFileSync(path.join(demoDir, 'LICENSE'), 'MIT License\n\nCopyright (c) 2027 Tester\n');

        let inspectedSha = '';
        const mockMgr = {
            extensionsDir: extDir,
            stateDir,
            list: () => [{ id: 'demo-noop', name: 'Demo Noop', version: '1.0.0', module: 'daily', isDirectory: true, fileName: 'demo-noop/index.mjs' }],
            reload: async () => {},
        };
        const pub = createExtensionPublisher({
            extensionManager: mockMgr,
            stateDir,
            probeGhTokenFn: () => '',
            fetcher: async (url) => {
                const u = String(url);
                const jsonResp = (obj, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(obj) });
                if (u.endsWith('/user')) return jsonResp({ login: 'community-dev' });
                if (u.includes('/contents/.github/workflows/mods-registry.yml')) return jsonResp({ name: 'mods-registry.yml' });
                if (u.includes('/git/ref/heads/mods-registry')) return jsonResp({ object: { sha: 'basecommit123' } });
                if (u.includes('/git/commits/basecommit123')) return jsonResp({ tree: { sha: 'basetree123' } });
                if (u.includes('/git/trees/basetree123')) return jsonResp({ tree: [] });
                if (u.includes('/contents/index.json')) {
                    const idx = {
                        schema: 1,
                        modules: [{ id: 'demo-noop', name: 'Demo Noop', version: '1.0.0', sha256: inspectedSha, path: 'packages/demo-noop-v1.0.0.zip' }],
                    };
                    return jsonResp({ content: Buffer.from(JSON.stringify(idx)).toString('base64') });
                }
                if (u.endsWith('/repos/LeisureLake/agy-hakimipara')) return jsonResp({ permissions: { push: false } });
                throw new Error('Unexpected GitHub call: ' + u);
            },
        });
        const insp = await pub.inspectForPublish('demo-noop', { autoFix: false });
        inspectedSha = insp.sha256;

        const res = await pub.publishToGithub('demo-noop', {
            mode: 'pr',
            autoFix: false,
            githubToken: 'ghp_dummy_test_token_value_123456',
        });
        assert.equal(res.ok, false);
        assert.equal(res.status, 409);
        assert.equal(res.alreadyPublished, true);
        assert.equal(res.suggestedVersion, '1.0.1');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('8. preSleepWaitEnabled ("结束前蹲守") + scopedReadOnlyMcp: "auto" keeps active group turn lease, unlocks group image & message delivery, renews across qq_wait_for_messages, and blocks out-of-turn writes', async (t) => {
    const { resolveReplyPolicy } = await import('../src/bridge/v5-wake-context.js');
    const { startConsoleServerRuntime } = await import('../src/bridge/console-server-runtime.js');
    const { evaluateScopedMcpAccess, computeTurnReadOnlyLeaseMs } = await import('../src/v5/turn-access-policy.js');
    const { sniffWakePromptIntents } = await import('../src/v5/wake-intents.js');
    const { postSocialV2Wait } = await import('../src/v5/inspect-wait.js');
    const { postSocialV2SendGeneratedImage } = await import('../src/v5/image-delivery.js');
    const { clearGeneratedImageTasksForTest } = await import('../src/generated-preview.js');

    clearGeneratedImageTasksForTest();
    const tmpDir = makeTempDir('hakimi-presleep-lease-');
    const groupKey = 'qq:group:952700';
    const agentTok = 'agt_presleep_group_952700';
    const consoleToken = 'con_presleep_test_tok';

    const cfg = {
        onebot: { reversePath: '/onebot/v11/ws' },
        agy: { turnTimeoutMs: 600_000 },
        socialV2: {
            enabled: true,
            fastPath: {
                enabled: true,
                scopedReadOnlyMcp: 'auto',
                denyWritesWithoutLease: true,
            },
            wake: {
                preSleepWaitEnabled: true,
                preSleepWaitMs: 300_000,
            },
            wait: { minQuietAfterNewMs: 0 },
        },
    };

    // Lease duration includes preSleepWaitMs runway when preSleepWaitEnabled === true
    assert.ok(
        computeTurnReadOnlyLeaseMs(cfg) >= 960_000,
        `Expected leaseMs >= 960000 with preSleepWaitEnabled, got ${computeTurnReadOnlyLeaseMs(cfg)}`,
    );

    const activeTurnReadOnlyLeases = new Map();
    const pendingWakeKeys = new Set([groupKey]);
    const activeWaits = new Map();
    const hostLookupUsedKeys = new Set();
    const convState = {
        key: groupKey,
        agentToken: agentTok,
        unread: [{ seq: 1, userId: '1001', sender: '阿杰', plain: '大家晚上好呀', isSelf: false }],
        recentMessages: [{ seq: 1, userId: '1001', sender: '阿杰', plain: '大家晚上好呀', isSelf: false }],
        lastUnreadSeq: 1,
        lastReadThroughSeq: 0,
        lastIncomingAt: Date.now() - 5000,
        wakeConfig: { mode: 'recommended' },
    };
    const conversations = new Map([[groupKey, convState]]);

    // 1) Wake turn under preSleepWaitEnabled: true + scopedReadOnlyMcp: "auto" MUST persist active open lease (not delete it!)
    const initialSniff = sniffWakePromptIntents({
        unreadMessages: convState.unread,
        wakeReason: 'atMention',
        directedWake: true,
    });
    resolveReplyPolicy(
        {
            cfg,
            replyTimingV2: () => ({ quietMs: 3000, remainingQuietMs: 0 }),
            checkOwnerChat: () => false,
            v2ToolEnabled: () => true,
            isCliProcessIdentityBound: () => false,
            canonicalV2Key: (k) => (String(k).startsWith('qq:') ? String(k) : `qq:${k}`),
            hostLookupUsedKeys,
            activeTurnReadOnlyLeases,
        },
        {
            providerActive: false,
            intentSniff: initialSniff,
            key: groupKey,
            scopedSt: convState,
            st: convState,
            stickerGate: { allowed: false },
            ttsSpontaneous: false,
            unreadImgIds: [],
            reason: 'atMention',
            imagegenAllowedForSession: true,
        },
    );

    const wakeLease = activeTurnReadOnlyLeases.get(groupKey);
    assert.ok(wakeLease, 'Active turn lease MUST be retained in activeTurnReadOnlyLeases when preSleepWaitEnabled is true');
    assert.equal(wakeLease.mode, 'open');
    assert.equal(wakeLease.enforceTextReadOnly, false);
    assert.equal(wakeLease.enforceActionGate, false);

    // 2) Real HTTP console server with scopedReadOnlyMcp: "auto" must allow group image & message routes during active turn
    const hitRoutes = [];
    const server = startConsoleServerRuntime({
        PLUGIN_VERSION: '5.0.1-test',
        ROOT: tmpDir,
        CODE_ROOT: process.cwd(),
        STATE_DIR: path.join(tmpDir, 'state'),
        port: 0,
        tokenEq: (a, b) => String(a) === String(b),
        getConsoleToken: () => consoleToken,
        getConsoleAssetVer: () => '5.0.1-test',
        getCurrentMode: () => 'reserved2',
        evaluateScopedMcpAccess,
        canonicalV2Key: (k) => (String(k || '').startsWith('qq:') || !k ? String(k || '') : `qq:${k}`),
        activeTurnReadOnlyLeases,
        pendingWakeKeys,
        activeWaits,
        createBridgeRouter: () => async (_req, _res, url, helpers) => {
            hitRoutes.push(url.pathname);
            helpers.sendJson({ ok: true, route: url.pathname }, 200);
            return true;
        },
        setConsoleToken: () => {},
        setConsoleServerRef: () => {},
        getCfg: () => cfg,
        cfg,
        getBot: () => ({ handleUpgrade: () => false }),
        getWechatBot: () => null,
        genericAdapter: { handleUpgrade: () => false, bots: { apply() {}, close() {} } },
        platforms: [],
        adminOnlyV2Paths: [],
        tokenlessAgentAllowedPrefixes: [],
        socialV2: { paused: false, conversations },
        biliRuntime: { sessionTokens: new Map() },
        isOwnerChatSessionKey: () => false,
        isOwnerQqSessionKey: () => false,
        isOwnerBiliSessionKey: () => false,
        isSessionAllowedInCurrentMode: () => true,
        allowed: () => true,
        getStickerStoreWritable: () => true,
        getSlangStoreWritable: () => true,
        handleConsoleDoctorRoutes: async () => false,
        getIsAgyBackend: () => false,
        getApi: () => ({}),
        getDshReady: () => true,
        isAgyEngineReady: () => true,
        onebotHealthSnapshot: () => ({}),
        getSelfUserId: () => '10000',
        resolveSessionRole: () => '',
        getSelfDisplayName: () => '哈基米',
        getStateWritable: () => true,
        log: () => {},
    });
    await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
    t.after(async () => {
        await new Promise((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
        });
        delete globalThis.__qqCatCloseConsoleServers;
        clearGeneratedImageTasksForTest();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const postAgent = async (routePath, bodyObj) => {
        const res = await fetch(`${baseUrl}${routePath}?key=${encodeURIComponent(bodyObj.key || groupKey)}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-console-token': consoleToken,
                'x-agent-token': agentTok,
                'x-agent-call': '1',
            },
            body: JSON.stringify(bodyObj),
        });
        return { status: res.status, json: await res.json() };
    };

    for (const route of [
        '/api/socialV2/send-generated-image',
        '/api/socialV2/codex-generate-image',
        '/api/socialV2/send-self-image',
        '/api/socialV2/send-message',
    ]) {
        const r = await postAgent(route, { key: groupKey });
        assert.equal(r.status, 200, `${route} must NOT return 403 when preSleepWaitEnabled=true (got ${JSON.stringify(r.json)})`);
        assert.equal(r.json.ok, true);
    }

    // Cross-session protection must remain strictly enforced (403)
    const cross = await postAgent('/api/socialV2/send-generated-image', { key: 'qq:group:888888' });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.code, 'scoped_mcp_cross_session_denied');

    // 3) Mid-turn qq_wait_for_messages receives a new group draw request -> renews lease & authorizes imageTaskId
    const midMsg = { seq: 2, userId: '2002', sender: '小夏', plain: '@哈基米 帮我画一只戴墨镜的橘猫发群里', isSelf: false };
    const oldExpiresAt = wakeLease.expiresAt;
    activeTurnReadOnlyLeases.set(groupKey, { ...wakeLease, expiresAt: Date.now() + 5000 });

    let waitOut = null;
    let injectedMidMsg = false;
    await postSocialV2Wait({
        ctx: {
            cfg,
            currentMode: 'reserved2',
            socialV2: { paused: false, conversations },
            activeTurnReadOnlyLeases,
            activeWaits,
            ACTIVE_WAIT_LEASE_MS: 360_000,
            agentTokenOk: () => true,
            v2SessionAllowed: () => true,
            v2ToolEnabled: () => true,
            getSocialV2State: () => convState,
            canonicalV2Key: (k) => (String(k).startsWith('qq:') ? String(k) : `qq:${k}`),
            cancelReplyCheckV2: () => {},
            suggestQuietMsV2: () => 0,
            readThroughSeqV2: () => 1,
            noteModelMessagesV2: (_st, msgs) => (msgs.length ? msgs[msgs.length - 1].seq : 1),
            preSleepWaitBlockedV2: () => false,
            saveSocialV2State: () => {},
            sleep: async () => {
                if (!injectedMidMsg) {
                    injectedMidMsg = true;
                    convState.unread.push(midMsg);
                    convState.recentMessages.push(midMsg);
                    convState.lastUnreadSeq = 2;
                    convState.lastIncomingAt = Date.now();
                }
            },
        },
        req: { headers: { 'x-agent-token': agentTok }, on: () => {}, off: () => {} },
        readBody: async () => ({ key: groupKey, timeoutMs: 1000, quietMs: 0, minNew: 1 }),
        sendJson: (payload) => { waitOut = payload; },
    });
    assert.equal(waitOut?.ok, true);
    assert.equal(waitOut?.newMessages?.length, 1);

    const renewedLease = activeTurnReadOnlyLeases.get(groupKey);
    assert.ok(renewedLease.expiresAt >= oldExpiresAt, 'qq_wait_for_messages must renew active turn lease TTL');
    assert.ok(renewedLease.imageTaskId, 'Mid-wait draw request must authorize an imageTaskId on the renewed lease');
    assert.deepEqual(renewedLease.imageGenUserIds, ['2002']);

    let deliveredImageOpts = null;
    let imgSendStatus = 200;
    let imgSendOut = null;
    await postSocialV2SendGeneratedImage({
        ctx: {
            cfg,
            currentMode: 'reserved2',
            socialV2: { paused: false, conversations },
            activeTurnReadOnlyLeases,
            agentTokenOk: () => true,
            v2SessionAllowed: () => true,
            v2ToolEnabled: () => true,
            modeAllowed: () => true,
            shouldBlockSilentReply: () => false,
            resolveSessionPlatform: (k) => ({ ok: true, platform: 'qq', key: k }),
            botPermissions: { evaluate: () => ({ allowed: true }) },
            sendGeneratedImageV2: async (_k, _imgPath, opts) => {
                deliveredImageOpts = opts;
                return { messageId: 'msg_img_2002' };
            },
            appendActivity: () => {},
            log: () => {},
        },
        req: { headers: { 'x-agent-token': agentTok } },
        readBody: async () => ({ key: groupKey, imagePath: '/tmp/cat.png' }),
        sendJson: (payload, status = 200) => {
            imgSendStatus = status;
            imgSendOut = payload;
        },
    });
    assert.equal(imgSendStatus, 200);
    assert.equal(imgSendOut?.ok, true);
    assert.equal(deliveredImageOpts?.imageTaskId, renewedLease.imageTaskId);
    assert.deepEqual(deliveredImageOpts?.requesterUserIds, ['2002']);

    // 4) Hot-toggle resilience (in-flight pendingWakeKeys without pre-existing lease) & post-settlement idle lockdown
    activeTurnReadOnlyLeases.delete(groupKey);
    const hotToggleOk = await postAgent('/api/socialV2/send-generated-image', { key: groupKey });
    assert.equal(hotToggleOk.status, 200, 'Hot-toggled preSleepWaitEnabled during in-flight pendingWakeKeys turn must succeed');

    // Once turn settles (both lease & pendingWakeKeys cleared), idle out-of-turn group writes MUST be blocked (403)
    pendingWakeKeys.delete(groupKey);
    const idleImgBlocked = await postAgent('/api/socialV2/send-generated-image', { key: groupKey });
    assert.equal(idleImgBlocked.status, 403);
    assert.equal(idleImgBlocked.json.code, 'scoped_mcp_intent_locked');

    const idleTextBlocked = await postAgent('/api/socialV2/send-message', { key: groupKey });
    assert.equal(idleTextBlocked.status, 403);
    assert.equal(idleTextBlocked.json.code, 'scoped_mcp_readonly_enforced');
});
