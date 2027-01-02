import test from 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-review-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
const blocked = () => {
  throw Error('Unexpected fetch in offline test');
};
const originalFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = originalFetch;
});
const src = (name) => import('../src/' + name + '.js');
const folder = (name) => fs.mkdtempSync(path.join(root, name + '-'));
const write = (dir, file, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
const yes = () => true;
const noop = () => {};
test('pause retains scoped memories across restart but revoke clears them', async () => {
  const { createOwnerRuntime, ownerSettings, approvedGroupMemories } = await src('v5/owner-control');
  const dir = folder('owner'),
    out = [];
  const host = {
    owner: () => '11111',
    bot: () => '22222',
    allowed: yes,
    current: yes,
    role: () => 'cat',
    groups: async () => [],
    member: async () => true,
    deliver: async (_, line) => String(out.push(line)),
  };
  const receive = createOwnerRuntime(dir, host);
  const grant = {
    id: '33333',
    name: '项目群',
    mode: 'both',
    paused: false,
    recent: true,
    history: true,
    memory: true,
    replies: true,
    send: true,
    share: true,
  };
  const saved = () => read(dir, 'owner-control.json').memories.length;
  const visible = () => approvedGroupMemories(dir, 'qq:group:33333', host.bot(), 'cat').length;
  let { policy } = await ownerSettings(dir);
  const set = async (paused) => {
    const updated = await ownerSettings(dir, { policy: { ...policy, enabled: true, groups: [{ ...grant, paused }] } });
    policy = updated.policy;
  };
  await set(false);
  const event = {
    platform: 'qq',
    kind: 'private',
    botId: host.bot(),
    senderId: host.owner(),
    sessionKey: 'qq:private:' + host.owner(),
  };
  await receive({ ...event, messageId: '1', text: '记住，项目群周五开会，只在这个群生效' });
  const confirm = out.at(-1)?.match(/确认记忆 [a-f0-9]{16}/)?.[0];
  assert.ok(confirm, 'Draft not created');
  await receive({ ...event, messageId: '2', text: confirm });
  const disk = [saved()],
    recall = [visible()];
  assert.equal(disk[0], 1);
  assert.equal(recall[0], 1);
  await set(true);
  disk.push(saved());
  createOwnerRuntime(dir, host);
  policy = (await ownerSettings(dir)).policy;
  assert.equal(policy.groups[0].paused, true);
  recall.push(visible());
  await set(false);
  disk.push(saved());
  recall.push(visible());
  assert.deepEqual(disk, [1, 1, 1]);
  assert.deepEqual(recall, [1, 0, 1]);
  await ownerSettings(dir, { policy: { ...policy, groups: [] } });
  assert.equal(saved(), 0);
});

test('startup recovers persisted due reminders without replay', async () => {
  const { createReminderStore } = await src('reminders');
  const { runStartupRecoveryAudit } = await src('startup-recovery');
  const dir = folder('reminders');
  const options = { filePath: path.join(dir, 'reminders.json') };
  const db = createReminderStore(options);
  const bj = (day, time) => Date.parse('2027-01-' + day + 'T' + time + ':00+08:00');
  for (const day of ['03', '05', '06']) {
    const r = db.add({
      key: 'qq:private:11111',
      scheduleType: 'once',
      time: '09:00',
      date: '2027-01-' + day,
      message: '离线测试',
      nowMs: bj('02', '08:00'),
    });
    assert.equal(r.ok, true, r.error);
  }
  const restored = createReminderStore(options);
  assert.equal(restored.list().length, 3);
  const nowMs = bj('05', '09:30');
  const audit = runStartupRecoveryAudit({ reminderStore: restored, nowMs });
  const pending = audit.recoveredMissedReminders.length,
    expired = audit.expiredStaleRemindersCount;
  const active = restored.list().filter((r) => r.enabled).length;
  assert.deepEqual([pending, expired, active], [1, 1, 2]);
  assert.equal(restored.list().find((x) => x.date === '2027-01-06').enabled, true);
  const due = restored.claimDue(nowMs);
  assert.equal(due.length, 1);
  assert.equal(due[0].date, '2027-01-05');
  assert.equal(restored.claimDue(nowMs).length, 0);
  restored.releaseDue(due[0]._claim);
  const retry = restored.claimDue(nowMs);
  assert.equal(retry.length, 1);
  assert.equal(restored.ackDue(retry[0]._claim, nowMs).ok, true);
  const reboot = createReminderStore(options);
  assert.equal(runStartupRecoveryAudit({ reminderStore: reboot, nowMs }).recoveredMissedReminders.length, 0);
  assert.equal(reboot.claimDue(nowMs).length, 0);
});

async function runner(overrides) {
  const { createRemoteTaskRunner } = await src('remote-task-runner');
  const dir = folder('remote');
  return createRemoteTaskRunner({
    ROOT: dir,
    workspaceDir: dir,
    stateDir: dir,
    homeDir: dir,
    getCfg: () => ({
      ownerQQ: '11111',
      agy: { backendMode: 'client-ls' },
      remoteTask: { enabled: true, model: 'pro', streamFirstBubble: true },
    }),
    sendToQQ: async () => true,
    createStandbyCascadeFn: async () => null,
    fetchImpl: blocked,
    ...overrides,
  });
}
const taskOptions = { originKey: 'qq:private:11111', userId: '11111', taskText: '离线测试' };
test('remote completion depends on confirmed result delivery', async () => {
  const scenario = async (streaming, success) => {
    const calls = [],
      notifications = [];
    let acknowledgement = 0;
    const exec = await runner({
      sendToQQ: async (_, line) => {
        if (!line.includes('第一段内容') && !line.includes('第二段内容')) {
          acknowledgement++;
          return true;
        }
        calls.push(line);
        return typeof success === 'function' ? success(calls.length) : success;
      },
      executeClientLsTurnFn: async ({ onTextDelta }) => {
        if (streaming) onTextDelta('第一段内容||', '第一段内容||');
        return { response: streaming ? '第一段内容||第二段内容' : '第二段内容', conversationId: 'remote-result' };
      },
      onTaskResultDelivered: (t, summary) => notifications.push(summary),
    });
    const task = exec.dispatchTask(taskOptions);
    await task.promise;
    assert.equal(acknowledgement, 1);
    assert.equal(task.status, 'completed');
    return { calls, notifications, state: task.deliveryStatus };
  };
  const split = await scenario(true, false);
  assert.equal(split.notifications.length, 0);
  assert.equal(split.state, 'failed');
  assert.match(split.calls.at(-1), /第一段内容[\s\S]*第二段内容/);
  const whole = await scenario(false, false);
  assert.equal(whole.notifications.length, 0);
  const success = await scenario(true, true);
  assert.deepEqual(success.calls, ['第一段内容', '第二段内容']);
  assert.equal(success.notifications.length, 1);
  assert.equal(success.state, 'delivered');
  const retry = await scenario(true, (n) => n === 2);
  assert.deepEqual(retry.calls, ['第一段内容', '第一段内容\n\n第二段内容']);
  assert.equal(retry.state, 'delivered');
  const partial = await scenario(true, (n) => n === 1);
  assert.equal(partial.state, 'partial');
  assert.match(partial.notifications[0], /第一段内容/);
  assert.doesNotMatch(partial.notifications[0], /第二段内容/);
  const ambiguous = await scenario(true, () => {
    throw new Error('mock transport error');
  });
  assert.equal(ambiguous.calls.length, 1);
  assert.equal(ambiguous.notifications.length, 0);
  assert.equal(ambiguous.state, 'unknown');
});

test('cleanup protects live bindings and running remote tasks', async () => {
  const { assembleConsoleRoutes } = await src('bridge/v5-console-context');
  const { resolveSystemPorts } = await src('v5/routes-usage-and-system-services');
  const { buildAgyLiveStatusSnapshot } = await src('agy/live-status-helper');
  const { cleanupArchivedCatConversations } = await src('client-ls-maintenance');
  const a = '12345678-1234-4321-9234-111111111111',
    b = '12345678-1234-4321-9234-222222222222';
  const released = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const tasks = await runner({
    executeClientLsTurnFn: async (p) => {
      entered.resolve({ id: p.conversationId, register: p.registerSandbox });
      await released.promise;
      return { response: '离线结束', conversationId: b };
    },
  });
  const task = tasks.dispatchTask({ ...taskOptions, reuseTarget: { conversationId: b } });
  const start = await Promise.race([entered.promise, task.promise.then(() => null)]);
  try {
    assert.equal(start?.id, b);
    assert.equal(task.status, 'running');
    const state = { sessionId: 'localSession', conversationId: a, running: true, queue: [], updatedAt: Date.now() };
    const client = {
      _sessions: new Map([['localSession', state]]),
      _resolveSessionKey: () => taskOptions.originKey,
      backendMode: 'client-ls',
      getCircuitStatus: () => ({ open: false }),
      externalApi: {},
      getFallbackExternalBackend: () => '',
      _getQuotaSnapshotForModel: () => null,
      _isQuotaThresholdTriggered: () => false,
      getQuotaThresholdPercent: () => 0,
      _effectiveTotalSlotCap: () => 2,
      _maxBackgroundSlots: () => 1,
      _globalSlotWaiters: [],
      _warmPool: new Map(),
    };
    const api = { getLiveStatus: () => buildAgyLiveStatusSnapshot(client, false) };
    const ctx = assembleConsoleRoutes(
      { getApi: () => api, createBridgeRouter: (c) => c, remoteTaskRunner: tasks },
      {},
      () => null,
    );
    assert.equal(ctx.api.getLiveStatus().sessions[0].conversationId, a);
    assert.equal(ctx.remoteTaskRunner, tasks);
    const normal = resolveSystemPorts(ctx).collectLiveActiveConvIds();
    const withGetter = resolveSystemPorts({ getApi: () => api, remoteTaskRunner: tasks }).collectLiveActiveConvIds();
    const simulate = async (activeIds, diskIds = [], runState = 'RUN_STATE_IDLE', archived = true) => {
      const dir = folder('archive');
      write(dir, 'client-ls-registry.json', { conversationIds: [a, b] });
      write(dir, 'agy-sessions.json', { sessions: diskIds.map((conversationId) => ({ conversationId })) });
      const requests = [];
      const out = await cleanupArchivedCatConversations({
        stateDir: dir,
        activeIds,
        endpoint: { address: 'offline.invalid' },
        maxAgeMs: 0,
        fetchImpl: blocked,
        callClientLsRpc: async (_, method, payload) => {
          if (method.endsWith('/GetConversation'))
            return {
              conversation: { conversationId: payload.conversationId, annotations: { archived, tags: ['qq-cat'] } },
              state: { runState },
            };
          assert.ok(method.endsWith('/DeleteCascadeTrajectory'));
          requests.push(payload.cascadeId);
          return {};
        },
      });
      assert.equal(out.ok, true);
      assert.equal(out.deleted, requests.length);
      return requests.length;
    };
    const limited = await simulate(normal),
      diskProtected = await simulate(normal, [a, b]);
    const activeProtected = await simulate([a, b]),
      busy = await simulate(normal, [], 'RUN_STATE_RUNNING');
    const notArchived = await simulate(normal, [], 'RUN_STATE_IDLE', false);
    assert.ok(normal.includes(a) && normal.includes(b));
    assert.ok(withGetter.includes(a) && withGetter.includes(b));
    assert.deepEqual([limited, diskProtected, activeProtected, busy, notArchived], [0, 0, 0, 0, 0]);
    assert.equal(await simulate([]), 2);
  } finally {
    released.resolve();
    await task.promise;
  }
});

test('verified group mention and quote corrections reach SQLite', async () => {
  const { createSqliteMemoryEngine } = await src('memory-sqlite');
  const { createWakeInbox, recordWakeMessage } = await src('bridge/v5-wake-inbox');
  const { parseIncomingMessageSegments } = await src('bridge/v5-incoming-segments');
  const dir = folder('sqlite'),
    mem = createSqliteMemoryEngine({ stateDir: dir });
  const st = { recentMessages: [], unread: [] },
    key = 'qq:group:33333',
    selfId = '22222';
  const services = {
    getSocialV2State: () => st,
    cfg: { socialV2: { memoryV2: { enabled: true } } },
    seenMessageIds: new Set(),
    MAX_SEEN_MESSAGE_IDS: 400,
    rememberSeenForwardIds: () => [],
    checkOwnerChat: () => false,
    saveSocialV2State: noop,
    sqliteMemory: {
      recordEventAsync: async (e) => {
        await mem.recordEventAsync(e);
      },
    },
  };
  const prepare = createWakeInbox(services);
  try {
    async function send(head, text, id) {
      const parts = [head, { type: 'text', data: { text } }];
      const parsed = await parseIncomingMessageSegments(parts, {
        selfId,
        resolveAtName: () => '猫猫',
        resolveReply: () => ({ userId: selfId, sender: '猫猫', text: '前一条' }),
      });
      const atSelf = parts.some((seg) => seg.type === 'at' && String(seg.data.qq) === selfId);
      let pending;
      const entry = prepare(
        key,
        '群友',
        parsed.textContent,
        parsed.plainContent,
        parsed.quoteTargetIsSelf,
        false,
        id,
        [],
        '44444',
        [],
        Date.now(),
        false,
        parsed.quotedMessageId,
        {
          atSelf,
          waitForMemory: (w) => {
            pending = w;
          },
        },
      );
      const msg = recordWakeMessage(services, () => ({}), noop, entry.plainContent || entry.textContent, entry);
      await pending;
      return { atSelf: !!msg.atSelf, quote: parsed.quoteTargetIsSelf };
    }
    const at = await send({ type: 'at', data: { qq: selfId } }, '你记错了，我们群周五开会', '101');
    const reply = await send({ type: 'reply', data: { id: '88' } }, '你记错了，我们群周六聚餐', '102');
    const recall = mem.recall({ scope: key, ownerUid: '44444', query: '我们群 周五 开会 周六 聚餐', includeDm: false });
    const db = new DatabaseSync(mem.dbPath, { readOnly: true });
    let raw, facts;
    try {
      raw = db.prepare('SELECT count(*) AS n FROM raw_events WHERE scope=?').get(key).n;
      facts = db.prepare('SELECT content FROM memory_facts WHERE scope=?').all(key);
    } finally {
      db.close();
    }
    const hits = (rows) => ['周五开会', '周六聚餐'].map((t) => rows.some((f) => f.content.includes(t)));
    assert.ok(at.atSelf && !at.quote && reply.quote);
    assert.equal(raw, 2);
    assert.deepEqual(hits(facts), [true, true]);
    assert.deepEqual(hits(recall), [true, true]);
    await send({ type: 'at', data: { qq: 'all' } }, '你记错了，我们群周日团建', '103');
    assert.ok(!mem.recall({ scope: key, query: '周日团建' }).some((f) => f.content.includes('周日团建')));
  } finally {
    mem.close();
  }
});

test('exact message ID outranks local sequence across all sources', async () => {
  const { createMediaPipeline } = await src('bridge/media-pipeline');
  const { resolveMessageImages } = await src('v5/inspect-contracts');
  const a = { messageId: '901', seq: 42, media: [{ kind: 'image', file: 'A.png' }] };
  const b = { messageId: '42', seq: 43, media: [{ kind: 'image', file: 'B.png' }] };
  const find = async (recentMessages, unread = []) => {
    const pipeline = createMediaPipeline({
      getCurrentMode: () => 'reserved2',
      getMessageMediaStore: () => new Map(),
      getSocialV2State: () => ({ recentMessages, unread }),
    });
    const imgs = await resolveMessageImages(pipeline, 'qq:group:33333', 'group', 33333, '42');
    return imgs[0]?.file;
  };
  const collision = await find([a, b]),
    reverse = await find([b, a]),
    split = await find([a], [b]),
    noCollision = await find([b]);
  assert.deepEqual([collision, reverse, split, noCollision], Array(4).fill('B.png'));
  const cached = createMediaPipeline({
    getCurrentMode: () => 'reserved2',
    getMessageMediaStore: () => new Map([['qq:group:33333', new Map([['42', b.media]])]]),
    getSocialV2State: () => ({ recentMessages: [a] }),
  });
  assert.equal(cached.findMessageMedia('qq:group:33333', '42')[0].file, 'B.png');
});

// Fixed, synthetic 1-pixel PNG. No generation service is contacted.
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0xd, 0xa, 0x1a, 0xa, 0x0, 0x0, 0x0, 0xd,
  0x49, 0x48, 0x44, 0x52, 0x0, 0x0, 0x0, 0x1, 0x0, 0x0, 0x0, 0x1,
  0x8, 0x4, 0x0, 0x0, 0x0, 0xb5, 0x1c, 0xc, 0x2, 0x0, 0x0, 0x0,
  0xb, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64, 0xf8, 0xf, 0x0,
  0x1, 0x5, 0x1, 0x1, 0x27, 0x18, 0xe3, 0x66, 0x0, 0x0, 0x0, 0x0,
  0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]).toString('base64');
