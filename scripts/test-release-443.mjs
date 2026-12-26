import test from 'node:test';
import assert from 'node:assert/strict';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBiliClient } from '../src/bili-client.js';
import { applyFastAffection, applyAffectionMood } from '../src/affection-mood.js';
import { parseIncomingMessageSegments as parse } from '../src/bridge/bootstrap-fs-and-lock.js';

test('QQ Markdown wins over matching fallback segments in either order', async () => {
  const text = { type: 'text', data: { text: '甲\n乙' } };
  const md = { type: 'markdown', data: { content: '甲\n\n乙' } };
  const other = { type: 'text', data: { text: '尾巴' } };
  const msg = await parse([text, md, text, md, other]);
  assert.equal(msg.plainContent, '甲\n\n乙尾巴');
  assert.equal(msg.textContent, msg.plainContent);
  assert.equal((await parse([text, text])).plainContent, '甲\n乙甲\n乙');
});

test('mood follows applied score and ignores friendly teasing or rejected updates', () => {
  const values = [];
  const companion = { nudgeMood: m => values.push(m.dValence) };
  for (const appliedDelta of [0, 2, -2, 20, -20]) applyAffectionMood(companion, { appliedDelta });
  applyAffectionMood(companion, { appliedDelta: -1 }, true);
  applyAffectionMood(companion, { appliedDelta: 2, ok: false });
  applyFastAffection({ applyAffectionDelta: input => {
    assert.equal(input.delta, 5);
    assert.equal(input.source, 'llm_turn');
    return { appliedDelta: 1 };
  } }, companion, { affectionDelta: 5 }, '', '123', 'test');
  assert.deepEqual(values, [4, -5, 10, -14, 2]);
});

test('stored Bili credentials cannot override expired login or network errors', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-status-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }));
  fs.mkdirSync(path.join(dataDir, 'state'));
  fs.writeFileSync(path.join(dataDir, 'state', 'bili-credentials.json'), JSON.stringify({
    sessdata: 'x'.repeat(48), bili_jct: 'a'.repeat(32), mid: '12345', uname: 'test',
  }));
  let result = { code: 0, data: { isLogin: true, mid: '12345' } };
  const client = createBiliClient({ dataDir, throttleGapMs: 0, fetchImpl: async () => {
    if (!result) throw new Error('offline');
    return Response.json(result);
  } });
  const verify = () => client.getStatus({ verifyOnline: true });
  assert.equal((await client.getStatus()).loggedIn, false);
  assert.equal((await verify()).loggedIn, true);
  for (result of [{ code: -101 }, { code: 0, data: { isLogin: false } }]) {
    assert.equal((await verify()).expired, true);
    assert.equal((await client.getStatus()).loggedIn, false);
  }
  result = null;
  const status = await verify();
  assert.equal(status.expired, false);
  assert.equal(status.loggedIn, false);
  assert.equal(status.credentials.present, true);
});

test('a background account refresh cannot dismiss a QR login', () => {
  const source = readConsoleViewSource('bilibili');
  const stage = { hidden: false };
  const nodes = new Map([['biliQrStage', stage]]);
  const document = { getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, { classList: { add() {}, remove() {}, toggle() {} } });
    return nodes.get(id);
  } };
  const render = new Function('document', 'renderBiliNavBadge',
    source.slice(source.indexOf('function renderBiliStatusCard('), source.indexOf('function fillBiliConfigForm(')) +
    'return renderBiliStatusCard;')(document, () => {});
  render({ status: { loggedIn: true, account: { uname: 'test', mid: '12345' } } });
  assert.equal(stage.hidden, false);
  render({ status: { expired: true, credentials: { present: true } } });
  assert.equal(nodes.get('biliAccountBadge').textContent, '需重登');
  assert.equal(stage.hidden, false);
});
