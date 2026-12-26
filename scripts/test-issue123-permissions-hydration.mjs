import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { assembleConsoleTemplate } from '../src/console-template-assembler.js';

const html = assembleConsoleTemplate(new URL('../public/console.html', import.meta.url));
const readView = (name) => readConsoleViewSource(name, { includeCompanions: false });
const sliceView = (name, start, end) => {
  const src = readView(name);
  const first = src.indexOf(start);
  const last = src.indexOf(end, first);
  assert.ok(first >= 0 && last > first);
  return src.slice(first, last);
};
const flush = () => new Promise(setImmediate);
const permissions = '/api/permissions';
const generic = '/api/generic/admin/config';

function harness(api) {
  const handlers = new Map();
  let rows = [];
  const elements = new Map();
  for (const tag of html.matchAll(/<([a-z]+)\b[^<>]*\bid="([^"]+)"[^<>]*>/g)) {
    elements.set(tag[2], {
      disabled: /\bdisabled\b/.test(tag[0]),
      hidden: /\bhidden\b/.test(tag[0]),
      value: tag[0].match(/\bvalue="([^"]*)"/)?.[1] || '',
      textContent: '',
      querySelectorAll: () => [],
      addEventListener: (event, fn) => handlers.set(`${tag[2]}:${event}`, fn),
      replaceChildren() {},
    });
  }
  const matrix = elements.get('permMatrixTable');
  Object.defineProperty(matrix, 'innerHTML', {
    set: (value) => {
      rows = Array.from(value.matchAll(/<input[^>]*data-perm-global="([^"]+)"([^>]*)>/g), ([, act, attrs]) => ({
        dataset: { permGlobal: act, permRisk: attrs.match(/data-perm-risk="(\d)"/)?.[1] },
        checked: /\bchecked\b/.test(attrs),
      }));
    },
  });
  const context = vm.createContext({
    document: {
      getElementById: (id) => elements.get(id) ?? null,
      querySelectorAll: (selector) => selector.endsWith('[data-perm-global]') ? rows : [],
    },
    currentConsolePage: 'sessions',
    window: {},
    api,
    esc: (s) => String(s),
    showConsoleToast() {},
  });
  const run = (src) => vm.runInContext(src, context);
  run(sliceView('memory', 'const PERM_UI_ACTIONS', 'function resolveAffectionStageUi'));
  run(sliceView('onboarding', 'let genericChannelLoaded', 'async function copyTextWithFallback')
    + sliceView('onboarding', "document.getElementById('gcRetryBtn')?.addEventListener", "document.getElementById('gcCopyHttpBtn')"));
  run(sliceView('social-v2-proactive-and-groups', 'var pageSubTabState', 'window.applyPageSubTab = applyPageSubTab;'));
  return {
    go: (tab) => context.window.revealSectionInSubTabs('sessions', tab),
    at: (id) => elements.get(id),
    click: (id) => handlers.get(`${id}:click`)?.(),
    rows: () => rows,
  };
}

test('opening the permissions subtab loads limits and all 23 rows once and blocks unhydrated or incomplete saves', async () => {
  let resolveLoad;
  const pending = new Promise((resolve) => { resolveLoad = resolve; });
  const calls = [];
  const value = { ok: true, config: { limits: { maxImagesPerTurn: 7, maxAtsPerMessage: 4, pokeCooldownSec: 91 } } };
  const ui = harness(async (path, method, body) => {
    calls.push({ path, method, body });
    return path === permissions ? pending : {};
  });
  assert.equal(ui.at('permSaveBtn').disabled, true);
  await ui.click('permSaveBtn');
  assert.equal(calls.length, 0);
  ui.go('section-bot-permissions');
  ui.go('section-bot-permissions');
  assert.equal(calls.filter((r) => r.path === permissions).length, 1);
  assert.equal(ui.at('permSaveBtn').disabled, true);
  await ui.click('permSaveBtn');
  resolveLoad(value);
  await flush();
  assert.deepEqual(['permLimitImages', 'permLimitAts', 'permLimitPokeSec'].map((id) => ui.at(id).value), [7, 4, 91]);
  assert.equal(ui.rows().length, 23);
  assert.equal(ui.at('permSaveBtn').disabled, false);
  const row = ui.rows().pop();
  await ui.click('permSaveBtn');
  assert.equal(calls.filter((r) => r.method === 'POST').length, 0);
  ui.rows().push(row);
  await ui.click('permSaveBtn');
  const write = calls.find((r) => r.method === 'POST').body;
  assert.equal(Object.keys(write.global).length, 23);
  assert.equal(write.roles.member.postQzone, false);
  assert.equal(write.limits.maxImagesPerTurn, 7);
});

test('failed permission reads keep saving disabled and allow an explicit retry', async () => {
  let fail = true;
  const ui = harness(async (path) => {
    if (fail && path === permissions) throw Error('offline');
    return { ok: true, config: {} };
  });
  ui.go('section-bot-permissions');
  await flush();
  assert.equal(ui.at('permSaveBtn').disabled, true);
  assert.equal(ui.at('permRetryBtn').hidden, false);
  assert.match(ui.at('permSaveMsg').textContent, /重试/);
  fail = false;
  ui.click('permRetryBtn');
  await flush();
  assert.equal(ui.at('permSaveBtn').disabled, false);
  assert.equal(ui.at('permRetryBtn').hidden, true);
});

test('generic bridge settings load only on their subtab; failures cannot save or regenerate credentials', async () => {
  const calls = [];
  let fail = true;
  const ui = harness(async (path, method) => {
    calls.push({ path, method });
    if (fail) return { ok: false };
    return { ok: true, config: { enabled: true, allowChannels: ['test-room'], maxRequestsPerMinute: 37 } };
  });
  ui.go('section-sessions');
  assert.equal(calls.length, 0);
  ui.go('section-generic-channel');
  ui.go('section-generic-channel');
  await flush();
  assert.equal(calls.filter((r) => r.path === generic).length, 1);
  assert.ok(ui.at('gcSaveBtn').disabled && ui.at('gcRegenTokenBtn').disabled);
  await ui.click('gcSaveBtn');
  await ui.click('gcRegenTokenBtn');
  assert.ok(!calls.some((r) => r.method === 'POST'));
  assert.equal(ui.at('gcRetryBtn').hidden, false);
  fail = false;
  ui.click('gcRetryBtn');
  await flush();
  assert.equal(ui.at('gcEnabled').checked, true);
  assert.equal(ui.at('gcAllowChannels').value, 'test-room');
  assert.equal(ui.at('gcRateLimit').value, '37');
  assert.ok(!ui.at('gcSaveBtn').disabled && !ui.at('gcRegenTokenBtn').disabled);
  ui.go('section-sessions');
  ui.go('section-generic-channel');
  await flush();
  assert.equal(calls.filter((r) => r.path === generic).length, 2);
});
