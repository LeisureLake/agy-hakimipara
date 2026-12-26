import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';

const source = readConsoleViewSource('updater-shared', { includeCompanions: false });
const start = source.indexOf('const contactCacheViewEpoch =');
const end = source.indexOf('async function fetchContactsQuietly', start);
assert.ok(start >= 0 && end > start);

function createUi(platform, scope, confirmed = true, response = { ok: true }) {
  const status = { textContent: '' };
  const state = { textContent: '' };
  const scopeEl = { value: scope };
  const attrs = new Map();
  const button = { dataset: {}, closest: () => panel };
  const panel = {
    dataset: { contactCachePanel: platform },
    querySelector: (s) => ({ '[data-contact-cache-scope]': scopeEl, '[data-contact-cache-status]': status, '[data-contact-cache-state]': state }[s]),
    querySelectorAll: () => [scopeEl, button],
    setAttribute: (name, value) => attrs.set(name, value),
    getAttribute: (name) => attrs.get(name),
    removeAttribute: (name) => attrs.delete(name),
  };
  const calls = [];
  const groups = new Map([['qq:1', { platform: 'qq' }], ['wechat:1', { platform: 'wechat' }]]);
  const friends = new Map([['qq:2', { platform: 'qq' }], ['wechat:2', { platform: 'wechat' }]]);
  let confirmations = 0;
  const context = vm.createContext({
    document: { querySelectorAll: () => [] },
    obLoadedGroupsMeta: groups, obLoadedFriendsMeta: friends,
    api: async (path, method, body) => { calls.push({ path, method, ...body }); return response; },
    uiConfirm: async () => { confirmations++; return confirmed; },
  });
  vm.runInContext(source.slice(start, end), context);
  return {
    context, status, state, attrs, calls, groups, friends,
    get confirmations() { return confirmations; },
    async click(action) { button.dataset.contactCacheAction = action; await context.handleContactCacheAction(button); },
  };
}

test('only confirmed clear invalidates the selected platform and list type', async () => {
  const cancel = createUi('qq', 'all', false);
  await cancel.click('clear');
  assert.equal(cancel.confirmations, 1);
  assert.equal(cancel.calls.length, 0);
  assert.equal(cancel.attrs.has('aria-busy'), false);
  const ui = createUi('qq', 'groups', true, { ok: true, paused: { qq: { groups: true, contacts: false } } });
  await ui.click('clear');
  assert.deepEqual(ui.calls[0], { path: '/api/contacts/cache/clear', method: 'POST', platform: 'qq', scope: 'groups' });
  assert.equal(ui.groups.has('qq:1'), false);
  assert.equal(ui.groups.has('wechat:1'), true);
  assert.equal(ui.friends.size, 2);
  assert.match(ui.state.textContent, /好友同步：开启；群聊同步：已暂停/);
});

test('failed mutations do not clear rows, and resume is explicit', async () => {
  const failure = createUi('wechat', 'all', true, { ok: false, error: 'write failed' });
  await failure.click('clear');
  assert.equal(failure.groups.size, 2);
  assert.match(failure.status.textContent, /write failed/);
  const resume = createUi('wechat', 'contacts');
  await resume.click('resume');
  assert.deepEqual(resume.calls[0], { path: '/api/contacts/cache/resume', method: 'POST', platform: 'wechat', scope: 'contacts' });
  assert.equal(resume.friends.size, 2);
});