const responseImage = () => Response.json({ data: [{ b64_json: png }] });
test('required image edits never become text generation', async () => {
  const { postSocialV2CodexGenerateImage } = await src('v5/image-generation');
  const { normalizeStudioConfig } = await src('ref-image-lib');
  const run = async (status, n = 1, missing = false) => {
    const attempts = [];
    let sent = 0,
      reply,
      err;
    const cfg = normalizeStudioConfig({
      provider: 'openai-compat',
      apiBaseUrl: 'http://127.0.0.1:1/v1',
      apiKey: randomUUID(),
    });
    globalThis.fetch = async (url, opts) => {
      const endpoint = new URL(url).pathname.split('/').at(-1);
      const images =
        opts.body instanceof FormData
          ? opts.body.getAll('image').length + opts.body.getAll('image[]').length
          : Number('image' in JSON.parse(opts.body));
      attempts.push({ endpoint, images });
      if (endpoint === 'edits' && attempts.length === 1 && status !== 200)
        return Response.json({ error: { message: n === 2 ? 'missing image[]' : 'unsupported' } }, { status });
      return responseImage();
    };
    const ctx = {
      ROOT: folder('images'),
      cfg: {},
      currentMode: 'reserved2',
      agentTokenOk: yes,
      v2SessionAllowed: yes,
      v2ToolEnabled: yes,
      modeAllowed: yes,
      shouldBlockSilentReply: () => false,
      refImageStore: { getStudioConfig: () => cfg },
      findMessageMedia: (_, ref) => (missing && ref === '43' ? [] : [{ kind: 'image', file: ref + '.png' }]),
      fetchMediaData: async () => [{ data: png, mimeType: 'image/png' }],
      sendGeneratedImageV2: async (_, file) => {
        assert.ok(fs.existsSync(file));
        sent++;
        return { messageId: 'test' };
      },
      appendActivity: noop,
      log: noop,
    };
    try {
      await postSocialV2CodexGenerateImage({
        ctx,
        req: { headers: { 'x-agent-token': 'test-only' } },
        readBody: async () => ({
          key: 'qq:private:11111',
          prompt: '只修改原图中的背景',
          disableAutoRef: true,
          referenceMessageIds: n === 1 ? ['42'] : ['42', '43'],
        }),
        sendJson: (o) => {
          reply = o;
          err = o.error;
        },
      });
    } finally {
      globalThis.fetch = blocked;
    }
    if (!missing) assert.ok(attempts.length, err);
    return { status, attempts, sent, ok: reply.ok, reported: reply.referenceCount };
  };
  const outcomes = [];
  for (const code of [404, 405, 501, 403, 200]) outcomes.push(await run(code));
  const twoImages = await run(422, 2);
  const oneMissing = await run(200, 2, true);
  for (const r of [...outcomes.slice(0, 4), twoImages, oneMissing]) {
    assert.equal(r.sent, 0);
    assert.equal(r.ok, false);
    assert.ok(r.attempts.length <= 1);
  }
  assert.equal(oneMissing.attempts.length, 0);
  assert.ok(outcomes[4].ok && outcomes[4].sent === 1 && outcomes[4].reported === 1);
});

