#!/usr/bin/env node
/**
 * 验证短局桌游两项可选增强（默认行为与原版 100% 一致）：
 * 1. enabledGames: 三种桌游（海龟汤 / 谁是卧底 / 数字炸弹）支持独立启停；
 * 2. allowPrefixlessTrigger: 默认 false（须带 . / 。 前缀），开启后支持精确免点号直触且不误触普通闲聊。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TABLETOP_CONFIG,
  createTabletopGameManager,
  isTabletopGameEnabled,
  normalizeTabletopConfig,
} from '../src/tabletop-games.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabletop-enh-'));
const mgr = createTabletopGameManager(tmpDir);
const sessionKey = 'qq:group:888001';

try {
  // 1. 默认值必须与原版完全一致
  const defNorm = normalizeTabletopConfig({});
  assert.equal(defNorm.enabled, false);
  assert.equal(defNorm.allowPrefixlessTrigger, false);
  assert.deepEqual(defNorm.enabledGames, {
    turtle_soup: true,
    undercover: true,
    number_bomb: true,
  });
  assert.equal(isTabletopGameEnabled('turtle_soup', DEFAULT_TABLETOP_CONFIG), true);
  assert.equal(isTabletopGameEnabled('undercover', DEFAULT_TABLETOP_CONFIG), true);
  assert.equal(isTabletopGameEnabled('number_bomb', DEFAULT_TABLETOP_CONFIG), true);

  // 默认关闭免点号时，发不带点的「海龟汤」必须完全放行
  const cfgDefault = normalizeTabletopConfig({ enabled: true });
  const rNoPrefixDefault = mgr.handleIncomingMessage({
    text: '海龟汤',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgDefault,
  });
  assert.equal(rNoPrefixDefault.handled, false);

  // 2. 三种桌游独立启停：禁用谁是卧底 & 数字炸弹，只保留海龟汤
  const cfgSoupOnly = normalizeTabletopConfig({
    enabled: true,
    enabledGames: { turtle_soup: true, undercover: false, number_bomb: false },
  });
  const rUcDisabled = mgr.handleIncomingMessage({
    text: '.谁是卧底',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgSoupOnly,
  });
  assert.equal(rUcDisabled.handled, false);

  const rBombDisabled = mgr.handleIncomingMessage({
    text: '.数字炸弹',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgSoupOnly,
  });
  assert.equal(rBombDisabled.handled, false);

  const rHelpSoupOnly = mgr.handleIncomingMessage({
    text: '.桌游',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgSoupOnly,
  });
  assert.equal(rHelpSoupOnly.handled, true);
  assert.match(rHelpSoupOnly.publicReply, /海龟汤/);
  assert.doesNotMatch(rHelpSoupOnly.publicReply, /谁是卧底/);
  assert.doesNotMatch(rHelpSoupOnly.publicReply, /数字炸弹/);

  // 3. 开启 allowPrefixlessTrigger 后的精确免点号触发与防误触
  const cfgPrefixless = normalizeTabletopConfig({
    enabled: true,
    allowPrefixlessTrigger: true,
    enabledGames: { turtle_soup: true, undercover: true, number_bomb: true },
  });

  // 闲聊句子不应误触
  for (const chat of ['海龟汤好好玩', '今晚玩桌游吗', '炸弹', '上桌', '加入', '散桌']) {
    const rChat = mgr.handleIncomingMessage({
      text: chat,
      sessionKey,
      kind: 'group',
      userId: '1001',
      senderName: '甲',
      config: cfgPrefixless,
    });
    assert.equal(rChat.handled, false, `普通闲聊不应触发: ${chat}`);
  }

  // 免点号开海龟汤 -> 上桌 -> 提示 -> 散桌
  const rOpenSoup = mgr.handleIncomingMessage({
    text: '海龟汤',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgPrefixless,
  });
  assert.equal(rOpenSoup.handled, true);
  assert.match(rOpenSoup.publicReply, /海龟汤开桌/);

  const rJoin = mgr.handleIncomingMessage({
    text: '上桌',
    sessionKey,
    kind: 'group',
    userId: '1002',
    senderName: '乙',
    config: cfgPrefixless,
  });
  assert.equal(rJoin.handled, true);
  assert.match(rJoin.publicReply, /入座海龟汤/);

  const rHint = mgr.handleIncomingMessage({
    text: '提示',
    sessionKey,
    kind: 'group',
    userId: '1002',
    senderName: '乙',
    config: cfgPrefixless,
  });
  assert.equal(rHint.handled, true);
  assert.match(rHint.publicReply, /提示/);

  const rDisband = mgr.handleIncomingMessage({
    text: '散桌',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgPrefixless,
  });
  assert.equal(rDisband.handled, true);
  assert.match(rDisband.publicReply, /海龟汤散桌/);

  // 免点号开数字炸弹 + 完整流程
  const rOpenBomb = mgr.handleIncomingMessage({
    text: '数字炸弹 50',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgPrefixless,
  });
  assert.equal(rOpenBomb.handled, true);
  assert.match(rOpenBomb.publicReply, /1 ~ 50/);
  mgr.disbandTable(sessionKey);

  // 免点号开谁是卧底 -> 上桌 -> 发牌 -> 散桌
  const rOpenUc = mgr.handleIncomingMessage({
    text: '谁是卧底',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgPrefixless,
  });
  assert.equal(rOpenUc.handled, true);
  assert.match(rOpenUc.publicReply, /谁是卧底 · 开桌招人/);

  mgr.handleIncomingMessage({ text: '上桌', sessionKey, kind: 'group', userId: '1002', senderName: '乙', config: cfgPrefixless });
  mgr.handleIncomingMessage({ text: '上桌', sessionKey, kind: 'group', userId: '1003', senderName: '丙', config: cfgPrefixless });
  const rDeal = mgr.handleIncomingMessage({
    text: '发牌',
    sessionKey,
    kind: 'group',
    userId: '1001',
    senderName: '甲',
    config: cfgPrefixless,
  });
  assert.equal(rDeal.handled, true);
  assert.match(rDeal.publicReply, /发牌完毕/);
  mgr.disbandTable(sessionKey);

  console.log('TABLETOP_PER_GAME_AND_PREFIXLESS_TESTS_PASS');
} finally {
  mgr.close({ clearDisk: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
