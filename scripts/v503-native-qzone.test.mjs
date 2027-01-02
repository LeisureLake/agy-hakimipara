import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { renderNative, NativeImageOutputError } from '../src/v5/studio-fallback.js';
import { createQzonePosting } from '../src/bridge/v5-companion-qzone.js';
import { createQzoneClient, normalizeQzoneConfig } from '../src/qzone-client.js';

const sample = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(128)]);
const query = '日落时街边玻璃橱窗的倒影';
async function scratch(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qzone-native-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  return root;
}
function job(home) {
  return {
    prompt: query,
    outputDir: path.join(home, 'out'),
    shape: '1:1 square',
    referenceImages: [{ buffer: sample }],
    timeoutMs: 3000,
  };
}
async function brain(home, id, product = 'antigravity') {
  const dir = path.join(home, '.gemini', product, 'brain', id);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

test('client-ls with only image-generator can complete a single sandboxed studio turn', async (t) => {
  const home = await scratch(t);
  const dir = await brain(home, 'studio-one');
  let calls = 0,
    temp;
  const out = await renderNative(
    job(home),
    async (req) => {
      calls++;
      temp = req.workspaceDir;
      assert.equal(req.rawEnvelope, true);
      assert.equal(req.registerSandbox, true);
      assert.deepEqual(req.customTags, ['qq-cat', 'studio']);
      const split = req.promptText.lastIndexOf('\n');
      const header = req.promptText.slice(0, split);
      const json = req.promptText.slice(split + 1);
      // A desktop that exposes just the child agent cannot run a generate_image-only request.
      if (!header.includes('invoke_subagent') || !header.includes('image-generator')) {
        return { conversationId: 'studio-one', response: 'No synchronous renderer is mounted' };
      }
      assert.match(header, /TypeName\s*=\s*"image-generator"/);
      assert.match(header, /等待/);
      assert.match(header, /禁止.*MCP/);
      assert.equal(header.includes(query), false);
      const payload = JSON.parse(json);
      assert.equal(payload.prompt, query);
      assert.equal(payload.shape, '1:1 square');
      assert.deepEqual(payload.ImagePaths, req.mediaFiles);
      assert.deepEqual(await fs.readFile(req.mediaFiles[0]), sample);
      await fs.writeFile(path.join(dir, 'result.png'), sample);
      return { conversationId: 'studio-one', response: 'finish' };
    },
    home,
  );
  assert.equal(calls, 1);
  assert.deepEqual(await fs.readFile(out.outputPath), sample);
  await assert.rejects(fs.stat(temp), { code: 'ENOENT' });
});

test('legacy synchronous client and agy-cli keep their own single generation routes', async (t) => {
  const home = await scratch(t);
  for (const cli of [false, true]) {
    const id = cli ? 'command' : 'sync';
    const dir = await brain(home, id, cli ? 'antigravity-cli' : 'antigravity-ide');
    const result = await renderNative(
      job(home),
      async (req) => {
        if (cli) {
          assert.match(req.promptText, /image-generator/);
          assert.doesNotMatch(req.promptText, /qq-cat-sandbox/);
        } else {
          assert.match(req.promptText, /generate_image/);
          assert.match(req.promptText, /不可用|未提供|未挂载|没有/);
        }
        await fs.writeFile(path.join(dir, 'frame.png'), sample);
        return { conversationId: id };
      },
      home,
      cli,
    );
    assert.deepEqual(await fs.readFile(result.outputPath), sample);
  }
});

test('async output may arrive after the parent returns, still inside the same turn and workspace', async (t) => {
  const home = await scratch(t);
  const dir = await brain(home, 'late');
  let temp,
    writer,
    observed = false;
  const req = job(home);
  try {
    const result = await renderNative(
      req,
      async (turn) => {
        temp = turn.workspaceDir;
        turn.onToolCall?.(1, 'invoke_subagent', { parameters: { typeName: 'image-generator' } });
        writer = new Promise((resolve) => setTimeout(resolve, 110)).then(async () => {
          observed = await fs.readFile(turn.mediaFiles[0]).then(
            (b) => b.equals(sample),
            () => false,
          );
          await fs.writeFile(path.join(dir, 'late.png'), sample);
        });
        return { conversationId: 'late', response: 'queued' };
      },
      home,
    );
    assert.deepEqual(await fs.readFile(result.outputPath), sample);
    assert.ok(observed);
  } finally {
    await writer;
  }
  await assert.rejects(fs.stat(temp), { code: 'ENOENT' });
});

test('a revoked native turn never commits an image or keeps its reference files', async (t) => {
  const home = await scratch(t);
  const dir = await brain(home, 'revoked');
  let active = true,
    workspace;
  await assert.rejects(
    renderNative(
      job(home),
      async (turn) => {
        workspace = turn.workspaceDir;
        turn.onToolCall?.(1, 'invoke_subagent', { parameters: { TypeName: 'image-generator' } });
        await fs.writeFile(path.join(dir, 'late.png'), sample);
        active = false;
        return { conversationId: 'revoked' };
      },
      home,
      false,
      () => active,
    ),
    { name: 'AbortError' },
  );
  await assert.rejects(fs.stat(workspace), { code: 'ENOENT' });
  await assert.rejects(fs.stat(job(home).outputDir), { code: 'ENOENT' });
});

test('a refusal, stale file or a path from a different conversation cannot count as a new picture', async (t) => {
  const home = await scratch(t);
  const dir = await brain(home, 'old');
  const old = path.join(dir, 'stale.png');
  await fs.writeFile(old, sample);
  await fs.utimes(old, 1, 1);
  const other = await brain(home, 'other');
  const unsafe = path.join(other, 'other.png');
  await assert.rejects(
    renderNative(
      job(home),
      async () => {
        await fs.writeFile(unsafe, sample);
        return { conversationId: 'old', response: unsafe };
      },
      home,
    ),
    /未返回成图/,
  );
  await assert.rejects(fs.stat(job(home).outputDir), { code: 'ENOENT' });
});

async function fixture(t, overrides = {}) {
  const dir = await scratch(t);
  const qzone = {
    enabled: true,
    cookieMode: 'webhook',
    webhookUrl: 'https://synthetic.invalid/only',
    postSchedule: false,
    postImageMode: 'dynamic',
    postNativeImage: true,
    dailyPostLimit: 5,
    allowAutoSchedulePost: true,
    autoPostHour: 20,
    ...overrides,
  };
  const stats = { draft: 0, images: 0, send: 0 };
  const client = createQzoneClient({
    stateDir: dir,
    getConfig: () => qzone,
    getSelfUserId: () => '12345',
    fetchImpl: async () => {
      stats.send++;
      return Response.json({ ok: true });
    },
  });
  const ports = {
    ROOT: dir,
    STATE_DIR: dir,
    getCfg: () => ({ qzone, agy: { backendMode: 'client-ls' } }),
    getSocialV2: () => ({}),
    getSelfDisplayName: () => '样例',
    readRoleState: () => ({}),
    log() {},
    getSemanticAux: () => ({
      chatJson: async () => {
        stats.draft++;
        return { content: '街口的灯刚亮，玻璃里的夕阳还没散。', imagePrompt: query };
      },
    }),
    refImageStore: {
      getStudioConfig: () => {
        stats.images++;
        throw Error('unexpected image dispatch');
      },
    },
  };
  const post = createQzonePosting(ports, client, {}, {}).runAutonomousQzonePost;
  return { qzone, stats, client, post, ports };
}
const at = Date.parse('2027-01-02T20:14:00+08:00');
test('20:14 to 20:42 is inside default Qzone cooldown, before drafting, reading images or publishing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at + 28 * 60000 });
  const { qzone, stats, client, post } = await fixture(t);
  assert.equal(normalizeQzoneConfig(qzone).minPostIntervalMin, 30);
  assert.ok((await client.publishEmotion({ content: '刚刚收完阳台上的衣服。' }, at)).ok);
  for (const force of [true, false]) {
    const result = await post({ force });
    assert.equal(result.reason, 'cooldown');
    assert.equal(result.statusCode, 429);
  }
  assert.deepEqual(stats, { draft: 0, images: 0, send: 1 });
  assert.equal(client.getLedgerSummary().posts, 1);
  qzone.postImageMode = 'none';
  t.mock.timers.setTime(at + 30 * 60000);
  assert.ok((await post({ force: true })).ok);
  assert.deepEqual(stats, { draft: 1, images: 0, send: 2 });
});

