import {
  clearAllCaches,
  ensureAugmentBoardForSnapshot,
  getSnapshotMeta,
  queryAugmentWithBudget,
  queryHeroAugmentWithBudget,
  queryHeroWithBudget,
  queryMultiAugmentsWithBudget,
  queryMultiHeroesWithBudget,
  resolveAugment,
  resolveAugmentList,
  resolveChampion,
  resolveChampionList,
  resolveHeroAugmentCombo,
  scheduleBackgroundWarmup,
} from './haidou-client.mjs';

const HOOK_BUDGET_MS = 950;
const ACTION_BUDGET_MS = 9000;

scheduleBackgroundWarmup();

function extractTextAfterSelfAt(rawText, mentions = []) {
  let s = String(rawText || '').trim();
  if (!s) return '';

  const selfMentions = Array.isArray(mentions) ? mentions.filter((m) => m && m.isSelf) : [];
  for (const m of selfMentions) {
    const nm = String(m.name || '').trim();
    if (nm) {
      const esc = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(`^@${esc}\\s*`, 'i'), '').trim();
    }
  }

  // 兜底去掉所有前导 @xxx（或纯 @）
  while (/^@[^\s]+\s*/.test(s)) {
    const rest = s.replace(/^@[^\s]+\s*/, '').trim();
    if (rest === s) break;
    s = rest;
  }
  return s.trim();
}

function hasSelfMention(mentions = []) {
  return Array.isArray(mentions) && mentions.some((m) => m && m.isSelf === true);
}

async function handleHeroQuery(hero, { budgetMs = HOOK_BUDGET_MS, forceRefresh = false } = {}) {
  try {
    return await queryHeroWithBudget(hero, { budgetMs, forceRefresh });
  } catch (err) {
    return {
      ok: false,
      reply: `😿 查询【${hero.name}】海斗榜数据失败了：${err?.message || '网络异常'}`,
    };
  }
}

async function handleAugmentQuery(aug, { budgetMs = HOOK_BUDGET_MS, forceRefresh = false } = {}) {
  try {
    return await queryAugmentWithBudget(aug, { budgetMs, forceRefresh });
  } catch (err) {
    return {
      ok: false,
      reply: `😿 查询海克斯【${aug.name}】胜率排行失败了：${err?.message || '网络异常'}`,
    };
  }
}

async function handleHeroAugmentQuery(hero, aug, { budgetMs = HOOK_BUDGET_MS, forceRefresh = false } = {}) {
  try {
    return await queryHeroAugmentWithBudget(hero, aug, { budgetMs, forceRefresh });
  } catch (err) {
    return {
      ok: false,
      reply: `😿 查询【${hero.name} × ${aug.name}】数据失败了：${err?.message || '网络异常'}`,
    };
  }
}

async function resolveAndQuery(rawQuery, { strict = true, budgetMs = HOOK_BUDGET_MS } = {}) {
  const combo = resolveHeroAugmentCombo(rawQuery, { strict });
  if (combo) {
    const res = await handleHeroAugmentQuery(combo.hero, combo.augment, { budgetMs });
    return {
      matched: true,
      kind: 'hero_augment',
      targetName: `${combo.hero.name} × ${combo.augment.name}`,
      res,
      historySummary: `查询【${combo.hero.name} × ${combo.augment.name}】胜率与偏向出装`,
    };
  }

  const hero = resolveChampion(rawQuery, { strict });
  if (hero) {
    const res = await handleHeroQuery(hero, { budgetMs });
    return {
      matched: true,
      kind: 'hero',
      targetName: hero.name,
      res,
      historySummary: `查询海克斯大乱斗【${hero.name}】推荐`,
    };
  }
  const aug = resolveAugment(rawQuery, { strict });
  if (aug) {
    const res = await handleAugmentQuery(aug, { budgetMs });
    return {
      matched: true,
      kind: 'augment',
      targetName: aug.name,
      res,
      historySummary: `查询海克斯【${aug.name}】Top10 英雄`,
    };
  }
  const multiHeroes = resolveChampionList(rawQuery, { strict });
  if (multiHeroes) {
    let res;
    try {
      res = await queryMultiHeroesWithBudget(multiHeroes, { budgetMs });
    } catch (err) {
      res = { ok: false, reply: `😿 对比英雄胜率失败了：${err?.message || '网络异常'}` };
    }
    return {
      matched: true,
      kind: 'multi_heroes',
      targetName: multiHeroes.map((h) => h.name).join(' / '),
      res,
      historySummary: `对比【${multiHeroes.map((h) => h.name).join('、')}】海克斯大乱斗胜率`,
    };
  }
  const multiAugs = resolveAugmentList(rawQuery, { strict });
  if (multiAugs) {
    let res;
    try {
      res = await queryMultiAugmentsWithBudget(multiAugs, { budgetMs });
    } catch (err) {
      res = { ok: false, reply: `😿 对比海克斯胜率失败了：${err?.message || '网络异常'}` };
    }
    return {
      matched: true,
      kind: 'multi_augments',
      targetName: multiAugs.map((a) => a.name).join(' / '),
      res,
      historySummary: `对比【${multiAugs.map((a) => a.name).join('、')}】胜率`,
    };
  }
  return { matched: false };
}

