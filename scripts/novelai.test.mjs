import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { createNovelStore, novelDefaults } from '../src/v5/novelai-settings.js';
import { renderNovelAI } from '../src/v5/novelai-image.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNovelOrders } from '../src/bridge/novelai-orders.js';
import { createImageBudget } from '../src/bridge/v5-media-images.js';
import { createImagegenGuard } from '../src/imagegen-guard.js';
import { createIncomingCommandAndChatHandler } from '../src/bridge/incoming-command-and-chat-handler.js';
import { createPendingAnswers } from '../src/bridge/v5-mux-pending.js';
import { extractNcmLinkInfo } from '../src/v5/ncm-library.js';
import { createConfigAndTokenGuard } from '../src/bridge/config-and-token-guard.js';
import { convKey, ignoredSender } from '../src/bridge/bootstrap-fs-and-lock.js';
import { sanitizeDisplayName } from '../src/memory-sqlite.js';

function chunk(name, data = Buffer.alloc(0)) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length);
    out.write(name, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4);
    return out;
}

function samplePng(width = 832, height = 1216) {
    const header = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 6, 0, 0, 0]);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    const scan = Buffer.alloc((4 * width + 1) * height);
    scan.set([0, 70, 80, 91, 254]);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
        chunk('tEXt', Buffer.from('Comment\0private words')), chunk('IDAT', deflateSync(scan)), chunk('IEND')]);
}

const sample = samplePng();
const image = { image: sample.toString('base64'), index: 0, seed: 17 };
const result = (images = [image]) => Response.json({ images }, { status: 201 });
const draw = (transport, overrides = {}) => renderNovelAI({
    settings: { ...novelDefaults, enabled: true, seed: 17, prefix: 'watercolor', negative: 'fog' },
    token: 'fake-test-token', prompt: 'autumn road', transport,
    signal: new AbortController().signal, current: () => true, ...overrides,
});

test('one PNG, explicit inputs only, no ancillary chunks or alpha payload', async () => {
    let request;
    const png = await draw(async (url, init) => {
        request = { url, ...init };
        return result();
    });
    assert.equal(request.url, 'https://image.novelai.net/ai/generate-image');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(new Headers(request.headers).get('accept'), 'application/json');
    assert.equal(new Headers(request.headers).get('authorization'), 'Bearer fake-test-token');
    const { input, parameters: p, action } = JSON.parse(request.body);
    assert.equal(input, 'watercolor, autumn road');
    assert.equal(action, 'generate');
    assert.equal(p.v4_prompt.caption.base_caption, input);
    assert.equal(p.v4_negative_prompt.caption.base_caption, 'fog');
    assert.equal(p.negative_prompt, 'fog');
    assert.deepEqual([p.width, p.height, p.n_samples, p.seed, p.image_format], [832, 1216, 1, 17, 'png']);
    assert.doesNotMatch(request.body, /fake-test|reference_image|qq:private/);
    assert.ok(!png.includes('private words'));
    assert.equal(png.toString('ascii', 37, 41), 'IDAT');
    const row = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    assert.deepEqual([...row.subarray(1, 5)], [70, 80, 91, 255]);
});

test('both model families, fixed seed zero and landscape overrides', async () => {
    for (const [model, version] of [['nai-diffusion-4-5-curated', 3], ['nai-diffusion-4-5-full', 3],
        ['nai-diffusion-5-curated', 4], ['nai-diffusion-5-full', 4]]) {
        let sent;
        await draw(async (_, init) => {
            sent = JSON.parse(init.body);
            return result([{ image: samplePng(1216, 832).toString('base64'), seed: 0, index: 0 }]);
        }, { settings: { ...novelDefaults, enabled: true, model, shape: 'landscape', seed: 0, steps: 25, scale: 5.5 } });
        assert.equal(sent.model, model);
        const p = sent.parameters;
        assert.deepEqual([p.width, p.height, p.params_version, p.seed, p.steps, p.scale], [1216, 832, version, 0, 25, 5.5]);
    }
});

test('no replay or error-body disclosure, including rate limits and ambiguous outcomes', async () => {
    for (const status of [301, 400, 401, 402, 403, 429, 500, 504, 0]) {
        let calls = 0;
        await assert.rejects(draw(async () => {
            calls++;
            if (!status) throw new Error('SECRET prompt');
            return new Response('SECRET key', { status });
        }), (err) => !/SECRET|fake-test-token|autumn road/.test(String(err)));
        assert.equal(calls, 1);
    }
});