test('Qzone respects disabled intervals, and a daily quota still stops the next draft', async (t) => {
  const { stats, post } = await fixture(t, { minPostIntervalMin: 0, postImageMode: 'none', dailyPostLimit: 1 });
  assert.ok((await post({ force: true })).ok);
  const next = await post({ force: true });
  assert.equal(next.reason, 'daily_limit');
  assert.deepEqual(stats, { draft: 1, images: 0, send: 1 });
});

test('another post during generation is rechecked before image work, and final send still enforces limits', async (t) => {
  const { stats, ports, client } = await fixture(t);
  ports.getSemanticAux = () => ({
    chatJson: async () => {
      stats.draft++;
      assert.ok((await client.publishEmotion({ content: '已经先发了另一条日常记录。' })).ok);
      return { content: '刚好赶上末班车，今天也算有点幸运。' };
    },
  });
  const result = await createQzonePosting(ports, client, {}, {}).runAutonomousQzonePost({ force: true });
  assert.equal(result.reason, 'cooldown');
  assert.deepEqual(stats, { draft: 1, images: 0, send: 1 });
  assert.equal((await client.publishEmotion({ content: '不该绕过发布校验。' })).reason, 'cooldown');
});

test('manual auto_post_now cannot reach the main model or image route during cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at + 28 * 60000 + 25000 });
  const { createQzoneRoutes } = await import('../src/routes/qzone.js');
  const { client, ports, stats } = await fixture(t, {
    postAgent: true,
    postNativeImage: true,
    postGalleryFallback: false,
  });
  await client.publishEmotion({ content: '天空像刚洗过一样。' }, at);
  let materials = 0;
  // Fail before constructing a real client-ls request even if the preflight regresses.
  const posting = createQzonePosting(
    {
      ...ports,
      readRoleState: () => {
        materials++;
        throw Error('unexpected model work');
      },
    },
    client,
    {},
    {},
  );
  const handler = createQzoneRoutes({
    getCfg: ports.getCfg,
    qzoneClient: client,
    runAutonomousQzonePost: posting.runAutonomousQzonePost,
  });
  let reply;
  await handler({ method: 'POST', headers: {} }, {}, new URL('http://localhost/api/qzone/action'), {
    readBody: async () => ({ action: 'auto_post_now' }),
    sendJson: (data) => {
      reply = data;
    },
  });
  assert.equal(reply.reason, 'cooldown');
  assert.match(reply.error, /2 分钟/);
  assert.equal(materials, 0);
  assert.deepEqual(stats, { draft: 0, images: 0, send: 1 });
});

