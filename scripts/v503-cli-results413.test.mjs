import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createCliStream } from '../src/v5/agy-cli-stream.js';

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-live-'));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const live = [],
    events = [];
  const session = { conversationId: 'test-chat', conversationModel: 'test' };
  const turnState = { aborted: false };
  session.activeTurn = turnState;
  const ctx = {
    session,
    turnState,
    startedAt: Date.now() - 50,
    job: {},
    sessionId: 'session',
    turnId: 'turn',
    turnNumber: 1,
    turnModel: 'test',
    stream: {
      emittedToolResults: new Set(),
      emittedToolCalls: new Map(),
      emittedAssistantSteps: new Set(),
      stepTextByIndex: new Map(),
    },
  };
  const cli = createCliStream.call(
    {
      botAgyHome: home,
      _emitLive: (e) => live.push(e),
      _emitSessionEvent: (_, name, data) => events.push([name, data]),
      _saveState() {},
    },
    ctx,
  );
  const send = (i, info = {}, other = {}) =>
    cli.handleNdjsonLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_index: i,
          step_type: 'tool',
          tool_name: 'search_web',
          state: 'DONE',
          tool_info: info,
          ...other,
        },
      }),
    );
  const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'test-chat', '.system_generated');
  const write = async (relative, body) => {
    const file = path.join(dir, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, body);
    return file;
  };
  return {
    home,
    dir,
    session,
    turnState,
    events,
    send,
    write,
    cli,
    live,
    results: () => live.filter((e) => e.type === 'tool_result'),
  };
}

test('#413 output wins over inline alternatives, including false and zero', async (t) => {
  const { send, cli, results } = await setup(t);
  send(0, { output: 'primary', result: 'other' });
  send(1, { output: null, result: 'other' });
  send(2, { output: ' ', content: 'text' });
  send(3, { summary: 'short' });
  send(4, { response: { text: 'answer' } });
  send(5, {}, { content: 'frame' });
  send(6, { output: 0 });
  send(7, { result: false });
  send(8, { output: [], result: 'nonempty' });
  await cli.flushToolResults();
  assert.deepEqual(
    results().map((e) => e.output),
    ['primary', 'other', 'text', 'short', '{"text":"answer"}', 'frame', '0', 'false', 'nonempty'],
  );
});

test('#413 late DONE replaces an empty completion once and preserves same-name call IDs', async (t) => {
  const { send, cli, results, live, events } = await setup(t);
  send(1, {}, { state: 'ACTIVE' });
  send(1);
  send(2, { result: 'second' });
  send(1, { output: 'first' });
  send(1, { output: 'duplicate' });
  await cli.flushToolResults();
  const calls = live.filter((e) => e.type === 'tool_call');
  assert.deepEqual(
    calls.map((e) => e.callId),
    ['turn-s1', 'turn-s2'],
  );
  assert.equal(results().length, 2);
  assert.deepEqual(Object.fromEntries(results().map((e) => [e.callId, e.output])), {
    'turn-s1': 'first',
    'turn-s2': 'second',
  });
  assert.equal(events.filter(([type]) => type === 'tool/result').length, 2);
});

test('#413 reads only a bounded current step preview, never injects disk output into session events', async (t) => {
  const { send, write, cli, results, events } = await setup(t);
  await write('steps/7/output.txt', 'public-summary\n' + 'x'.repeat(22000) + 'PRIVATE-END');
  send(7);
  await cli.flushToolResults();
  assert.match(results()[0].output, /^public-summary/);
  assert.ok(results()[0].output.length < 4100);
  assert.ok(!results()[0].output.includes('PRIVATE-END'));
  assert.ok(!JSON.stringify(events).includes('public-summary'));
});

