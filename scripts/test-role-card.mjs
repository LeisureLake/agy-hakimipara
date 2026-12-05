// 人格卡按仿真模式取用（src/role-card.js）的离线单测。
// 保证：模式标记能被正确识别与剥离、未标记的老卡片行为不变、真实人格卡可用。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inspectRoleV2Filter, listRoleSnapshots, parseRoleSections, readRoleSnapshot, roleCharStats, roleSectionReport, saveRoleSnapshot, selectRoleText } from '../src/role-card.js';

const CARD = [
  '# 角色卡：测试',
  '',
  '## 一、你是谁',
  '- 你是群里的测试角色。',
  '',
  '## 二、分条方式 〔一代〕',
  '- 想分条就用空格分隔；想沉默就输出 [SILENT]。',
  '',
  '## 三、发言方式 〔二代〕',
  '- 用 qq_send_message 的数组分条，潜水走 qq_mark_read。',
  '',
  '## 四、说话风格',
  '- 简短、口语化。',
].join('\n');

test('模式标记能被识别，未标记的小节两种模式都注入', () => {
  const sections = parseRoleSections(CARD);
  const byHeading = Object.fromEntries(sections.filter((s) => s.heading).map((s) => [s.heading, s.mode]));
  assert.equal(byHeading['一、你是谁'], 'all');
  assert.equal(byHeading['二、分条方式'], 'v1');
  assert.equal(byHeading['三、发言方式'], 'v2');
  assert.equal(byHeading['四、说话风格'], 'all');
});

test('按模式筛选：只保留公共小节 + 该模式专属小节', () => {
  const v1 = selectRoleText(CARD, 'v1');
  const v2 = selectRoleText(CARD, 'v2');
  // 公共内容两边都有
  for (const text of [v1, v2]) {
    assert.match(text, /你是群里的测试角色/);
    assert.match(text, /简短、口语化/);
  }
  // 专属内容互不串场
  assert.match(v1, /空格分隔/);
  assert.doesNotMatch(v1, /qq_send_message/);
  assert.match(v2, /qq_send_message/);
  assert.doesNotMatch(v2, /\[SILENT\]/);
});