test('empty API base uses the default only on opted-in transient fallback', async () => {
  const { runStudioChain } = await src('v5/studio-fallback');
  const { normalizeStudioConfig, generateImageViaOpenAiCompat } = await src('ref-image-lib');
  async function chain(url, code) {
    const cfg = normalizeStudioConfig({
      provider: 'codex',
      fallbackApi: true,
      apiBaseUrl: url,
      apiKey: randomUUID(),
    });
    const attempts = [];
    try {
      await runStudioChain(cfg, async (type) => {
        attempts.push(type);
        if (type === 'codex') throw Error('mock ' + code);
        return { success: true };
      });
    } catch (e) {
      assert.equal(e.message, 'mock ' + code);
    }
    return attempts;
  }
  let direct;
  await generateImageViaOpenAiCompat({
    baseUrl: '',
    apiKey: randomUUID(),
    prompt: '测试',
    outputDir: folder('direct'),
    fetchImpl: async (u) => {
      direct = u;
      return responseImage();
    },
  });
  const blank = await chain('', 503),
    filled = await chain('https://example.invalid/v1', 503);
  const denied = await chain('https://example.invalid/v1', 403);
  assert.equal(direct, 'https://api.openai.com/v1/images/generations');
  assert.deepEqual(blank, ['codex', 'openai-compat']);
  assert.deepEqual(filled, blank);
  assert.deepEqual(denied, ['codex']);
});