test('reject mismatched, multiple, broken or oversized images and stale responses', async () => {
    const broken = Buffer.from(sample);
    broken[42] ^= 1;
    for (const value of [null, [], [image, image], [{ image: 'INVALID' }],
        [{ image: samplePng(1, 1).toString('base64') }], [{ image: broken.toString('base64') }]]) {
        await assert.rejects(draw(() => result(value)));
    }
    await assert.rejects(draw(() => new Response('{}', { headers: { 'content-length': '90000000' } })));
    let valid = true;
    await assert.rejects(draw(() => { valid = false; return result(); }, { current: () => valid }));
});

function tempState(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nai-offline-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}
function fakeVault() {
    let saved;
    return {
        getPassword: () => saved, setPassword: value => { saved = value; }, deleteCredential: () => { saved = null; },
    };
}
const fakeToken = 'test-credential-for-local-fixtures';
const update = (store, changes = {}) => store.save({ revision: store.read().revision,
    settings: { ...store.read().settings, enabled: true }, token: fakeToken, ...changes });

test('default off, keychain survives reload, form never reads a token, forgetting disables the channel', t => {
    const dir = tempState(t);
    const vault = fakeVault();
    const a = createNovelStore(dir, () => vault);
    assert.equal(a.read().settings.enabled, false);
    assert.throws(() => update(a, { token: '' }));
    const cfg = update(a);
    assert.equal(cfg.hasToken, true);
    assert.equal(cfg.settings.enabled, true);
    const b = createNovelStore(dir, () => vault);
    assert.equal(b.token(), fakeToken);
    assert.equal(JSON.stringify(b.read()).includes(fakeToken), false);
    assert.equal(fs.readFileSync(path.join(dir, 'novelai.json'), 'utf8').includes(fakeToken), false);
    const next = update(b, { token: '', settings: { ...cfg.settings, steps: 27, seed: 0 } });
    assert.equal(b.token(), fakeToken);
    assert.equal(next.settings.seed, 0);
    assert.throws(() => b.save({ revision: cfg.revision, settings: cfg.settings, forget: true }));
    assert.equal(b.token(), fakeToken);
    const removed = b.save({ revision: next.revision, settings: { ...next.settings, enabled: false }, forget: true });
    assert.equal(removed.hasToken, false);
    assert.equal(removed.settings.enabled, false);
    assert.ok(!vault.getPassword());
});

test('invalid values, token injection, untrusted endpoint and malformed data fail closed', t => {
    const dir = tempState(t);
    const vault = fakeVault();
    const store = createNovelStore(dir, () => vault);
    for (const item of [{ steps: 0 }, { seed: 2 ** 32 }, { dailyLimit: 0 }, { cooldown: -1 }, { scale: 'bad' },
        { model: 'arbitrary' }, { shape: 'other' }, { sampler: 'other' }, { prefix: 'a'.repeat(1001) },
        { enabled: 1 }, { apiBaseUrl: 'https://invalid.example' }]) {
        assert.throws(() => update(store, { settings: { ...novelDefaults, enabled: true, ...item } }));
    }
    assert.throws(() => update(store, { token: fakeToken + '\nextra' }));
    assert.ok(!vault.getPassword());
    fs.writeFileSync(path.join(dir, 'novelai.json'), '{');
    assert.throws(() => store.read());
});

test('vault failure never falls back to plaintext, failed disk commit restores the previous token', t => {
    const dir = tempState(t);
    const vault = fakeVault();
    const store = createNovelStore(dir, () => vault);
    const original = update(store);
    const broken = createNovelStore(dir, () => { throw Error('untrusted failure'); });
    assert.throws(() => update(broken), /凭据/);
    const readonly = createNovelStore(dir, () => vault, () => { throw Error('unavailable'); });
    assert.throws(() => update(readonly, { token: fakeToken + '-new' }));
    assert.equal(store.token(), fakeToken);
    assert.deepEqual(store.read(), original);
});

