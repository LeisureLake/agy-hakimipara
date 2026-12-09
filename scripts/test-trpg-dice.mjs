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

  const rKeepShort = rollDiceExpression('4d6k3');
  assert.ok(rKeepShort.total >= 3 && rKeepShort.total <= 18);

  const rSingleD = rollDiceExpression('d');
  assert.ok(rSingleD.total >= 1 && rSingleD.total <= 100);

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
  assert.equal(judgeCoc7(97, 80, 'coc7-2').tier, 'fumble');
  assert.equal(judgeCoc7(4, 2, 'coc7-3').tier, 'crit_success');
  assert.equal(judgeCoc7(5, 50, 'coc7-4').tier, 'extreme');
  assert.equal(judgeCoc7(96, 80, 'coc7-4').tier, 'fumble');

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

    // 4. 无空格连写 + 防误触 + 主流骰娘新指令测试（学习 SealDice / Dice! / DSH）
    // 4a) 防误触普通英文单词与多点前缀
    for (const nonCmd of ['.readme', '.com', '.txt', '.start', '.script', '.time', '.link', '..ra力量60', '。']) {
      assert.equal(
        handleTrpgCommand({ text: nonCmd, sessionKey: 'group:1001', userId: '102', senderName: '测试员', store, config: cfg }).handled,
        false,
        `不应误触非指令文本: ${nonCmd}`,
      );
    }

    // 4b) 无空格 .st 录卡与 .st del 删除属性
    const stCompact = handleTrpgCommand({ text: '.st力量60hp14san65侦查70', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(stCompact.handled, true);
    assert.equal(store.getSheet('group:1001', '102')?.attrs?.str, 60);
    assert.equal(store.getSheet('group:1001', '102')?.attrs?.hp, 14);
    assert.equal(store.getSheet('group:1001', '102')?.attrs?.san, 65);
    assert.equal(store.getSheet('group:1001', '102')?.attrs?.['侦查'], 70);

    // 4c) .ra/.rc 无空格检定：.ra力量60、.ra力量、.ra力量60推门、.rastr60、.ra困难侦查、.ra极难力量60、.ra侦查+10
    const raNoSpaceVal = handleTrpgCommand({ text: '.ra力量60', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raNoSpaceVal.handled, true);
    assert.match(raNoSpaceVal.publicReply, /进行「力量」检定.*1d100=\d+ \/ 60 →/);

    const raNoSpaceSheet = handleTrpgCommand({ text: '.ra力量', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raNoSpaceSheet.handled, true);
    assert.match(raNoSpaceSheet.publicReply, /进行「力量」检定.*\/ 60 →/);

    const raNoSpaceReason = handleTrpgCommand({ text: '.ra力量60推门', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raNoSpaceReason.handled, true);
    assert.ok(raNoSpaceReason.publicReply.includes('（推门）'));
    assert.ok(raNoSpaceReason.publicReply.includes('/ 60'));

    const raAscii = handleTrpgCommand({ text: '.rastr60', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raAscii.handled, true);
    assert.match(raAscii.publicReply, /进行「str」检定.*\/ 60 →/);

    const raHard = handleTrpgCommand({ text: '.ra困难侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raHard.handled, true);
    assert.ok(raHard.publicReply.includes('35(困难,原70)'));

    const raExtreme = handleTrpgCommand({ text: '.ra极难力量60', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raExtreme.handled, true);
    assert.ok(raExtreme.publicReply.includes('12(极难,原60)'));

    const raMod = handleTrpgCommand({ text: '.ra侦查+10', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raMod.handled, true);
    assert.ok(raMod.publicReply.includes('/ 80(70+10)'));

    // 4d) 奖惩骰检定 .rab/.rap/.ra b/p、多重检定 3#、暗骰检定 .rah/.rch
    const raBonus = handleTrpgCommand({ text: '.rab侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raBonus.handled, true);
    assert.ok(raBonus.publicReply.includes('奖励骰(1)'));

    const raPenalty = handleTrpgCommand({ text: '.rap2力量60', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raPenalty.handled, true);
    assert.ok(raPenalty.publicReply.includes('惩罚骰(2)'));

    const raMulti = handleTrpgCommand({ text: '.ra3#力量60', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raMulti.handled, true);
    assert.ok(raMulti.publicReply.includes('#1:') && raMulti.publicReply.includes('#3:'));

    const raHidden = handleTrpgCommand({ text: '.rah侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(raHidden.handled, true);
    assert.ok(raHidden.publicReply.includes('暗检定'));
    assert.ok(raHidden.privateReply && raHidden.privateReply.includes('1d100=') && raHidden.privateReply.includes('/ 70'));

    // 4e) 无空格 .r / .rd / .sc / .coc / .dnd / .ri / .st del
    const rNoSpace = handleTrpgCommand({ text: '.r1d6+2伤害', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(rNoSpace.handled, true);
    assert.ok(rNoSpace.publicReply.includes('伤害') && rNoSpace.publicReply.includes('1d6+2'));

    const rdCompact = handleTrpgCommand({ text: '.rd100', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(rdCompact.handled, true);
    assert.ok(rdCompact.publicReply.includes('d100'));

    const scCompact = handleTrpgCommand({ text: '.sc1/1d6', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(scCompact.handled, true);
    assert.match(scCompact.publicReply, /SAN：65 → \d+/);

    const coc2 = handleTrpgCommand({ text: '.coc2', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(coc2.handled, true);
    assert.ok(coc2.publicReply.includes('#1') && coc2.publicReply.includes('#2') && coc2.publicReply.includes('DB:') && coc2.publicReply.includes('MOV:'));

    const dnd2 = handleTrpgCommand({ text: '.dnd2', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(dnd2.handled, true);
    assert.ok(dnd2.publicReply.includes('#1') && dnd2.publicReply.includes('#2'));

    const riCompact = handleTrpgCommand({ text: '.ri+3哥布林', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(riCompact.handled, true);
    assert.ok(riCompact.publicReply.includes('哥布林') && riCompact.publicReply.includes('+3'));

    const stDel = handleTrpgCommand({ text: '.st del 力量', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(stDel.handled, true);
    assert.equal(store.getSheet('group:1001', '102')?.attrs?.str, undefined);

    // 4f) .ti / .li / .en / .setcoc / .nn
    const ti = handleTrpgCommand({ text: '.ti', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(ti.handled, true);
    assert.ok(ti.publicReply.includes('即时疯狂发作'));

    const li = handleTrpgCommand({ text: '.li', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(li.handled, true);
    assert.ok(li.publicReply.includes('总结性疯狂症状'));

    const en = handleTrpgCommand({ text: '.en侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(en.handled, true);
    assert.match(en.publicReply, /成长检定：1d100=\d+ \/ 当前 70/);

    const setcocDet = handleTrpgCommand({ text: '.setcoc details', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(setcocDet.handled, true);
    assert.ok(setcocDet.publicReply.includes('房规说明'));

    const setcoc3 = handleTrpgCommand({ text: '.setcoc 3', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(setcoc3.handled, true);
    const storeReloaded2 = createTrpgStore(tmpDir);
    assert.equal(storeReloaded2.getRoomRule('group:1001'), 'coc7-3');

    const nnSet = handleTrpgCommand({ text: '.nn 亚瑟', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.equal(nnSet.handled, true);
    const raWithNn = handleTrpgCommand({ text: '.ra侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.ok(raWithNn.publicReply.includes('亚瑟'), '设置 .nn 后播报应优先使用角色名');
    handleTrpgCommand({ text: '.nn clr', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    const raAfterNnClr = handleTrpgCommand({ text: '.ra侦查', sessionKey: 'group:1001', userId: '102', senderName: '怀瑾', store, config: cfg });
    assert.ok(raAfterNnClr.publicReply.includes('怀瑾'), '清除 .nn 后应恢复原本昵称');

    console.log('PASS: TRPG dice engine, CoC7 judgement, persistent sheets/initiative & routes tests');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runSyncTests();
await runStoreAndRoutesTests();