test('clear cooldown preserves hourly and daily quotas', async () => {
  const { createImageBudget } = await src('bridge/v5-media-images');
  const { createRefImageStore } = await src('ref-image-lib');
  const { createConsoleOpsHubRoutes } = await src('routes/console-ops-hub');
  const store = createRefImageStore({ rootDir: folder('quota') });
  store.updateStudioConfig({
    imagegenGuard: { sessionCooldownSec: 180, sessionHourlyLimit: 2, globalDailyLimit: 4, ownerExempt: false },
  });
  const sessionKey = 'qq:group:33333';
  const options = { sessionKey, callerUserId: '44444', isOwner: false };
  const guard = store.imagegenGuard;
  assert.ok(guard.reserve(options).allowed);
  const times = new Map([[sessionKey, [Date.now()]]]);
  const mediaBudget = createImageBudget(
    { cfg: {}, refImageStore: store, canonicalV2Key: (k) => k },
    { genImageSendTimes: times },
  );
  const route = createConsoleOpsHubRoutes({ mediaBudget });
  async function call(method, suffix) {
    let reply;
    await route({ method, headers: {} }, null, new URL('http://example.invalid/api/ops/' + suffix), {
      readBody: async () => ({ scope: 'all' }),
      sendJson: (o) => {
        reply = o;
      },
    });
    return reply;
  }
  const snapshot = await call('GET', 'active-turns-and-quotas');
  const before = guard.check(options).code;
  const reset = await call('POST', 'quotas/reset');
  const after = guard.check(options).code;
  const countAfter = (await call('GET', 'active-turns-and-quotas')).quotas.image.usedMinute;
  assert.equal(before, 'session_cooldown');
  assert.equal(snapshot.quotas.imagegenGuard?.cooldownSec, 180);
  assert.ok(reset.ok && reset.clearedImage === 1 && countAfter === 0);
  assert.ok(after === 'ok' && guard.check(options).allowed);
  assert.equal(guard.getStats().globalUsedToday, 1);
  assert.ok(guard.reserve(options).allowed);
  await call('POST', 'quotas/reset');
  assert.equal(guard.check(options).code, 'session_hourly_limit');
  assert.equal(guard.getStats().globalUsedToday, 2);
});