function conversation(t, initial = {}) {
    const dir = tempState(t);
    const vault = fakeVault();
    const store = createNovelStore(dir, () => vault);
    update(store, { settings: { ...novelDefaults, enabled: true, ...initial } });
    const sent = [], calls = [];
    const cfg = { ownerQQ: '7' };
    const deliveries = [];
    const media = {
        cfg, MAX_MEDIA_BYTES: 8 * 1024 * 1024, canonicalV2Key: k => k,
        isOwnerChatSessionKey: () => true, captureSendGuard: () => () => true,
        sendChainFor: () => Promise.resolve(), rememberSendChain() {},
        getBotForKey: () => ({ call: async (action, params) => {
            deliveries.push({ action, params });
            return { message_id: 555 };
        } }),
    };
    const session = { genImageSendTimes: new Map(), rememberSelfSentMessageId() {} };
    const budget = createImageBudget(media, session);
    let now = Date.UTC(2026, 0, 2, 5);
    const ports = {
        stateDir: dir, store, now: () => now, getCfg: () => cfg, getSelfUserId: () => '8',
        enabled: () => true, guard: createImagegenGuard(),
        preparePrivateImage: budget.preparePrivateImage,
        sendToQQ: async (key, msg, opts) => {
            if (opts.checkCurrentTarget()) sent.push({ key, msg });
            return true;
        },
        render: async options => { calls.push(options); return sample; },
    };
    function order(text = '/nai mist', id = '9') {
        return {
            id: '7', kind: 'private',
            prep: { isOwner: true, incomingChannel: 'qq', plainContent: text, key: 'qq:private:7' },
            event: { time: now / 1000, post_type: 'message', message_type: 'private',
                message: [{ type: 'text', data: { text } }], self_id: '8', user_id: '7', sender: { user_id: '7' }, message_id: id },
            ticket: { liveOneBot: true, replySource: { current: () => true } },
        };
    }
    return { ports, cfg, order, sent, calls, store, dir, deliveries, session, media, advance: sec => { now += sec * 1000; } };
}

test('owner order changes one frame only, charges one slot, /nai alone is local help', async t => {
    const { ports, order, sent, calls, store, dir, deliveries, session } = conversation(t);
    const { start } = createNovelOrders(ports);
    assert.equal(start(order('帮我发一张自拍')), null);
    await start(order('/nai', '6'));
    assert.equal(calls.length, 0);
    assert.match(sent.pop().msg, /\/nai/);
    await start(order('/nai 横 beside the lake'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].settings.shape, 'landscape');
    assert.equal(calls[0].prompt, 'beside the lake');
    assert.equal(store.read().settings.shape, 'portrait');
    assert.equal(sent.length, 0);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].action, 'send_private_msg');
    assert.equal(deliveries[0].params.user_id, 7);
    assert.equal(deliveries[0].params.message[0].data.file === 'base64://' + sample.toString('base64'), true);
    assert.equal(session.genImageSendTimes.get('qq:private:7').length, 1);
    for (const name of fs.readdirSync(dir)) {
        const content = fs.readFileSync(path.join(dir, name), 'utf8');
        assert.doesNotMatch(content, /beside the lake|qq:private|test-credential/);
    }
});

test('only live owner text qualifies, never admins, mixed segments, recalls, stale or synthetic messages', async t => {
    const { ports, order, calls, sent, cfg } = conversation(t);
    const { start } = createNovelOrders(ports);
    const variants = [
        o => { o.kind = 'group'; }, o => { o.event.post_type = 'message_sent'; },
        o => { o.ticket.recalled = true; }, o => { o.event.sender.user_id = '6'; },
        o => { o.event.user_id = '8'; }, o => { o.event.self_id = '6'; },
        o => { o.prep.key = 'qq:private:6'; }, o => { o.ticket.liveOneBot = false; },
        o => { o.event.time -= 3600; }, o => { o.ticket.replySource = null; },
        o => { o.ticket.replySource.current = () => false; },
        o => { o.event.message.push({ type: 'file' }); }, o => { o.event.message[0].data.text = 'hello'; },
        o => { o.prep.incomingChannel = 'wechat'; }, o => { o.prep.isOwner = false; },
    ];
    for (const change of variants) {
        const input = order();
        change(input);
        await start(input);
    }
    cfg.ownerQQ = '6';
    await start(order());
    assert.equal(calls.length, 0);
    assert.equal(sent.length, 0);
});

test('no provider call when either the host guard or QQ image budget refuses', async t => {
    const { ports, order, calls, advance, media } = conversation(t);
    const { start } = createNovelOrders(ports);
    ports.guard.reserve = () => ({ allowed: false });
    await start(order());
    advance(30);
    ports.guard = createImagegenGuard();
    media.captureSendGuard = () => () => { throw Error('paused'); };
    await start(order('/nai two', '10'));
    assert.equal(calls.length, 0);
});