test('注入文本里不再残留模式标记', () => {
  assert.doesNotMatch(selectRoleText(CARD, 'v1'), /〔一代〕|〔二代〕/);
  assert.doesNotMatch(selectRoleText(CARD, 'v2'), /〔一代〕|〔二代〕/);
  // 标题保留但已清洗
  assert.match(selectRoleText(CARD, 'v2'), /## 三、发言方式\n/);
});

test('多种标记写法都认（[v1] / （reserved2） / 2 代）', () => {
  const card = [
    '## A [v1]', '- a',
    '## B （reserved2）', '- b',
    '## C 〔2 代〕', '- c',
    '## D [一代]', '- d',
  ].join('\n');
  const v1 = selectRoleText(card, 'v1');
  const v2 = selectRoleText(card, 'v2');
  assert.match(v1, /- a/); assert.match(v1, /- d/);
  assert.doesNotMatch(v1, /- b/); assert.doesNotMatch(v1, /- c/);
  assert.match(v2, /- b/); assert.match(v2, /- c/);
  assert.doesNotMatch(v2, /- a/); assert.doesNotMatch(v2, /- d/);
});

test('没有模式标记的老卡片：两种模式都完整注入（向后兼容）', () => {
  const legacy = '# 老卡\n\n- 性格：傲娇\n- 说话风格：简短';
  assert.equal(selectRoleText(legacy, 'v1'), legacy);
  assert.equal(selectRoleText(legacy, 'v2'), legacy);
});

test('标题之外的内容（前言）不受影响', () => {
  const card = '开头一句话\n\n## X 〔一代〕\n- x\n\n## Y\n- y';
  assert.match(selectRoleText(card, 'v2'), /开头一句话/);
  assert.doesNotMatch(selectRoleText(card, 'v2'), /- x/);
  assert.match(selectRoleText(card, 'v2'), /- y/);
});

test('统计与小节报告可用于控制台预览', () => {
  const stats = roleCharStats(CARD);
  assert.ok(stats.v1Only > 0 && stats.v2Only > 0, '应能统计出两代各自专属的字符数');
  assert.ok(stats.v1 < stats.total && stats.v2 < stats.total, '筛选后应短于原文');
  assert.notEqual(stats.v1, stats.v2, '两代内容不同，长度不应相等');
  const report = roleSectionReport(CARD, 'v1');
  const v2Section = report.find((r) => r.heading === '三、发言方式');
  assert.equal(v2Section.injected, false, '二代专属小节在一代下应标为不注入');
  const common = report.find((r) => r.heading === '一、你是谁');
  assert.equal(common.injected, true);
});

test('真实人格卡可用，且筛选不丢公共内容', () => {
  const file = new URL('../roles/小猫.md', import.meta.url);
  const raw = fs.readFileSync(file, 'utf8');
  const v2 = selectRoleText(raw, 'v2');
  const v1 = selectRoleText(raw, 'v1');
  assert.ok(v2.length > 0 && v1.length > 0);
  // 人设部分两种模式都必须保留
  for (const text of [v1, v2]) {
    assert.match(text, /小猫/);
    assert.match(text, /AI 味|去 AI 味/);
  }
  // 二代注入的文本里不应再出现一代的分条机制
  assert.doesNotMatch(v2, /空格分隔（例如|\[SILENT\]/);

  const broFile = new URL('../roles/贴吧老哥.md', import.meta.url);
  const broRaw = fs.readFileSync(broFile, 'utf8');
  assert.match(selectRoleText(broRaw, 'v2'), /贴吧老哥/);
  assert.doesNotMatch(selectRoleText(broRaw, 'v2'), /\[SILENT\]/);

  // 显式验证 Windows CRLF (\r\n) 换行符下标题与分代标记依然 100% 正常解析
  const crlfCard = raw.replace(/\r?\n/g, '\r\n');
  assert.doesNotMatch(selectRoleText(crlfCard, 'v2'), /空格分隔（例如|\[SILENT\]/);
});

test('inspectRoleV2Filter 精准识别一代指令行、〔一代〕小节与超上限截断行', () => {
  const sample = [
    '# 角色卡：标红测试',
    '## 说话规则',
    '- 平时保持简短口语化。',
    '- 想分条就用空格分句，不想理人就输出 [SILENT]。',
    '- 回复会自动转发到群里。',
    '## 一代老规则 〔一代〕',
    '- 这里整节只在旧版生效。',
    '## 回复示例',
    '- 你好 世界',
    '## 尾巴',
    '- 这行用来测试超上限截断。',
  ].join('\n');

  const fullReport = inspectRoleV2Filter(sample, { maxChars: 6000 });
  assert.equal(fullReport.gen1DirectiveCount, 2);
  assert.equal(fullReport.v1SectionLineCount, 2);
  assert.equal(fullReport.overLimitLineCount, 0);

  const gen1Lines = fullReport.filteredLines.filter((x) => x.status === 'gen1_directive');
  assert.deepEqual(gen1Lines.map((x) => x.lineNumber), [4, 5]);
  assert.ok(gen1Lines[0].matches.some((m) => /空格/.test(m)));
  assert.ok(gen1Lines[0].matches.some((m) => /SILENT/i.test(m)));
  assert.ok(gen1Lines[1].matches.some((m) => /回复会自动|自动转发/.test(m)));

  // 回复示例节里的中文空格不算一代指令整行过滤
  assert.equal(fullReport.lines[8].status, 'keep');

  // 超出字符上限时，末尾行标为 over_limit
  const shortReport = inspectRoleV2Filter(sample, { maxChars: 75 });
  assert.ok(shortReport.overLimitLineCount > 0, '超出注入上限时应标出 over_limit 行');
  assert.equal(shortReport.lines[shortReport.lines.length - 1].status, 'over_limit');
});

test('role-snapshots: 保存去重、数量裁剪、倒序列表、防路径穿越读取与回滚', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hakimi-role-snap-'));
  try {
    const s1 = saveRoleSnapshot(tmpRoot, '小猫', '# 版本1\n你是测试小猫', { reason: 'before_update', maxSnapshots: 3, nowMs: 1000 });
    assert.equal(s1.saved, true);

    // 完全相同的内容应自动去重跳过
    const dup = saveRoleSnapshot(tmpRoot, '小猫', '# 版本1\n你是测试小猫', { reason: 'before_update', maxSnapshots: 3, nowMs: 1500 });
    assert.equal(dup.saved, false);
    assert.equal(dup.skipped, 'duplicate');

    const s2 = saveRoleSnapshot(tmpRoot, '小猫', '# 版本2\n新设定', { reason: 'before_update', maxSnapshots: 3, nowMs: 2000 });
    const s3 = saveRoleSnapshot(tmpRoot, '小猫', '# 版本3\n再改一版', { reason: 'before_update', maxSnapshots: 3, nowMs: 3000 });
    const s4 = saveRoleSnapshot(tmpRoot, '小猫', '# 版本4\n终版', { reason: 'before_rollback', maxSnapshots: 3, nowMs: 4000 });
    assert.equal(s2.saved && s3.saved && s4.saved, true);

    const list = listRoleSnapshots(tmpRoot, '小猫');
    assert.equal(list.length, 3, '超出 maxSnapshots=3 时应自动淘汰最旧的 s1');
    assert.equal(list[0].id, s4.id);
    assert.equal(list[0].reason, 'before_rollback');

    const loaded = readRoleSnapshot(tmpRoot, '小猫', s2.id);
    assert.equal(loaded?.content, '# 版本2\n新设定');

    // 路径穿越攻击 ID 必须被安全拒绝
    assert.equal(readRoleSnapshot(tmpRoot, '小猫', '../../etc/passwd'), null);
    assert.equal(readRoleSnapshot(tmpRoot, '小猫', 'nonexistent_id_123'), null);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