test('ComfyUI requires a connected reference and a successful upload', async () => {
  const { postSocialV2CodexGenerateImage } = await src('v5/image-generation');
  const { normalizeStudioConfig } = await src('ref-image-lib');
  const workflow = JSON.stringify({
    1: { class_type: 'CLIPTextEncode', inputs: { text: '{{PROMPT}}' } },
    2: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    3: { class_type: 'KSampler', inputs: { seed: '{{SEED}}', latent_image: ['2', 0] } },
  });
  async function run(graph, withRef, uploadStatus = 200) {
    const cfg = normalizeStudioConfig({
      provider: 'comfyui',
      comfyuiBaseUrl: 'http://127.0.0.1:8188',
      comfyuiWorkflowJson: graph,
    });
    assert.ok(cfg.comfyuiWorkflowJson);
    const calls = [];
    let sent = 0,
      reply,
      submitted = null,
      readImages = 0;
    globalThis.fetch = async (url, init) => {
      const p = new URL(url).pathname;
      calls.push(p);
      if (p === '/upload/image') return Response.json({ name: 'offline-sample.png' }, { status: uploadStatus });
      if (p === '/prompt') {
        submitted = JSON.parse(init.body).prompt;
        return Response.json({ prompt_id: 'job' });
      }
      if (p === '/history/job')
        return Response.json({ job: { outputs: { out: { images: [{ filename: 'output.png' }] } } } });
      if (p === '/view') return new Response(Buffer.from(png, 'base64'));
      return blocked();
    };
    const ctx = {
      ROOT: folder('comfy'),
      cfg: {},
      currentMode: 'reserved2',
      agentTokenOk: yes,
      v2SessionAllowed: yes,
      v2ToolEnabled: yes,
      modeAllowed: yes,
      shouldBlockSilentReply: () => false,
      refImageStore: { getStudioConfig: () => cfg },
      findMessageMedia: () => [{ kind: 'image', file: 'offline.png' }],
      fetchMediaData: async () => {
        readImages++;
        return [{ data: png, mimeType: 'image/png' }];
      },
      sendGeneratedImageV2: async (_, file) => {
        assert.ok(fs.existsSync(file));
        sent++;
        return { messageId: 'sample' };
      },
      appendActivity: noop,
      log: noop,
    };
    try {
      await postSocialV2CodexGenerateImage({
        ctx,
        req: { headers: { 'x-agent-token': 'test-only' } },
        readBody: async () => ({
          key: 'qq:private:11111',
          prompt: '只修改背景',
          disableAutoRef: true,
          referenceMessageIds: withRef ? ['42'] : [],
        }),
        sendJson: (o) => {
          reply = o;
        },
      });
    } finally {
      globalThis.fetch = blocked;
    }
    const normalized = JSON.stringify(submitted, (k, v) => (['seed', 'noise_seed'].includes(k) ? 0 : v));
    return {
      normalized,
      info: {
        calls,
        readImages,
        submitted: !!submitted,
        linked: !!submitted && normalized.includes('offline-sample.png'),
        sent,
        ok: reply?.ok,
        reported: reply?.referenceCount,
      },
    };
  }
  const withRef = await run(workflow, true),
    without = await run(workflow, false);
  const control = JSON.stringify({
    1: { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE}}' } },
    2: { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
  });
  const validInput = await run(control, true);
  const failedUpload = await run(control, true, 500);
  const disconnected = await run(
    JSON.stringify({
      1: { class_type: 'LoadImage', inputs: { image: '{{REF_IMAGE}}' } },
      2: { class_type: 'SaveImage', inputs: { images: ['3', 0] } },
      3: { class_type: 'EmptyLatentImage', inputs: {} },
    }),
    true,
  );
  for (const r of [withRef, failedUpload, disconnected]) {
    assert.equal(r.info.ok, false);
    assert.equal(r.info.submitted, false);
    assert.equal(r.info.sent, 0);
  }
  assert.ok(without.info.ok && !without.info.linked && without.info.reported === 0);
  assert.ok(validInput.info.ok && validInput.info.linked && validInput.info.reported === 1);
});

