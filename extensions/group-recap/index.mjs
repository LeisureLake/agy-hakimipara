/**
 * 群聊年度/月度战绩总结 (group-recap v1.0.0)
 *
 * 严格遵循 AGY HakimiPara 5.0 规范：
 * 1. 仅在明确 QQ 群聊（qq:group:<id> / group:<id>）内生效，私聊/桌宠/跨群零读取；
 * 2. 以只读模式打开本群 memory-v2.sqlite 与 slang.json，不建表、不写库、不锁生产；
 * 3. 自然语言提示词（onBeforeWake）命中年度/月度/战绩盘点时按需注入 ≤480 字真实统计；
 * 4. 平时普通聊天 0 毫秒、0 字节返回；同时提供 /年度总结、/月度总结、/战绩榜 0-Token 指令。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIBLING_STATE_DIR = path.resolve(PLUGIN_DIR, '..', '..', 'state');

const NATURAL_TRIGGER_RE =
  /(?:(?:年度|年终|月度|本月|上月|上个月|今年|去年|近?\d{1,3}天|\d{4}年?)\s*.*(?:总结|战绩|盘点|排行|榜单|报告|回顾|水群王|话痨|最活跃))|(?:(?:总结|盘点|统计|回顾)(?:一下|下|个)?\s*.*(?:群友|本群|群里|战绩|排行|活跃|年度|年终|月度))/i;

function parseGroupId(sessionKey) {
  const m = /^(?:qq:)?group:([1-9]\d{4,18})$/.exec(String(sessionKey || '').trim());
  return m ? m[1] : '';
}

function resolveStateDir(config, ctx) {
  const candidates = [
    ctx?.stateDir,
    config?.stateDir,
    SIBLING_STATE_DIR,
    process.env.QQ_CAT_STATE_DIR,
    process.env.HAKIMI_STATE_DIR,
    process.env.QQ_CAT_DATA_DIR ? path.join(process.env.QQ_CAT_DATA_DIR, 'state') : '',
  ]
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'memory-v2.sqlite'))) return dir;
  }
  return candidates[0] || '';
}

/** 按自然语言或指令参数解析统计时间窗口（东八区口径）。 */
export function parseRecapWindow(text, nowMs = Date.now()) {
  const raw = String(text || '').trim();
  const bjOffset = 8 * 3600_000;
  const nowBj = new Date(nowMs + bjOffset);
  const curYear = nowBj.getUTCFullYear();
  const curMonth = nowBj.getUTCMonth(); // 0-11

  const yearMatch = /\b(20\d{2})\s*年?/.exec(raw);
  if (yearMatch) {
    const y = Number(yearMatch[1]);
    return {
      label: `${y}年度`,
      startMs: Date.UTC(y, 0, 1) - bjOffset,
      endMs: Date.UTC(y + 1, 0, 1) - bjOffset,
    };
  }
  if (/去年/.test(raw)) {
    const y = curYear - 1;
    return {
      label: `${y}年度`,
      startMs: Date.UTC(y, 0, 1) - bjOffset,
      endMs: Date.UTC(y + 1, 0, 1) - bjOffset,
    };
  }
  if (/年度|年终/.test(raw)) {
    // 元旦前 15 天默认盘点上一年，其余时间盘点当年
    const isEarlyJan = curMonth === 0 && nowBj.getUTCDate() <= 15;
    const y = /今年/.test(raw) ? curYear : isEarlyJan ? curYear - 1 : curYear;
    return {
      label: `${y}年度`,
      startMs: Date.UTC(y, 0, 1) - bjOffset,
      endMs: Date.UTC(y + 1, 0, 1) - bjOffset,
    };
  }
  if (/上个?月/.test(raw)) {
    const y = curMonth === 0 ? curYear - 1 : curYear;
    const m = curMonth === 0 ? 11 : curMonth - 1;
    return {
      label: `${y}年${m + 1}月`,
      startMs: Date.UTC(y, m, 1) - bjOffset,
      endMs: Date.UTC(y, m + 1, 1) - bjOffset,
    };
  }
  if (/本月|月度|这个月/.test(raw)) {
    return {
      label: `${curYear}年${curMonth + 1}月`,
      startMs: Date.UTC(curYear, curMonth, 1) - bjOffset,
      endMs: nowMs + 1000,
    };
  }
  const dayMatch = /(\d{1,3})\s*天/.exec(raw);
  const days = dayMatch ? Math.max(1, Math.min(365, Number(dayMatch[1]))) : 30;
  return {
    label: `近${days}天`,
    startMs: nowMs - days * 86_400_000,
    endMs: nowMs + 1000,
  };
}