test('cooldown and daily charges survive reload and an uncertain failure, Beijing midnight resets the count', async t => {
    const { ports, order, sent, advance } = conversation(t, { dailyLimit: 2 });
    let count = 0;
    ports.render = async () => { count++; throw Error('PRIVATE failure'); };
    const replay = order();
    await createNovelOrders(ports).start(replay);
    advance(5);
    await createNovelOrders(ports).start(order('/nai two', '10'));
    advance(16);
    await createNovelOrders(ports).start(replay);
    assert.equal(count, 1);
    await createNovelOrders(ports).start(order('/nai third', '11'));
    advance(31);
    await createNovelOrders(ports).start(order('/nai fourth', '12'));
    assert.equal(count, 2);
    advance(11 * 3600);
    await createNovelOrders(ports).start(order('/nai fifth', '13'));
    assert.equal(count, 3);
    assert.doesNotMatch(JSON.stringify(sent), /PRIVATE|mist/);
});

test('pending requests never send a late result after recall, account change, switch-off or reconfiguration', async t => {
    for (const reason of ['recall', 'account', 'off', 'config']) {
        const { ports, order, cfg, deliveries, store, advance } = conversation(t);
        let release, calls = 0;
        ports.render = () => { calls++; return new Promise(resolve => { release = resolve; }); };
        const channel = createNovelOrders(ports);
        const first = channel.start(order());
        await new Promise(resolve => setImmediate(resolve));
        advance(20);
        await channel.start(order('/nai another', '10'));
        assert.equal(calls, 1);
        if (reason === 'recall') channel.recall('qq:private:7', '9');
        if (reason === 'account') cfg.ownerQQ = '6';
        if (reason === 'off') ports.enabled = () => false;
        if (reason === 'config') update(store, { settings: { ...store.read().settings, steps: 25 } });
        release(sample);
        await first;
        assert.equal(deliveries.length, 0);
    }
});

function ownerInbox(t, { enabled = true } = {}) {
    const dir = tempState(t);
    const store = createNovelStore(dir, () => fakeVault());
    if (enabled) update(store);
    const cfg = { ownerQQ: 73001, socialV2: {} };
    const bot = { _connectionEpoch: 1, getActivePeerIdentity: () => ({ peerId: 'p', selfId: 70002 }),
        isEventPeerMatched: peer => peer.peerId === 'p' };
    const { allowed, matchesPlatformScopedList, extractMediaFromSegments } = createConfigAndTokenGuard({});
    const sent = [], pending = new Map(), answers = [], observed = [], rooms = [], requests = [];
    const { handlePendingAnswer } = createPendingAnswers({
        pending, log() {}, getApi: () => ({ respond: async data => { answers.push(data.outcome.value.answers); } }),
    });
    const intake = createIncomingCommandAndChatHandler({
        STATE_DIR: dir, getCfg: () => cfg, getCurrentMode: () => 'reserved2', getSelfUserId: () => 70002,
        getState: () => ({}), getApi: () => ({}), getSocial: () => ({}),
        getBot: () => bot, convKey, ignoredSender, matchesPlatformScopedList, extractMediaFromSegments,
        modeAllowed: (_, kind, id, cfg, mode, platform) => allowed(kind, id, cfg, platform),
        isSessionAllowedInCurrentMode: () => true, readRoleState: () => ({}), sanitizeDisplayName,
        sessionTransportMap: new Map(), qqEntityIds: { friends: new Set() }, pending, handlePendingAnswer, MAX_MEDIA_COUNT: 6,
        extensionManager: {
            runCommand: async text => { observed.push(text); return { handled: true }; },
        },
        ncmTogether: {
            resolveLinkFromText: async text => extractNcmLinkInfo(text),
            createOrJoinRoom: async ({ input }) => { rooms.push(input); return { ok: false }; },
        },
        imagegenGuard: { reserve() { requests.push('reserve'); return { allowed: false }; } },
        isGroupMutedNow: () => false, getSocialV2: () => ({ paused: false }), log() {}, appendActivity() {},
        sendToQQ: async (key, msg) => { sent.push([key, msg]); return true; }, v2ToolEnabled: () => true,
    });
    let id = 901;
    const receive = async (text, changes = {}) => {
        await intake.handleIncoming('private', 73001, { post_type: 'message', message_type: 'private',
            time: Math.floor(Date.now() / 1000), user_id: 73001, self_id: 70002, message_id: ++id,
            _peer: { peerId: 'p' }, sub_type: 'friend', message: [{ type: 'text', data: { text } }], ...changes,
        }, cfg, { liveOneBot: true });
        await new Promise(resolve => setImmediate(resolve));
    };
    return { receive, sent, pending, answers, observed, rooms, requests, store };
}