test('an in-flight archive lookup cannot delete a freshly rebound session', async () => {
  const { cleanupArchivedCatConversations } = await src('client-ls-maintenance');
  const dir = folder('archive-race'),
    id = 'session-rebound';
  write(dir, 'client-ls-registry.json', { conversationIds: [id] });
  let ids = [],
    deletes = 0;
  const opts = {
    stateDir: dir,
    endpoint: { address: 'mock' },
    getActiveIds: () => ids,
    callClientLsRpc: async (_, method) => {
      if (!method.endsWith('/GetConversation')) deletes++;
      ids = [id];
      return {
        conversation: { conversationId: id, annotations: { archived: true, tags: ['qq-cat'] } },
        state: { runState: 'RUN_STATE_IDLE' },
      };
    },
  };
  assert.equal((await cleanupArchivedCatConversations(opts)).skippedActive, 1);
  const fail = await cleanupArchivedCatConversations({
    ...opts,
    getActiveIds: () => {
      throw Error('offline');
    },
  });
  assert.equal(fail.ok, false);
  assert.equal(deletes, 0);
});

test('recovery respects the original Beijing date, weekdays, creation and acknowledgement', async () => {
  const { createReminderStore } = await src('reminders');
  const { runStartupRecoveryAudit } = await src('startup-recovery');
  const dir = folder('midnight'),
    filePath = path.join(dir, 'clock.json');
  const now = Date.parse('2027-01-02T00:08:00+08:00'); // Saturday
  const clock = createReminderStore({ filePath });
  const add = (scheduleType, time, nowMs) =>
    clock.add({ key: 'qq:private:11111', scheduleType, time, nowMs, message: '测试' });
  assert.ok(add('weekdays', '23:59', now - 86400000).ok);
  assert.ok(add('daily', '23:58', now - 60000).ok);
  const opts = { reminderStore: clock, nowMs: now };
  for (let i = 0; i < 2; i++) assert.equal(runStartupRecoveryAudit(opts).recoveredMissedReminders.length, 1);
  const rows = clock.claimDue(now);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._claim.scheduledDate, '2027-01-01');
  assert.equal(clock.ackDue(rows[0]._claim, now).ok, true);
  assert.equal(
    runStartupRecoveryAudit({ ...opts, reminderStore: createReminderStore({ filePath }) }).recoveredMissedReminders
      .length,
    0,
  );
});

