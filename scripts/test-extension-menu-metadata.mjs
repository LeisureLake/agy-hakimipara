#!/usr/bin/env node
/**
 * 验证扩展声明式菜单元数据协议（menuCommands / menuGroup / menuAliases）
 * 与按需只读 menuCatalog 注入（needsMenuCatalog: true），覆盖沙箱与进程内双模式。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExtensionManager } from '../src/extensions-loader.js';
import { normalizeMenuAliases, normalizeMenuCommands, normalizeMenuGroup } from '../src/extensions/menu-metadata.js';

// 1. 纯工具规范化与边界测试
assert.equal(normalizeMenuGroup('  娱乐\n互动  '), '娱乐 互动');
assert.deepEqual(normalizeMenuAliases(['人品', '人品', '运势', '']), ['人品', '运势']);
const normCmds = normalizeMenuCommands([
  { cmd: '人品', usage: '人品 / jrrp', desc: '测今日运气', scope: 'all' },
  { cmd: '/luck reset', desc: '重置今日人品', scope: 'group', ownerOnly: true },
  { cmd: '', desc: '空指令应被忽略' },
  { cmd: '无效scope', scope: 'unknown' },
]);
assert.equal(normCmds.length, 3);
assert.deepEqual(normCmds[0], { cmd: '人品', usage: '人品 / jrrp', desc: '测今日运气', scope: 'all' });
assert.deepEqual(normCmds[1], { cmd: '/luck reset', desc: '重置今日人品', scope: 'group', ownerOnly: true });
assert.deepEqual(normCmds[2], { cmd: '无效scope', scope: 'all' });

async function runSuite(sandbox) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ext-menu-${sandbox ? 'sbx' : 'inp'}-`));
  const extDir = path.join(tmpRoot, 'extensions');
  const stateDir = path.join(tmpRoot, 'state');
  fs.mkdirSync(extDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  // 目录扩展：在 extension.json 声明 menuCommands
  const luckDir = path.join(extDir, 'mock-luck');
  fs.mkdirSync(luckDir, { recursive: true });
  fs.writeFileSync(path.join(luckDir, 'extension.json'), JSON.stringify({
    id: 'mock-luck',
    name: '模拟今日人品',
    version: '1.0.0',
    description: '测今日人品',
    module: 'ops',
    author: 'tester',
    license: 'MIT',
    api: 1,
    capabilities: [],
    menuGroup: '娱乐互动',
    menuAliases: ['人品', '运势'],
    menuCommands: [
      { cmd: '人品', usage: '人品 / jrrp', desc: '抽今日运势', scope: 'all' },
      { cmd: '运气榜', desc: '查本群排行', scope: 'group' },
    ],
  }, null, 2));
  fs.writeFileSync(path.join(luckDir, 'index.mjs'), `
    export default {
      id: 'mock-luck',
      name: '模拟今日人品',
      version: '1.0.0',
      hooks: {
        onMessage: async (ctx) => {
          if (ctx.text === 'probe-no-catalog') {
            return { block: true, reply: 'hasCatalog=' + String('menuCatalog' in ctx) };
          }
          return { block: false };
        },
      },
    };
  `);

  // 单文件扩展：在 export default 声明 menuCommands
  fs.writeFileSync(path.join(extDir, 'mock-dice.mjs'), `
    export default {
      id: 'mock-dice',
      name: '模拟骰子',
      version: '1.0.0',
      menuGroup: '工具决策',
      menuAliases: ['骰子', 'roll'],
      menuCommands: [
        { cmd: '.r', usage: '.r 1d100', desc: '掷骰子', scope: 'all' },
      ],
      commands: {
        '/roll': async () => ({ handled: true, reply: '42' }),
      },
    };
  `);

  // 菜单消费插件：显式声明 needsMenuCatalog: true
  fs.writeFileSync(path.join(extDir, 'mock-menu.mjs'), `
    export default {
      id: 'mock-menu',
      name: '动态指令菜单',
      version: '1.0.0',
      needsMenuCatalog: true,
      menuGroup: '系统帮助',
      menuCommands: [
        { cmd: '菜单', desc: '查看已启用插件指令', scope: 'all' },
      ],
      commands: {
        '/menu': async (ctx) => ({
          handled: true,
          reply: JSON.stringify(ctx.menuCatalog || null),
        }),
      },
      hooks: {
        onMessage: async (ctx) => {
          if (ctx.text === '菜单') {
            return { block: true, reply: JSON.stringify(ctx.menuCatalog || null) };
          }
          return { block: false };
        },
      },
    };
  `);

  const mgr = createExtensionManager({
    extensionsDir: extDir,
    stateDir,
    sandbox,
    log: () => {},
  });

  try {
    const listed = await mgr.init();
    const luckMeta = listed.find((x) => x.id === 'mock-luck');
    const diceMeta = listed.find((x) => x.id === 'mock-dice');
    const menuMeta = listed.find((x) => x.id === 'mock-menu');
    assert.ok(luckMeta && diceMeta && menuMeta);
    assert.equal(luckMeta.menuGroup, '娱乐互动');
    assert.deepEqual(luckMeta.menuAliases, ['人品', '运势']);
    assert.equal(luckMeta.menuCommands.length, 2);
    assert.equal(diceMeta.menuCommands.length, 1);
    assert.equal(menuMeta.needsMenuCatalog, true);
    assert.equal(luckMeta.needsMenuCatalog, false);

    // 未声明 needsMenuCatalog 的插件不应收到 menuCatalog
    const probe = await mgr.runHook('onMessage', { text: 'probe-no-catalog' });
    assert.equal(probe.replies[0]?.reply, 'hasCatalog=false');

    // 声明 needsMenuCatalog: true 的插件通过 onMessage 收到实时目录
    const hookRes = await mgr.runHook('onMessage', { text: '菜单' });
    const hookCat = JSON.parse(hookRes.replies[0]?.reply || 'null');
    assert.ok(Array.isArray(hookCat));
    assert.deepEqual(hookCat.map((x) => x.id).sort(), ['mock-dice', 'mock-luck', 'mock-menu']);
    assert.equal(hookCat.find((x) => x.id === 'mock-luck').menuCommands[0].cmd, '人品');
    assert.deepEqual(hookCat.find((x) => x.id === 'mock-dice').commands, ['/roll']);

    // 通过 /menu 命令与 testCommand 也能收到实时目录
    const cmdRes = await mgr.runCommand('/menu', {});
    assert.equal(cmdRes.handled, true);
    assert.equal(JSON.parse(cmdRes.reply).length, 3);

    const testRes = await mgr.testCommand('mock-menu', '/menu', {});
    assert.equal(testRes.ok, true);
    assert.equal(JSON.parse(testRes.reply).length, 3);

    // 停用 mock-dice 后，menuCatalog 自动剔除 mock-dice
    mgr.setEnabled('mock-dice', false);
    const afterDisable = await mgr.runCommand('/menu', {});
    const idsAfterDisable = JSON.parse(afterDisable.reply).map((x) => x.id).sort();
    assert.deepEqual(idsAfterDisable, ['mock-luck', 'mock-menu']);

    // 重新启用 mock-dice 后，menuCatalog 自动恢复
    mgr.setEnabled('mock-dice', true);
    const afterEnable = await mgr.runCommand('/menu', {});
    const idsAfterEnable = JSON.parse(afterEnable.reply).map((x) => x.id).sort();
    assert.deepEqual(idsAfterEnable, ['mock-dice', 'mock-luck', 'mock-menu']);
  } finally {
    await mgr.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

await runSuite(false);
await runSuite(true);
console.log('EXTENSION_MENU_METADATA_TESTS_PASS');
