import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createTrpgStore,
  handleTrpgCommand,
  isTrpgSessionAllowed,
  judgeCoc7,
  normalizeTrpgConfig,
  rollDiceExpression,
} from '../src/trpg-dice.js';
import { createTrpgRoutes } from '../src/routes/trpg.js';

function runSyncTests() {
  // 1. 骰子表达式解析与安全上限
  const r1 = rollDiceExpression('1d100');
  assert.equal(r1.repeat, 1);
  assert.ok(r1.total >= 1 && r1.total <= 100);

  const r2 = rollDiceExpression('3d6+4');
  assert.ok(r2.total >= 7 && r2.total <= 22);

  const rAdv = rollDiceExpression('2d20kh1');
  assert.ok(rAdv.total >= 1 && rAdv.total <= 20);

  const rRep = rollDiceExpression('3#1d6');
  assert.equal(rRep.repeat, 3);
  assert.equal(rRep.total.length, 3);
  for (const n of rRep.total) assert.ok(n >= 1 && n <= 6);

  const rBonus = rollDiceExpression('b2');
  assert.ok(rBonus.total >= 1 && rBonus.total <= 100);

  assert.throws(() => rollDiceExpression('200d6'), /1~100/);
  assert.throws(() => rollDiceExpression('15#1d6'), /1~10/);
  assert.throws(() => rollDiceExpression('1d99999'), /1~10000/);

  // 2. CoC 7 判定等级
  assert.equal(judgeCoc7(1, 50, 'coc7').tier, 'crit_success');
  assert.equal(judgeCoc7(4, 50, 'coc7').tier, 'crit_success');
  assert.equal(judgeCoc7(4, 50, 'coc7-strict').tier, 'extreme');
  assert.equal(judgeCoc7(10, 50, 'coc7').tier, 'extreme');
  assert.equal(judgeCoc7(25, 50, 'coc7').tier, 'hard');
  assert.equal(judgeCoc7(50, 50, 'coc7').tier, 'regular');
  assert.equal(judgeCoc7(70, 50, 'coc7').tier, 'fail');
  assert.equal(judgeCoc7(98, 40, 'coc7').tier, 'fumble');
  assert.equal(judgeCoc7(100, 90, 'coc7').tier, 'fumble');

  // 3. 配置归一化与群组隔离
  const cfgDefault = normalizeTrpgConfig({});
  assert.equal(cfgDefault.enabled, false);
  assert.equal(isTrpgSessionAllowed('group:123456', cfgDefault), false);

  const cfgEnabled = normalizeTrpgConfig({ enabled: true, allowGroups: '123456, group:654321' });
  assert.equal(isTrpgSessionAllowed('group:123456', cfgEnabled), true);
  assert.equal(isTrpgSessionAllowed('group:654321', cfgEnabled), true);
  assert.equal(isTrpgSessionAllowed('group:999999', cfgEnabled), false);
}