test('optional image suggestions may fall back and must report the actual count', async () => {
  const { generateImageViaOpenAiCompat } = await src('ref-image-lib');
  const requests = [];
  const r = await generateImageViaOpenAiCompat({
    apiKey: randomUUID(),
    prompt: '测试',
    outputDir: folder('optional'),
    referenceImages: [{ buffer: Buffer.from(png, 'base64') }],
    requiredReferenceCount: 0,
    fetchImpl: async (url) => {
      requests.push(new URL(url).pathname);
      return requests.length === 1 ? Response.json({}, { status: 405 }) : responseImage();
    },
  });
  assert.deepEqual(requests, ['/v1/images/edits', '/v1/images/generations']);
  assert.equal(r.usedReferenceCount, 0);
  assert.equal(r.usedEditEndpoint, false);
});

test('targeted image cooldown clearing cannot affect a second session or undo quota', async () => {
  const { createImagegenGuard } = await src('imagegen-guard');
  const guard = createImagegenGuard({
    getConfig: () => ({ sessionCooldownSec: 180, globalDailyLimit: 2, ownerExempt: false }),
  });
  const a = { sessionKey: 'qq:group:101', callerUserId: '11' },
    b = { ...a, sessionKey: 'qq:group:102' };
  assert.ok(guard.reserve(a).allowed);
  assert.ok(guard.reserve(b).allowed);
  assert.equal(guard.clearCooldown(a.sessionKey), 1);
  assert.equal(guard.check(a).code, 'global_daily_limit');
  assert.equal(guard.check(b).code, 'session_cooldown');
  assert.equal(guard.getStats().globalUsedToday, 2);
});