test('actual dispatch consumes owner /nai help without waking a model or opening the keychain', async t => {
    const { receive, sent, observed, requests } = ownerInbox(t);
    await receive('/nai');
    assert.equal(sent[0]?.[0], 'qq:private:73001');
    assert.match(sent[0][1], /\/nai/);
    assert.deepEqual(observed, []);
    assert.deepEqual(requests, []);
});

test('owner /nai stays private even before setup and after disabling, similar commands still work', async t => {
    const { receive, store, sent, observed, requests } = ownerInbox(t, { enabled: false });
    await receive('/NAI\nfirst private drawing');
    update(store);
    update(store, { settings: { ...novelDefaults } });
    await receive('/nai second private drawing');
    await receive('/nail');
    assert.deepEqual(observed, ['/nail']);
    assert.equal(sent.length, 2);
    for (const [key, reply] of sent) {
        assert.equal(key, 'qq:private:73001');
        assert.match(reply, /未开启|已关闭/);
        assert.doesNotMatch(reply, /private drawing/);
    }
    assert.deepEqual(requests, []);
});

test('an owner order never answers a pending question or spends; the next real answer still works', async t => {
    const { receive, pending, answers, sent, requests } = ownerInbox(t);
    const question = { kind: 'question', questions: [{ id: 'q1' }] };
    pending.set('qq:private:73001', question);
    await receive('/nai private drawing');
    assert.deepEqual(answers, []);
    assert.equal(pending.get('qq:private:73001'), question);
    assert.deepEqual(requests, []);
    assert.match(sent[0]?.[1], /待答|待处理/);
    assert.doesNotMatch(sent[0][1], /private drawing/);
    await receive('blue');
    assert.deepEqual(answers, [[{ id: 'q1', selected: [], custom: 'blue' }]]);
    assert.equal(pending.size, 0);
});

test('an invitation inside /nai never joins a room, ordinary invitations retain their behavior', async t => {
    const { receive, rooms, requests, observed } = ownerInbox(t);
    const link = 'https://music.163.com/a?roomId=fictional';
    await receive('/nai poster ' + link);
    assert.deepEqual(rooms, []);
    assert.deepEqual(observed, []);
    assert.equal(requests.length, 1);
    await receive('/other ' + link);
    assert.deepEqual(rooms, ['/other ' + link]);
    assert.deepEqual(observed, ['/other ' + link]);
});

test('console settings route requires local authenticated admin and rejects agents before reading a body', async t => {
    const dir = tempState(t);
    // The console router initializes a runtime when imported. Never initialize the user's runtime.
    const previous = process.env.QQ_CAT_DATA_DIR;
    process.env.QQ_CAT_DATA_DIR = path.join(dir, 'isolated');
    t.after(() => {
        if (previous === undefined) delete process.env.QQ_CAT_DATA_DIR;
        else process.env.QQ_CAT_DATA_DIR = previous;
    });
    const { createBridgeRouter } = await import('../src/routes/index.js');
    const { buildMcpConsoleHtml, normalizeBridgeProxyPath } = await import('../src/mcp-console-app.js');
    assert.equal(normalizeBridgeProxyPath('/api/novelai/config').ok, false);
    assert.equal(normalizeBridgeProxyPath('api/status').ok, true);
    assert.doesNotMatch(buildMcpConsoleHtml(), /naiToken|\/api\/novelai\/config/);
    const router = createBridgeRouter({ STATE_DIR: dir, ROOT: dir, getCfg: () => ({}), enableFullBridgeRoutes: true });
    async function config({ auth = true, local = true, headers = {}, method = 'GET', body } = {}) {
        let result;
        const handled = await router({ method, headers }, {}, new URL('http://localhost/api/novelai/config'), {
            consoleAuthenticated: auth, isLoopback: local, readBody: async () => body(),
            sendJson: (data, code = 200) => { result = { code, data }; },
        });
        assert.equal(handled, true);
        return result;
    }
    let reads = 0;
    for (const denied of [{ local: false }, { auth: false }, { headers: { 'x-agent-call': '1' } },
        { headers: { 'x-agent-token': 'test' } }]) {
        assert.equal((await config({ method: 'POST', body: () => { reads++; }, ...denied })).code, 403);
    }
    assert.equal(reads, 0);
    const start = (await config()).data;
    assert.equal(start.settings.enabled, false);
    const settings = { ...start.settings, shape: 'square', rescale: 0.29 };
    const save = () => config({ method: 'POST', body: () => ({ settings, revision: start.revision }) });
    assert.equal((await save()).code, 200);
    assert.equal((await save()).code, 400);
    assert.deepEqual((await config()).data.settings, settings);
    assert.equal((await config({ method: 'DELETE' })).code, 405);
});

