import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

// Keep the actual console route, scheduler, studio and publisher. Only the desktop
// host and the outgoing webhook are fixtures. Nothing is sent to a public feed.
test('Qzone main-model draft and native illustration use separate, single-purpose turns', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qz-main-studio-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  t.mock.method(os, 'homedir', () => dir);
  const sample = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(160)]);
  const turns = [],
    posts = [],
    logs = [];
  const prompt = '屋檐下刚刚收拢的蓝伞，陶盆里长出嫩芽';
  const body = '雨声停了，窗台上的小苗又冒出了两片新叶。';
  let unavailable = false;
  globalThis.__qzoneStudioFixture = async (req) => {
    turns.push(req);
    if (req.customTags.includes('qzone'))
      return { conversationId: 'draft', response: JSON.stringify({ content: body, imagePrompt: prompt }) };
    if (unavailable) return { conversationId: 'no-output', response: 'PRIVATE_RESPONSE_DO_NOT_LOG' };
    if (!req.promptText.includes('invoke_subagent') || !req.promptText.includes('image-generator'))
      return { conversationId: 'drawing', response: 'no synchronous drawing tool' };
    req.onToolCall?.(1, 'invoke_subagent', { parameters: { TypeName: 'image-generator' } });
    const folder = path.join(dir, '.gemini', 'antigravity', 'brain', 'drawing');
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, 'fresh.png'), sample);
    return { conversationId: 'drawing', response: 'done' };
  };
  const hooks = registerHooks({
    resolve(spec, ctx, next) {
      if (spec !== '../client-ls-runner.js' || !/(?:studio-fallback|qzone-media)\.js$/.test(ctx.parentURL || ''))
        return next(spec, ctx);
      return {
        shortCircuit: true,
        url:
          'data:text/javascript,' +
          encodeURIComponent('export const executeClientLsTurn = req => globalThis.__qzoneStudioFixture(req)'),
      };
    },
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__qzoneStudioFixture;
  });
  const { createQzonePosting } = await import('../src/bridge/v5-companion-qzone.js');
  const { createQzoneClient } = await import('../src/qzone-client.js');
  const { createQzoneRoutes } = await import('../src/routes/qzone.js');
  const qzone = {
    enabled: true,
    postSchedule: false,
    postAgent: true,
    postNativeImage: true,
    postGalleryFallback: false,
    postImageMode: 'dynamic',
    cookieMode: 'webhook',
    webhookUrl: 'https://synthetic.invalid/post',
    dailyPostLimit: 5,
  };
  const client = createQzoneClient({
    rootDir: dir,
    stateDir: path.join(dir, 'state'),
    getConfig: () => qzone,
    getSelfUserId: () => '44444',
    fetchImpl: async (url, req) => {
      assert.equal(url, qzone.webhookUrl);
      posts.push(JSON.parse(req.body));
      return Response.json({ ok: true });
    },
  });
  const getCfg = () => ({ qzone, agy: { backendMode: 'client-ls', model: 'synthetic' } });
  const ports = {
    ROOT: dir,
    STATE_DIR: path.join(dir, 'state'),
    getCfg,
    getSocialV2: () => ({}),
    readRoleState: () => ({}),
    getSelfDisplayName: () => '测试',
    getSemanticAux: assert.fail,
    log: (msg) => logs.push(msg),
    refImageStore: { getStudioConfig: () => ({ provider: 'comfyui' }), list: () => [] },
  };
  const posting = createQzonePosting(ports, client, {}, {});
  const route = createQzoneRoutes({
    getCfg,
    qzoneClient: client,
    runAutonomousQzonePost: posting.runAutonomousQzonePost,
  });
  async function trigger() {
    let reply;
    await route({ method: 'POST', headers: {} }, {}, new URL('http://localhost/api/qzone/action'), {
      readBody: async () => ({ action: 'auto_post_now' }),
      sendJson: (value) => {
        reply = value;
      },
    });
    return reply;
  }
  assert.equal((await trigger()).ok, true);
  assert.deepEqual(
    turns.map((x) => x.customTags.at(-1)),
    ['qzone', 'studio'],
  );
  assert.ok(turns[1].promptText.includes(prompt));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].content, body);
  assert.equal(posts[0].imagePaths.length, 1);
  const image = posts[0].imagePaths[0];
  assert.equal(path.dirname(image), path.join(dir, 'cat-workspace', 'codex-out'));
  assert.deepEqual(await fs.readFile(image), sample);
  for (const turn of turns) await assert.rejects(fs.stat(turn.workspaceDir), { code: 'ENOENT' });
  assert.equal((await trigger()).reason, 'cooldown');
  assert.equal(turns.length, 2);
  assert.equal(posts.length, 1);
  unavailable = true;
  const failed = await posting.resolveDynamicQzoneImages({ qCfg: qzone, imagePrompt: prompt });
  assert.deepEqual(failed, []);
  assert.ok(logs.some((line) => line.includes('未观察到生图工具调用')));
  assert.ok(
    !logs.some((line) => line.includes(prompt) || line.includes('PRIVATE_RESPONSE_DO_NOT_LOG') || line.includes(dir)),
  );
  assert.equal(turns.length, 3);
  assert.equal(posts.length, 1);
});