function sanitizeLabel(text, maxLen = 20) {
  return String(text || '')
    .replace(/[\r\n\t\[\]<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function loadGroupSlangTerms(stateDir, groupId, limit = 5) {
  const file = path.join(stateDir, 'slang.json');
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
    const scopes = new Set([`qq:group:${groupId}`, `group:${groupId}`]);
    return list
      .filter((e) => e && e.status === 'confirmed' && scopes.has(String(e.scope || '').toLowerCase()) && e.content)
      .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0))
      .slice(0, limit)
      .map((e) => sanitizeLabel(e.content, 16))
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** 只读查询单个群在指定时间窗口内的统计数据（绝不跨群、绝不输出 user_id）。 */
export function queryGroupRecapStats({
  stateDir,
  groupId,
  startMs,
  endMs,
  topMembers = 5,
  maxFacts = 5,
}) {
  const dbPath = path.join(stateDir, 'memory-v2.sqlite');
  if (!groupId || !stateDir || !fs.existsSync(dbPath)) return null;

  const s1 = `qq:group:${groupId}`;
  const s2 = `group:${groupId}`;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS total, COUNT(DISTINCT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友')) AS activeMembers
         FROM raw_events
         WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?`,
      )
      .get(s1, s2, startMs, endMs);

    const topRows = db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友') AS name, COUNT(*) AS cnt
         FROM raw_events
         WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?
         GROUP BY name
         ORDER BY cnt DESC, name ASC
         LIMIT ?`,
      )
      .all(s1, s2, startMs, endMs, Math.max(1, Math.min(10, Number(topMembers) || 5)));

    const peakRow = db
      .prepare(
        `SELECT CAST(((created_at + 28800000) / 3600000) % 24 AS INTEGER) AS hr, COUNT(*) AS cnt
         FROM raw_events
         WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ? AND created_at < ?
         GROUP BY hr
         ORDER BY cnt DESC
         LIMIT 1`,
      )
      .get(s1, s2, startMs, endMs);

    let factRows = db
      .prepare(
        `SELECT content, importance, hits
         FROM memory_facts
         WHERE scope IN (?, ?)
           AND COALESCE(archived, 0) = 0
           AND COALESCE(no_inject, 0) = 0
           AND COALESCE(visibility, 'public') <> 'dm'
           AND updated_at >= ? AND updated_at < ?
         ORDER BY importance DESC, hits DESC, updated_at DESC
         LIMIT ?`,
      )
      .all(s1, s2, startMs, endMs, Math.max(1, Math.min(8, Number(maxFacts) || 5)));

    // 若所选窗口内无新写入事实，回退取本群公开高光长期记忆（仍严格限本群且排除 dm）
    if (!factRows.length) {
      factRows = db
        .prepare(
          `SELECT content, importance, hits
           FROM memory_facts
           WHERE scope IN (?, ?)
             AND COALESCE(archived, 0) = 0
             AND COALESCE(no_inject, 0) = 0
             AND COALESCE(visibility, 'public') <> 'dm'
           ORDER BY importance DESC, hits DESC, updated_at DESC
           LIMIT ?`,
        )
        .all(s1, s2, Math.max(1, Math.min(8, Number(maxFacts) || 5)));
    }

    let totalMessages = Number(totalRow?.total) || 0;
    let activeMembers = Number(totalRow?.activeMembers) || 0;
    let membersList = topRows.map((r) => ({ name: sanitizeLabel(r.name, 20), count: Number(r.cnt) || 0 }));
    let fallbackProfileMode = false;

    // 若该时段 raw_events 已被清理或为空，回退只读本群 member_profiles 累计群友战绩（绝不读 dm_* 字段与 user_id）
    if (totalMessages === 0) {
      try {
        const profSummary = db
          .prepare(
            `SELECT SUM(COALESCE(msg_count, 0)) AS totalMsgs, COUNT(*) AS activeCnt
             FROM member_profiles
             WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)`,
          )
          .get(String(groupId));
        const profRows = db
          .prepare(
            `SELECT COALESCE(NULLIF(TRIM(nickname), ''), '匿名群友') AS name,
                    COALESCE(msg_count, 0) AS msgs,
                    COALESCE(interaction_count, 0) AS inters,
                    COALESCE(summary, '') AS summary
             FROM member_profiles
             WHERE group_id = ? AND (COALESCE(msg_count, 0) > 0 OR COALESCE(interaction_count, 0) > 0)
             ORDER BY msgs DESC, inters DESC, name ASC
             LIMIT ?`,
          )
          .all(String(groupId), Math.max(1, Math.min(10, Number(topMembers) || 5)));
        if (profRows.length > 0) {
          fallbackProfileMode = true;
          totalMessages = Number(profSummary?.totalMsgs) || profRows.reduce((s, r) => s + (Number(r.msgs) || Number(r.inters) || 0), 0);
          activeMembers = Number(profSummary?.activeCnt) || profRows.length;
          membersList = profRows.map((r) => ({
            name: sanitizeLabel(r.name, 20),
            count: Number(r.msgs) || Number(r.inters) || 0,
            summary: sanitizeLabel(r.summary, 28),
          }));
        }
      } catch {
        // 旧库无 member_profiles 表时静默忽略
      }
    }

    const slangs = loadGroupSlangTerms(stateDir, groupId, 5);
    return {
      totalMessages,
      activeMembers,
      topMembers: membersList,
      peakHour: peakRow && peakRow.hr != null ? Number(peakRow.hr) : null,
      highlights: factRows.map((r) => sanitizeLabel(r.content, 48)).filter(Boolean),
      slangs,
      fallbackProfileMode,
    };
  } finally {
    db.close();
  }
}

export function formatRecapCard(label, stats) {
  if (!stats || (stats.totalMessages === 0 && stats.highlights.length === 0 && !stats.topMembers?.length)) {
    return `📊 本群【${label}】暂无足够本地聊天记录或记忆存档。`;
  }
  const scopeNote = stats.fallbackProfileMode ? ' · 累计档案战绩' : '';
  const lines = [`📊 本群【${label}${scopeNote}】战绩统计`];
  if (stats.totalMessages > 0) {
    const peak = stats.peakHour != null ? `｜最活跃时段 ${String(stats.peakHour).padStart(2, '0')}:00` : '';
    lines.push(`累计发言 ${stats.totalMessages} 条｜活跃群友 ${stats.activeMembers} 人${peak}`);
  }
  if (stats.topMembers.length) {
    const rank = stats.topMembers
      .map((m, i) => `${i + 1}.${m.name}(${m.count}条${m.summary ? `·${m.summary}` : ''})`)
      .join('、');
    lines.push(`🏆 话痨榜：${rank}`);
  }
  if (stats.highlights.length) {
    lines.push(`✨ 本群高光记忆：${stats.highlights.map((h) => `「${h}」`).join('；')}`);
  }
  if (stats.slangs.length) {
    lines.push(`💬 本群高频黑话：${stats.slangs.join(' / ')}`);
  }
  return lines.join('\n');
}

export function formatRecapPrompt(label, stats) {
  const card = formatRecapCard(label, stats);
  return [
    `【群聊战绩总结数据 · 仅限本群 · ${label}】`,
    card.slice(0, 400),
    '请结合当前角色卡人设用风趣自然的口吻给群友做这份总结（不要说“懒得翻”，也不要变客服腔），严格依据以上真实数据，严禁编造数据外的人名、数字或事件。',
  ].join('\n');
}

export function createExtension() {
  return {
    id: 'group-recap',
    name: '群聊年度/月度战绩总结',
    version: '1.0.2',
    settings: [
      {
        key: 'enabled',
        label: '启用群聊战绩总结',
        type: 'boolean',
        default: true,
        description: '开启后支持在 QQ 群通过自然语言或 /年度总结 等指令盘点本群战绩。',
      },
      {
        key: 'allowNaturalTrigger',
        label: '允许自然语言自动触发（提示词注入）',
        type: 'boolean',
        default: true,
        description: '群友说“总结一下2026年群友战绩”“本月谁最话痨”时自动统计并交给猫猫用人设锐评。',
      },
      {
        key: 'topMembers',
        label: '排行榜显示人数',
        type: 'number',
        default: 5,
        description: '话痨榜最多展示的群友人数（1~10）。',
      },
      {
        key: 'maxFacts',
        label: '高光记忆条数上限',
        type: 'number',
        default: 5,
        description: '本群高光记忆最多引用的条数（1~8）。',
      },
    ],
    commands: {
      '/年度总结': ({ args, sessionKey, config, stateDir }) => {
        if (config?.enabled === false) return {};
        const gid = parseGroupId(sessionKey);
        if (!gid) return { handled: true, reply: '该指令仅支持在 QQ 群聊中使用，以保障单群隐私隔离。' };
        const win = parseRecapWindow(args ? `${args} 年度总结` : '年度总结');
        const stats = queryGroupRecapStats({
          stateDir: resolveStateDir(config, { stateDir }),
          groupId: gid,
          startMs: win.startMs,
          endMs: win.endMs,
          topMembers: config?.topMembers,
          maxFacts: config?.maxFacts,
        });
        return { handled: true, reply: formatRecapCard(win.label, stats) };
      },
      '/月度总结': ({ args, sessionKey, config, stateDir }) => {
        if (config?.enabled === false) return {};
        const gid = parseGroupId(sessionKey);
        if (!gid) return { handled: true, reply: '该指令仅支持在 QQ 群聊中使用，以保障单群隐私隔离。' };
        const win = parseRecapWindow(args ? `${args} 月度总结` : '本月总结');
        const stats = queryGroupRecapStats({
          stateDir: resolveStateDir(config, { stateDir }),
          groupId: gid,
          startMs: win.startMs,
          endMs: win.endMs,
          topMembers: config?.topMembers,
          maxFacts: config?.maxFacts,
        });
        return { handled: true, reply: formatRecapCard(win.label, stats) };
      },
      '/战绩榜': ({ args, sessionKey, config, stateDir }) => {
        if (config?.enabled === false) return {};
        const gid = parseGroupId(sessionKey);
        if (!gid) return { handled: true, reply: '该指令仅支持在 QQ 群聊中使用，以保障单群隐私隔离。' };
        const win = parseRecapWindow(args ? `${args}天` : '30天');
        const stats = queryGroupRecapStats({
          stateDir: resolveStateDir(config, { stateDir }),
          groupId: gid,
          startMs: win.startMs,
          endMs: win.endMs,
          topMembers: config?.topMembers,
          maxFacts: config?.maxFacts,
        });
        return { handled: true, reply: formatRecapCard(win.label, stats) };
      },
    },
    hooks: {
      onBeforeWake({ sessionKey, recentUserText, text, rawText, config, stateDir }) {
        if (config?.enabled === false || config?.allowNaturalTrigger === false) return {};
        const gid = parseGroupId(sessionKey);
        if (!gid) return {};
        const queryText = String(recentUserText || text || rawText || '').trim();
        if (!queryText || !NATURAL_TRIGGER_RE.test(queryText)) return {};
        try {
          const win = parseRecapWindow(queryText);
          const stats = queryGroupRecapStats({
            stateDir: resolveStateDir(config, { stateDir }),
            groupId: gid,
            startMs: win.startMs,
            endMs: win.endMs,
            topMembers: config?.topMembers,
            maxFacts: config?.maxFacts,
          });
          if (!stats) return {};
          return { extraPrompt: formatRecapPrompt(win.label, stats) };
        } catch {
          return {};
        }
      },
    },
  };
}

export default createExtension();