test('custom lighting recipe keeps all three prompt parts in order and accepts a long independent negative prompt', async t => {
    const { store } = conversation(t);
    const settings = { ...store.read().settings, model: 'nai-diffusion-5-full', prefix: 'dusk',
        suffix: 'rim light', negative: 'blurry, '.repeat(160).trim(), sampler: 'k_dpmpp_2m',
        schedule: 'exponential', rescale: 0.2, steps: 28, scale: 6 };
    update(store, { settings });
    let request;
    await draw(async (_, init) => {
        request = JSON.parse(init.body);
        return result();
    }, { settings: store.read().settings });
    assert.equal(request.input, 'dusk, autumn road, rim light');
    const p = request.parameters;
    assert.equal(p.negative_prompt, settings.negative);
    assert.deepEqual([p.sampler, p.noise_schedule, p.qualityToggle, p.ucPreset], ['k_dpmpp_2m', 'exponential', false, 3]);
    assert.deepEqual(p.v4_prompt.caption.char_captions, []);
    assert.equal(p.v4_prompt.use_coords, false);
    assert.throws(() => update(store, { settings: { ...settings, schedule: 'unknown' } }));
});

test('an explicit raw order skips positive decorations for this turn, leaving negatives and preferences alone', async t => {
    const { ports, calls, store, order } = conversation(t, { prefix: 'paint', suffix: 'film', negative: 'fog' });
    await createNovelOrders(ports).start(order('/nai 方 原样 skyline'));
    assert.equal(calls[0].prompt, 'skyline');
    const { prefix, suffix, negative, shape } = calls[0].settings;
    assert.deepEqual([prefix, suffix, negative, shape], ['', '', 'fog', 'square']);
    assert.equal(store.read().settings.prefix, 'paint');
});

test('no image leaves the queue when approval is revoked between rendering and delivery', async t => {
    const { ports, media, order, deliveries } = conversation(t);
    let release;
    media.sendChainFor = () => new Promise(resolve => { release = resolve; });
    const first = createNovelOrders(ports).start(order());
    await new Promise(resolve => setImmediate(resolve));
    ports.guard = createImagegenGuard({ getConfig: () => ({ whitelistEnabled: true, ownerExempt: false, allowPrivate: [] }) });
    release();
    await first;
    assert.equal(deliveries.length, 0);
});

test('disabled channel consumes only owner orders, broken counters never spend', async t => {
    const { ports, dir, store, order, calls, sent } = conversation(t);
    const { start } = createNovelOrders(ports);
    update(store, { settings: { ...novelDefaults } });
    assert.equal(start(order('普通聊天')), null);
    const elsewhere = order();
    elsewhere.kind = 'group';
    assert.equal(start(elsewhere), null);
    await start(order('/nai mist', '8'));
    assert.match(sent[0]?.msg, /未开启|已关闭/);
    update(store);
    fs.writeFileSync(path.join(dir, 'novelai-usage.json'), 'null');
    await start(order());
    assert.equal(calls.length, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'novelai-usage.json'), 'utf8'), 'null');
});

test('a failed QQ delivery releases the chat slot but does not refund a dispatched request', async t => {
    const { ports, media, calls, order, advance, session } = conversation(t, { dailyLimit: 1 });
    ports.guard = createImagegenGuard({ getConfig: () => ({ ownerExempt: false, globalDailyLimit: 1 }) });
    let attempts = 0;
    media.getBotForKey = () => ({ call: async () => { attempts++; throw Error('delivery uncertain'); } });
    ports.preparePrivateImage = createImageBudget(media, session).preparePrivateImage;
    const { start } = createNovelOrders(ports);
    await start(order());
    assert.equal(ports.guard.getStats().globalUsedToday, 0);
    assert.equal(attempts, 1);
    advance(20);
    await start(order('/nai second', '10'));
    assert.equal(calls.length, 1);
});