async function runSlashQuery(rawText, cmdName = '/海克斯') {
  const arg = String(rawText || '').replace(/^\/(?:海克斯|hx)\s*/i, '').trim();
  if (!arg) {
    return {
      handled: true,
      reply: `用法：${cmdName} <英雄名 | 海克斯名 | 英雄 海克斯>（群里直接 @猫猫 即可），例如：${cmdName} ez、${cmdName} 珠光护手、${cmdName} ez 亮出你的剑`,
    };
  }
  const hit = await resolveAndQuery(arg, { strict: false, budgetMs: HOOK_BUDGET_MS });
  if (!hit.matched) {
    return {
      handled: true,
      reply: `没找到对应的英雄或海克斯「${arg}」哦，试试正式名称或常见外号（如：ez、亚索、珠光护手、ez 亮出你的剑）。`,
    };
  }
  return { handled: true, reply: hit.res.reply };
}

export default {
  id: 'haidou-hex',
  name: '大乱斗海克斯推荐',
  version: '1.3.0',
  description: '基于 haidoubang.com 统计数据，0-Token 秒回 LOL 海克斯大乱斗推荐：查英雄、查海克斯 Top10 英雄，或查指定「英雄 海克斯」胜率与偏向出装。',
  menuGroup: '实用工具',
  menuAliases: ['海克斯', '海斗', 'hx'],
  menuCommands: [
    {
      cmd: '@猫猫 英雄名/海克斯名',
      usage: '@猫猫 <英雄名 | 海克斯名 | 英雄 海克斯>',
      desc: '群聊 @机器人：查单英雄出装、单海克斯 Top10 英雄，或「英雄 海克斯」胜率与偏向出装（0-Token）',
      scope: 'group',
    },
    {
      cmd: '/海克斯',
      usage: '/海克斯 <英雄名 | 海克斯名 | 英雄 海克斯> 或 /hx <参数>',
      desc: '手动指令查询（支持全拼/缩写）',
      scope: 'all',
    },
  ],
  settings: [
    {
      key: 'enableMentionTrigger',
      label: '群聊 @猫猫 + 英雄名/海克斯名 自动秒回',
      type: 'boolean',
      default: true,
      description: '开启后，群友 @机器人 并带英雄名、海克斯名或「英雄 海克斯」时直接 0-Token 回复。',
    },
    {
      key: 'allowPrivatePlainHero',
      label: '私聊直接发英雄名/海克斯名也自动触发',
      type: 'boolean',
      default: false,
      description: '默认关闭防误触；私聊随时可用 /海克斯 或 /hx 指令查询。',
    },
  ],
  commands: {
    '/海克斯': ({ text }) => runSlashQuery(text, '/海克斯'),
    '/hx': ({ text }) => runSlashQuery(text, '/hx'),
  },
  hooks: {
    onMessage: async ({ kind, text, mentions, config }) => {
      const raw = String(text || '').trim();
      if (!raw) return { block: false };

      if (kind === 'group') {
        if (config?.enableMentionTrigger === false) return { block: false };
        if (!hasSelfMention(mentions)) return { block: false };
        const afterAt = extractTextAfterSelfAt(raw, mentions);
        if (!afterAt) return { block: false };

        const hit = await resolveAndQuery(afterAt, { strict: true, budgetMs: HOOK_BUDGET_MS });
        if (!hit.matched) return { block: false };

        return {
          block: true,
          reply: hit.res.reply,
          recordToHistory: true,
          historySummary: hit.historySummary,
        };
      }

      if (kind === 'private' && config?.allowPrivatePlainHero === true) {
        const hit = await resolveAndQuery(raw, { strict: true, budgetMs: HOOK_BUDGET_MS });
        if (!hit.matched) return { block: false };
        return {
          block: true,
          reply: hit.res.reply,
          recordToHistory: true,
          historySummary: hit.historySummary,
        };
      }

      return { block: false };
    },
  },
  actions: {
    queryHero: {
      label: '试查英雄推荐',
      description: '输入英雄名或外号测试海斗榜推荐结果',
      timeoutMs: 12000,
      run: async ({ payload }) => {
        const query = String(payload?.hero || payload?.name || 'ez').trim();
        const hero = resolveChampion(query, { strict: false });
        if (!hero) return { ok: false, error: `未识别英雄：${query}` };
        return handleHeroQuery(hero, { budgetMs: ACTION_BUDGET_MS, forceRefresh: payload?.forceRefresh === true });
      },
    },
    queryAugment: {
      label: '试查海克斯 Top10 英雄',
      description: '输入海克斯名称或俗称测试胜率前十英雄榜单',
      timeoutMs: 12000,
      run: async ({ payload }) => {
        const query = String(payload?.augment || payload?.name || '珠光护手').trim();
        const aug = resolveAugment(query, { strict: false });
        if (!aug) return { ok: false, error: `未识别海克斯：${query}` };
        return handleAugmentQuery(aug, { budgetMs: ACTION_BUDGET_MS, forceRefresh: payload?.forceRefresh === true });
      },
    },
    queryHeroAugment: {
      label: '试查英雄 × 海克斯胜率与出装',
      description: '输入英雄与海克斯测试对应胜率及偏向出装',
      timeoutMs: 12000,
      run: async ({ payload }) => {
        const heroQ = String(payload?.hero || 'ez').trim();
        const augQ = String(payload?.augment || '亮出你的剑').trim();
        const hero = resolveChampion(heroQ, { strict: false });
        if (!hero) return { ok: false, error: `未识别英雄：${heroQ}` };
        const aug = resolveAugment(augQ, { strict: false });
        if (!aug) return { ok: false, error: `未识别海克斯：${augQ}` };
        return handleHeroAugmentQuery(hero, aug, { budgetMs: ACTION_BUDGET_MS, forceRefresh: payload?.forceRefresh === true });
      },
    },
    refreshIndex: {
      label: '刷新版本快照索引',
      description: '强制拉取 haidoubang.com 最新版本、快照 ID 与海克斯榜目录',
      timeoutMs: 10000,
      run: async () => {
        const prev = await getSnapshotMeta().catch(() => null);
        const meta = await getSnapshotMeta({ forceRefresh: true });
        await ensureAugmentBoardForSnapshot(meta, { forceRefresh: true }).catch(() => {});
        if (meta?.snapshotId && meta.snapshotId !== prev?.snapshotId) {
          scheduleBackgroundWarmup({ delayMs: 500, force: true });
        }
        return { ok: true, meta };
      },
    },
    clearCache: {
      label: '清空本地海斗榜缓存',
      description: '清空插件内存与磁盘缓存',
      run: async () => {
        clearAllCaches();
        scheduleBackgroundWarmup({ delayMs: 500, force: true });
        return { ok: true, cleared: true };
      },
    },
  },
};