test('#413 missing files, stale outputs, non-web tools, links and invalid indices stay isolated', async (t) => {
  const { send, write, cli, results, dir } = await setup(t);
  const stale = await write('steps/2/output.txt', 'stale');
  await fs.utimes(stale, 1, 1);
  await write('steps/0/output.txt', 'wrong-index');
  await write('steps/3/output.txt', 'private-tool');
  await fs.mkdir(path.join(dir, 'steps', '4'), { recursive: true });
  await fs.link(stale, path.join(dir, 'steps', '4', 'output.txt'));
  await fs.utimes(stale, new Date(), new Date());
  const old = await write('steps/5/output.txt', 'old');
  await fs.utimes(old, 1, 1);
  send(1);
  send(2);
  send(3, {}, { tool_name: 'read_file' });
  send(4);
  send(5);
  send('bogus');
  await cli.flushToolResults();
  assert.equal(results().length, 6);
  for (const r of results()) assert.equal(r.output, '');
});

test('#413 error, inline and persisted fields are redacted before live output', async (t) => {
  const { send, write, cli, results } = await setup(t);
  await write(
    'steps/5/output.txt',
    'OK\nAuthorization: Bearer hidden-value\nCookie: sid=private-value\nhttps://example.invalid/?token=private-value',
  );
  const first = randomUUID();
  const second = randomUUID();
  send(2, { result: { title: 'safe', api_key: first, nested: { password: second } } });
  send(3, { error: 'Authorization: Bearer hidden-value' }, { state: 'ERROR' });
  send(5);
  await cli.flushToolResults();
  const shown = JSON.stringify(results());
  assert.match(shown, /safe/);
  assert.match(shown, /OK/);
  assert.doesNotMatch(shown, /hidden-value|private-value/);
  assert.equal(shown.includes(first), false);
  assert.equal(shown.includes(second), false);
  assert.equal(results().find((r) => r.isError).isError, true);
});

test('#413 drop pending file result on abort or session change', async (t) => {
  for (const reason of ['abort', 'rotate', 'swap']) {
    const { send, write, cli, results, session, turnState } = await setup(t);
    await write('steps/7/output.txt', 'private-data');
    send(7);
    if (reason === 'abort') turnState.aborted = true;
    if (reason === 'rotate') session.conversationId = 'other';
    if (reason === 'swap') session.activeTurn = {};
    await cli.flushToolResults();
    assert.doesNotMatch(JSON.stringify(results()), /private-data/);
  }
});

test('#413 rendered results follow the call ID and legacy events still match by name', async () => {
  const code = await fs.readFile('public/views/v5-live-blocks.js', 'utf8');
  const { finishLiveTool } = runInNewContext(code + '\n;({finishLiveTool})', {
    document: { createElement: () => ({}) },
    updateLiveToolsSummary() {},
  });
  const rendered = {};
  const openTools = ['one', 'two', 'three'].map((callId) => ({
    callId,
    toolName: 'search_web',
    done: false,
    pill: {},
    detail: {
      append(_, pre) {
        rendered[callId] = pre.textContent;
      },
    },
  }));
  const view = { openTools, running: false };
  finishLiveTool(view, { callId: 'two', toolName: 'search_web', output: 'B' });
  finishLiveTool(view, { callId: 'one', toolName: 'search_web', output: 'A' });
  finishLiveTool(view, { toolName: 'search_web', output: 'C' });
  assert.deepEqual(rendered, { one: 'A', two: 'B', three: 'C' });
});

test('#413 a redirected step directory or an invalid conversation cannot supply a preview', async (t) => {
  const { send, write, dir, session, cli, results } = await setup(t);
  await write('other/output.txt', 'outside');
  await fs.mkdir(path.join(dir, 'steps'));
  await fs.symlink(
    path.join(dir, 'other'),
    path.join(dir, 'steps', '7'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  send(7);
  await cli.flushToolResults();
  session.conversationId = '../test-chat';
  await write('steps/8/output.txt', 'wrong-conversation');
  send(8);
  await cli.flushToolResults();
  assert.deepEqual(
    results().map((e) => e.output),
    ['', ''],
  );
});

test('#413 delayed step file is picked up within the bounded grace period', async (t) => {
  const { send, write, cli, results } = await setup(t);
  send(6);
  await write('steps/6/output.txt', 'late-file');
  await cli.flushToolResults();
  assert.deepEqual(results().map((e) => e.output), ['late-file']);
});