test('post preview across Beijing midnight preserves cooldown and never persists a ledger rollover', async (t) => {
  const dayEnd = Date.parse('2027-01-02T23:55:00+08:00');
  t.mock.timers.enable({ apis: ['Date'], now: dayEnd });
  const { client, ports, post, stats } = await fixture(t, { dailyPostLimit: 1, postImageMode: 'none' });
  assert.ok((await client.publishEmotion({ content: '晚安，今天的故事要收尾了。' })).ok);
  const ledgerFile = path.join(ports.STATE_DIR, 'qzone-state.json');
  const saved = await fs.readFile(ledgerFile);
  t.mock.timers.setTime(dayEnd + 10 * 60000);
  const result = await post({ force: true });
  assert.equal(result.reason, 'cooldown');
  assert.equal(client.peekPostWindow().posts, 0);
  assert.equal(client.peekPostWindow().lastPostAt, dayEnd);
  assert.deepEqual(await fs.readFile(ledgerFile), saved);
  assert.deepEqual(stats, { draft: 0, images: 0, send: 1 });
  t.mock.timers.setTime(dayEnd + 30 * 60000);
  assert.equal((await post({ force: true })).ok, true);
  assert.equal(client.getLedgerSummary().posts, 1);
});

test('native generation honours timeout and does not silently serve an image from a reported path', async (t) => {
  const home = await scratch(t);
  const dir = await brain(home, 'sibling');
  const file = path.join(dir, 'res.png');
  const turn = async (req) => {
    req.onToolCall?.(1, 'invoke_subagent', { parameters: { type_name: 'image-generator' } });
    await fs.writeFile(file, sample);
    return { conversationId: 'scoped', response: file };
  };
  const now = Date.now();
  await assert.rejects(
    renderNative({ ...job(home), timeoutMs: 200 }, turn, home),
    (err) => err instanceof NativeImageOutputError && err.route === 'image-generator' && !err.message.includes(file),
  );
  assert.ok(Date.now() - now < 1800, 'must not add a second full generation timeout');
  await assert.rejects(fs.stat(job(home).outputDir), { code: 'ENOENT' });
});