async function runStoreAndRoutesTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-test-'));
  try {
    const store = createTrpgStore(tmpDir);
    const cfg = normalizeTrpgConfig({ enabled: true, ruleSet: 'coc7' });

    // 省略号不误触
    assert.equal(handleTrpgCommand({ text: '...', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg }).handled, false);

    // .coc / .dnd / .jrrp / .rh
    const coc = handleTrpgCommand({ text: '.coc', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(coc.handled, true);
    assert.ok(coc.publicReply.includes('CoC 7'));

    const dnd = handleTrpgCommand({ text: '.dnd', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(dnd.handled, true);
    assert.ok(dnd.publicReply.includes('D&D 5e'));

    const jrrp1 = handleTrpgCommand({ text: '.jrrp', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg, now: new Date('2026-12-08T01:00:00Z') });
    const jrrp2 = handleTrpgCommand({ text: '.jrrp', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg, now: new Date('2026-12-08T02:00:00Z') });
    assert.equal(jrrp1.publicReply, jrrp2.publicReply, 'jrrp should be deterministic per day per user');

    const hidden = handleTrpgCommand({ text: '.rh 1d100 暗查线索', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(hidden.handled, true);
    assert.ok(hidden.privateReply && hidden.privateReply.includes('暗骰结果'));

    // .st 录卡 -> .ra 检定 -> .sc 扣理智 -> 重载持久化验证
    const stSet = handleTrpgCommand({ text: '.st 侦查75 生命12 san60', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(stSet.handled, true);
    assert.ok(stSet.publicReply.includes('侦查=75'));

    const ra = handleTrpgCommand({ text: '.ra 侦查', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(ra.handled, true);
    assert.ok(ra.publicReply.includes('/ 75'));

    const sc = handleTrpgCommand({ text: '.sc 1/2', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(sc.handled, true);
    const updatedSheet = store.getSheet('group:1001', '101');
    assert.ok(updatedSheet.attrs.san === 59 || updatedSheet.attrs.san === 58);

    // .ri 先攻
    const ri = handleTrpgCommand({ text: '.ri +2', sessionKey: 'group:1001', userId: '101', senderName: '小明', store, config: cfg });
    assert.equal(ri.handled, true);
    assert.ok(ri.publicReply.includes('先攻顺位'));

    // 落盘重读验证
    const storeReloaded = createTrpgStore(tmpDir);
    assert.equal(storeReloaded.getSheet('group:1001', '101')?.attrs?.hp, 12);

    // 路由鉴权与 API 测试
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgPath, '{}', 'utf8');
    const mockCtx = {
      ROOT: tmpDir,
      currentMode: 'reserved2',
      cfg: { socialV2: { tools: { trpgDice: true }, trpg: cfg } },
      trpgStore: storeReloaded,
      readConfigObject: (fp) => JSON.parse(fs.readFileSync(fp, 'utf8')),
      atomicWriteJson: (fp, obj) => fs.writeFileSync(fp, JSON.stringify(obj, null, 2), 'utf8'),
      agentTokenOk: (k, tok) => k === 'group:1001' && tok === 'valid-tok',
      v2ToolEnabled: () => true,
      v2SessionAllowed: () => true,
      shouldBlockSilentReply: () => false,
      sendToQQ: async () => {},
    };
    const handler = createTrpgRoutes(mockCtx);
    const callRoute = async (method, pathname, { headers = {}, body = {} } = {}) => {
      let resp = null;
      const url = new URL(`http://127.0.0.1${pathname}`);
      const handled = await handler(
        { method, headers },
        {},
        url,
        {
          readBody: async () => body,
          sendJson: (data, status = 200) => { resp = { status, data }; },
        },
      );
      return { handled, ...resp };
    };

    // 管理员端点必须拒绝 agent token
    const blockedAdmin = await callRoute('GET', '/api/trpg/config', { headers: { 'x-agent-token': 'valid-tok' } });
    assert.equal(blockedAdmin.status, 403);

    // Agent 掷骰与人物卡扣血
    const agentRoll = await callRoute('POST', '/api/socialV2/trpg/roll', {
      body: { key: 'group:1001', token: 'valid-tok', expr: '1d100', target: 60, reason: 'KP暗检定', hidden: true },
    });
    assert.equal(agentRoll.status, 200);
    assert.equal(agentRoll.data.ok, true);
    assert.ok(agentRoll.data.judgement?.label);

    const agentAdj = await callRoute('POST', '/api/socialV2/trpg/sheet', {
      body: { key: 'group:1001', token: 'valid-tok', action: 'adjust', userId: '101', attr: 'hp', delta: '-3' },
    });
    assert.equal(agentAdj.status, 200);
    assert.equal(agentAdj.data.after, 9);

    console.log('PASS: TRPG dice engine, CoC7 judgement, persistent sheets/initiative & routes tests');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runSyncTests();
await runStoreAndRoutesTests();
