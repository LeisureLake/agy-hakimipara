import assert from 'node:assert/strict';
import { readConsoleViewSource } from './helpers/console-view-vm.mjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

test('Issue #115: runtime, sessions API, and console use the same private context limits', async () => {
  const { AgyApiClient, resolveEffectiveContextGuard } = await import('../src/agy-client.js');
  const { createSessionsAndLiveRoutes } = await import('../src/routes/sessions-and-live.js');
  const config = {
    enabled: true, maxContextTokens: 65000, maxTurnsPerConv: 15, idleResetMinutes: 30, idleMinTokens: 50000,
    privateOverride: { enabled: true, maxContextTokens: 500000, maxTurnsPerConv: 120 },
  };
  const sessions = {
    'qq:private:42': 'qq-dm', 'wechat:private:42': 'wx-dm',
    'private:43': 'legacy-dm', 'qq:group:42': 'qq-group',
  };
  const biliKeys = ['bili-dm:42', 'bili-inbox:42', 'bili-roam'];
  const reverse = new Map(Object.entries(sessions).map(([key, id]) => [id, key]));
  const now = Date.now();
  const client = new AgyApiClient({ contextGuard: config, resolveKey: (id) => reverse.get(id) });
  for (const id of [...reverse.keys(), ...biliKeys]) {
    client._sessions.set(id, {
      sessionId: id, conversationId: 'ext-fixture', lastPromptTokens: 200000, convTurns: 20,
      lastTurnEndedAt: now, queue: [],
    });
  }
  assert.equal(client.willRotateOnNextTurn('bili-dm:42', now).willRotate, false);
  assert.match(client.willRotateOnNextTurn('bili-dm:42', now + 31 * 60000).reason, /空闲/);
  assert.equal(client.willRotateOnNextTurn('bili-inbox:42', now).willRotate, true);
  assert.equal(resolveEffectiveContextGuard(config, 'bili-dm:not-a-uid').isPrivateOverride, false);
  assert.equal(resolveEffectiveContextGuard({ ...config, qqGroupsOnly: true }, 'bili-dm:42').enabled, false);
  assert.equal(resolveEffectiveContextGuard({ ...config, privateOverride: { enabled: false } }, 'bili-dm:42').maxContextTokens, 65000);

  const route = createSessionsAndLiveRoutes({
    cfg: {}, state: { sessions }, isAgyBackend: true,
    api: {
      getContextGuard: () => client.getContextGuard(),
      getSessionContextStats: (id) => client.getSessionContextStats(id),
      getLiveStatus: () => ({ sessions: biliKeys.map(sessionId => ({ sessionId })) }),
    },
    resolveSessionDisplayMeta: () => ({}),
  });
  let result;
  assert.equal(await route({ method: 'GET' }, {}, new URL('http://localhost/api/sessions'), {
    sendJson: (value) => { result = value; },
  }), true);
  assert.equal(result.sessions.length, 7);
  const privateKeys = new Set(['qq:private:42', 'wechat:private:42', 'private:43', 'bili-dm:42']);
  for (const row of result.sessions) {
    assert.deepEqual(row.effectiveContextGuard, {
      enabled: true,
      maxContextTokens: privateKeys.has(row.key) ? 500000 : 65000,
      maxTurnsPerConv: privateKeys.has(row.key) ? 120 : 15,
    });
  }
  assert.equal(result.contextGuard.maxContextTokens, 65000);

  const nodes = new Map(['sessionList', 'sdCtxDetail', 'sdCtxMeter'].map(id => [id, { style: {}, addEventListener() {} }]));
  const context = vm.createContext({
    payload: result, nodes, window: { addEventListener() {} },
    document: {
      getElementById: (id) => nodes.get(id) || (id.startsWith("cg") ? null : { addEventListener() {} }),
      addEventListener() {}, querySelectorAll: () => [],
    },
    esc: String, fmtRelativeTs: () => '', updateRoleEditorWarnings() {}, syncRoleEditorBackdropScroll() {},
  });
  const ui = readConsoleViewSource('sessions');
  vm.runInContext(ui, context);
  vm.runInContext(`
    sessionListCache = payload.sessions;
    lastContextGuardCache = payload.contextGuard;
    sessUiKind = 'private';
    ensureSessionListDelegation = () => {};
    syncSessFilterTabsUi = () => {};
    renderOwnerPicker = () => {};
    buildUnifiedTargetRows = () => sessionListCache.filter(s => s.key === 'qq:private:42').map(s => ({
      key: s.key, kind: 'private', session: s, rawId: '42', displayName: 'Fixture', platform: 'qq',
      whitelisted: true, inEnabledBucket: true,
    }));
    renderUnifiedSessionsTableCore();
    renderDrawerContextInfo('qq:private:42');
  `, context);
  assert.match(nodes.get('sessionList').innerHTML, /200\.0k \/ 500\.0k/);
  assert.match(nodes.get('sessionList').innerHTML, /第 20\/120 轮/);
  assert.doesNotMatch(nodes.get('sessionList').innerHTML, /超限/);
  assert.match(nodes.get('sdCtxDetail').textContent, /上限 500\.0k（40%） · 第 20\/120 轮/);
  assert.equal(nodes.get('sdCtxMeter').style.width, '40%');
  vm.runInContext("renderDrawerContextInfo('qq:group:42')", context);
  assert.match(nodes.get('sdCtxDetail').textContent, /上限 65\.0k（100%） · 第 20\/15 轮/);
  assert.match(nodes.get('sdCtxMeter').className, /over/);
});
