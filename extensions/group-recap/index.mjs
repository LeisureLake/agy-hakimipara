/**
 * 群聊年度/月度战绩总结 v2.0.0（5.0 专属高颜值长图海报版）
 * - 通过宿主只读租约 RPC getGroupRecapStats 获取本群多维聚合统计（绝不越权读私聊/跨群）；
 * - 优先通过本机 Chrome/Edge 无头渲染高清 PNG 长图，自动适配 3000ms 命令预算；
 * - 无浏览器或发图失败时自动降级为精美排版纯文本。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRecapPosterHtml } from './poster-html.mjs';
import {
  findBrowserExecutable,
  isLoopbackHttpUrl,
  renderHtmlToPng,
  sendOneBotGroupImage,
  sendOneBotGroupText,
} from './render-browser.mjs';

const EXT_DIR = path.dirname(fileURLToPath(import.meta.url));

const NATURAL_TRIGGER_RE =
  /(?:年度总结|年终总结|月度总结|群聊总结|战绩总结|战绩榜|年度报告|群聊报告|群友战绩|水群榜|谁最话痨|谁是龙王)|(?:年度|年终|今年|去年|20\d{2}年?|本月|这个月|上个月|上月|最近|近期|群聊|本群|群友).{0,10}(?:战绩|总结|盘点|报告|排行|榜单|龙王|话痨|水群|活跃|回顾)|(?:总结|盘点|回顾|统计|看看).{0,10}(?:20\d{2}年?|今年|去年|本月|上月|本群|群聊|群友).{0,8}(?:战绩|聊天|发言|排行|活跃|数据|报告)/i;

const FAST_BUDGET_MS = 1700;
const recentPosterSent = new Map();

function parseGroupId(sessionKey) {
  const m = /^(?:qq:)?group:([1-9]\d{4,18})$/.exec(String(sessionKey || '').trim());
  return m ? m[1] : '';
}

function parseThemeArg(raw, fallback = 'editorial') {
  const s = String(raw || '').toLowerCase();
  if (/赛博|暗黑|深色|cyber|dark/.test(s)) return 'cyber';
  if (/杂志|极简|清新|magazine|light/.test(s)) return 'magazine';
  if (/报刊|复古|典藏|editorial|paper/.test(s)) return 'editorial';
  return fallback || 'editorial';
}

function parseTimeWindow(kind, rawArg, now = new Date()) {
  const arg = String(rawArg || '').trim();
  const tzOffsetMs = 8 * 3600 * 1000;
  const bjNow = new Date(now.getTime() + tzOffsetMs);
  const curYear = bjNow.getUTCFullYear();
  const curMonth = bjNow.getUTCMonth();

  const bjRange = (y1, m1, d1, y2, m2, d2, label) => ({
    label,
    startMs: Date.UTC(y1, m1, d1, 0, 0, 0) - tzOffsetMs,
    endMs: Date.UTC(y2, m2, d2, 0, 0, 0) - tzOffsetMs,
  });

  if (kind === 'year') {
    const yearMatch = arg.match(/\b(20\d{2})\b/);
    let targetYear = curYear;
    if (yearMatch) targetYear = Number(yearMatch[1]);
    else if (/去年/.test(arg)) targetYear = curYear - 1;
    else if (!/今年/.test(arg) && curMonth === 0 && bjNow.getUTCDate() <= 15) targetYear = curYear - 1;
    return bjRange(targetYear, 0, 1, targetYear + 1, 0, 1, `${targetYear}年度`);
  }
  if (kind === 'month') {
    if (/上个?月/.test(arg)) {
      const y = curMonth === 0 ? curYear - 1 : curYear;
      const m = curMonth === 0 ? 11 : curMonth - 1;
      return bjRange(y, m, 1, curYear, curMonth, 1, `${y}年${m + 1}月`);
    }
    return bjRange(curYear, curMonth, 1, curYear, curMonth + 1, 1, `${curYear}年${curMonth + 1}月`);
  }
  const daysMatch = arg.match(/\b(\d{1,3})\b/);
  const days = Math.max(1, Math.min(365, Number(daysMatch?.[1] || 30)));
  return { label: `近${days}天`, startMs: now.getTime() - days * 86_400_000, endMs: now.getTime() + 1000 };
}

function inferWindowFromText(text, now = new Date()) {
  const t = String(text || '');
  const yearMatch = t.match(/(20\d{2})\s*年?/);
  if (yearMatch) return parseTimeWindow('year', yearMatch[1], now);
  if (/去年|年度|年终|今年/.test(t)) return parseTimeWindow('year', t, now);
  if (/上个?月|本月|这个月|月度/.test(t)) return parseTimeWindow('month', t, now);
  const daysMatch = t.match(/(\d{1,3})\s*天/);
  if (daysMatch) return parseTimeWindow('days', daysMatch[1], now);
  return parseTimeWindow('days', '30', now);
}

function formatTextFallback(stats, win) {
  if (!stats || (!stats.totalMessages && !stats.topMembers?.length)) {
    return `📊 本群【${win.label}】暂无足够本地聊天记录或记忆存档。`;
  }
  const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣'];
  const lines = [
    `📊 本群【${win.label}】战绩盘点`,
    `━━━━━━━━━━━━━━━━━━`,
    `💬 发言：${stats.totalMessages} 条 · ✍️ 字数：${stats.totalChars || 0} 字`,
    `👥 活跃群友：${stats.activeMembers} 人 · 📅 活跃天数：${stats.activeDays || 0} 天`,
  ];
  if (stats.peakHour !== null && stats.peakHour !== undefined) {
    lines.push(`⏰ 黄金活跃档：${String(stats.peakHour).padStart(2, '0')}:00 左右`);
  }
  if (stats.topMembers?.length) {
    lines.push('', '🏆 水群龙王榜：');
    stats.topMembers.slice(0, 6).forEach((m, i) => {
      const badge = m.badge ? ` [${m.badge}]` : '';
      lines.push(`  ${medals[i] || `${i + 1}.`} ${m.name}${badge} — ${m.count} 条`);
    });
  }
  const a = stats.awards || {};
  const awardLines = [];
  if (a.nightOwl) awardLines.push(`  🦉 午夜电台：${a.nightOwl.name}（深夜 ${a.nightOwl.count} 条）`);
  if (a.earlyBird) awardLines.push(`  🌅 早八战神：${a.earlyBird.name}（早间 ${a.earlyBird.count} 条）`);
  if (a.longWriter) awardLines.push(`  📝 论文大师：${a.longWriter.name}（均 ${a.longWriter.avgChars} 字）`);
  if (a.repeater) awardLines.push(`  🔁 复读圣经：「${a.repeater.phrase}」×${a.repeater.count}`);
  if (awardLines.length) lines.push('', '🎖️ 群聊趣味奖项：', ...awardLines);
  if (stats.hotTopics?.length) {
    lines.push('', '🔥 热门话题聚焦：');
    stats.hotTopics.slice(0, 4).forEach((tp, i) => {
      lines.push(`  ${i + 1}. 【${tp.title}】(${tp.participants}人 · ${tp.msgCount}条) — ${tp.sample}`);
    });
  }
  if (stats.goldenQuotes?.length) {
    lines.push('', '📜 群聊圣经：');
    stats.goldenQuotes.slice(0, 3).forEach((q) => {
      lines.push(`  • “${q.quote}” —— ${q.speaker}（${q.reactions}人共鸣）`);
    });
  }
  if (stats.slangs?.length || stats.topWords?.length) {
    const words = [
      ...(stats.slangs || []).slice(0, 5),
      ...(stats.topWords || []).slice(0, 6).map((w) => w.word),
    ];
    lines.push('', `🔥 热词/黑话：${words.join(' / ')}`);
  }
  if (stats.highlights?.length) {
    lines.push('', '✨ 高光记忆：');
    stats.highlights.slice(0, 4).forEach((h) => lines.push(`  • ${h}`));
  }
  return lines.join('\n');
}

function buildPromptCard(stats, win, posterSent) {
  const topStr = (stats.topMembers || [])
    .slice(0, 6)
    .map((m, i) => `${i + 1}.${m.name}(${m.count}条${m.badge ? `,${m.badge}` : ''})`)
    .join('、');
  const a = stats.awards || {};
  const awardStr = [
    a.nightOwl ? `午夜电台:${a.nightOwl.name}(${a.nightOwl.count}条)` : '',
    a.earlyBird ? `早八战神:${a.earlyBird.name}(${a.earlyBird.count}条)` : '',
    a.longWriter ? `论文大师:${a.longWriter.name}(均${a.longWriter.avgChars}字)` : '',
    a.repeater ? `复读圣经:「${a.repeater.phrase}」×${a.repeater.count}` : '',
  ].filter(Boolean).join('；');
  return [
    `[群聊战绩盘点 · ${win.label} · 仅本群公开统计]`,
    posterSent
      ? '- 系统已成功将本群高清战绩海报长图发到群里，你可以用猫猫人设做简短有趣的点名锐评，不要再重复全部表格。'
      : '- 本次未附带长图海报，请直接基于下方真实统计数据，用你的角色人设生动播报本群年度/月度战绩并点名锐评（不要说“我刚发完/往上滑”）。',
    `- 总发言 ${stats.totalMessages} 条，总字数 ${stats.totalChars || 0} 字，活跃 ${stats.activeMembers} 人（${stats.activeDays || 0} 天），高峰时段 ${stats.peakHour ?? '全天'}点`,
    topStr ? `- 水群龙王榜：${topStr}` : '',
    awardStr ? `- 群聊趣味奖项：${awardStr}` : '',
    stats.hotTopics?.length ? `- 热门话题：${stats.hotTopics.slice(0, 4).map((t) => `${t.title}(${t.participants}人/${t.msgCount}条)`).join('；')}` : '',
    stats.goldenQuotes?.length ? `- 群聊圣经：${stats.goldenQuotes.slice(0, 3).map((q) => `「${q.quote}」(${q.speaker})`).join('；')}` : '',
    stats.topPairs?.length ? `- 最佳搭档：${stats.topPairs.slice(0, 2).map((p) => `${p.a}×${p.b}(${p.count}回合)`).join('、')}` : '',
    stats.slangs?.length ? `- 本群黑话：${stats.slangs.slice(0, 6).join('、')}` : '',
    stats.topWords?.length ? `- 热门词：${stats.topWords.slice(0, 8).map((w) => w.word).join('、')}` : '',
    stats.highlights?.length ? `- 高光记忆：${stats.highlights.slice(0, 3).join('；')}` : '',
    '- 只基于以上本群真实数据点评，严禁编造或提及私聊/其他群信息。',
  ].filter(Boolean).join('\n');
}

async function fetchStats({ sessionKey, config, getGroupRecapStats, win }) {
  if (typeof getGroupRecapStats !== 'function') return null;
  return await getGroupRecapStats({
    sessionKey,
    startMs: win.startMs,
    endMs: win.endMs,
    topMembers: Math.max(3, Math.min(10, Number(config?.topMembers || 8))),
    maxFacts: Math.max(2, Math.min(8, Number(config?.maxFacts || 6))),
  });
}

async function renderAndSendPoster({ stats, win, theme, config, dataDir, groupId, sendGroupImage }) {
  if (config?.renderImage === false) return false;
  if (!findBrowserExecutable(config?.browserPath || '')) return false;
  const hasHostSend = typeof sendGroupImage === 'function';
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const canHttp = !hasHostSend && (await canReachOneBotHttp(onebotUrl));
  if (!hasHostSend && !canHttp) return false;

  const html = buildRecapPosterHtml({ stats, win, themeName: theme });
  const shot = await renderHtmlToPng(html, {
    width: 760,
    browserPath: config?.browserPath || '',
    workDir: path.join(dataDir || EXT_DIR, '.render-tmp'),
    timeoutMs: 10000,
  });
  if (hasHostSend) {
    const ok = await sendGroupImage(shot.buffer).catch(() => false);
    if (ok) return true;
  }
  if (canHttp || (await canReachOneBotHttp(onebotUrl))) {
    return await sendOneBotGroupImage({
      onebotHttpUrl: onebotUrl,
      accessToken: onebotToken,
      groupId,
      buffer: shot.buffer,
    });
  }
  return false;
}

async function canReachOneBotHttp(onebotUrl) {
  if (!isLoopbackHttpUrl(onebotUrl)) return false;
  try {
    await fetch(`${String(onebotUrl).replace(/\/+$/, '')}/get_status`, {
      method: 'GET',
      signal: AbortSignal.timeout(260),
    });
    return true;
  } catch {
    return false;
  }
}

async function handleCommand(ctx, kind) {
  const groupId = parseGroupId(ctx?.sessionKey);
  if (!groupId) {
    return { handled: true, block: true, recordToHistory: false, recordUserMessage: false, reply: '📊 战绩总结仅支持在 QQ 群聊中使用，不会读取任何私聊内容。' };
  }
  const config = ctx?.config || {};
  const win = parseTimeWindow(kind, ctx?.args || '');
  const theme = parseThemeArg(ctx?.args || '', config?.theme || 'editorial');
  const onebotUrl = String(config?.onebotHttpUrl || 'http://127.0.0.1:3002').trim();
  const onebotToken = String(config?.onebotAccessToken || '').trim();
  const hasHostSend = typeof ctx?.sendGroupImage === 'function';
  const hasBrowser = config?.renderImage !== false && Boolean(findBrowserExecutable(config?.browserPath || ''));

  const stats = await fetchStats({ sessionKey: ctx.sessionKey, config, getGroupRecapStats: ctx.getGroupRecapStats, win });
  if (!stats || (!stats.totalMessages && !stats.topMembers?.length)) {
    return { handled: true, block: true, recordToHistory: false, recordUserMessage: false, reply: formatTextFallback(stats, win) };
  }

  if (hasBrowser && hasHostSend) {
    const sent = await renderAndSendPoster({
      stats, win, theme, config, dataDir: ctx.dataDir, groupId, sendGroupImage: ctx.sendGroupImage,
    }).catch(() => false);
    return {
      handled: true,
      block: true,
      recordToHistory: false,
      recordUserMessage: false,
      reply: sent ? '' : formatTextFallback(stats, win),
    };
  }

  const canHttpRender = hasBrowser && (await canReachOneBotHttp(onebotUrl));
  if (!canHttpRender) {
    return { handled: true, block: true, recordToHistory: false, recordUserMessage: false, reply: formatTextFallback(stats, win) };
  }

  const job = (async () => {
    try {
      const sent = await renderAndSendPoster({ stats, win, theme, config, dataDir: ctx.dataDir, groupId });
      if (!sent) {
        await sendOneBotGroupText({ onebotHttpUrl: onebotUrl, accessToken: onebotToken, groupId, text: formatTextFallback(stats, win) });
      }
      return sent;
    } catch {
      await sendOneBotGroupText({ onebotHttpUrl: onebotUrl, accessToken: onebotToken, groupId, text: formatTextFallback(stats, win) }).catch(() => false);
      return false;
    }
  })();

  const race = await Promise.race([
    job.then((ok) => ({ done: true, ok })),
    new Promise((resolve) => setTimeout(() => resolve({ done: false }), FAST_BUDGET_MS)),
  ]);

  return {
    handled: true,
    block: true,
    recordToHistory: false,
    recordUserMessage: false,
    reply: race.done ? '' : `🎨 正在为本群绘制【${win.label}】战绩海报长图，请稍候…`,
  };
}

export default {
  id: 'group-recap',
  name: '群聊年度/月度战绩总结',
  version: '2.2.0',
  settings: [
      {
        key: 'theme',
        label: '海报默认视觉主题',
        type: 'select',
        default: 'editorial',
        options: [
          { value: 'editorial', label: '复古报刊风（典藏）' },
          { value: 'cyber', label: '深色赛博霓虹' },
          { value: 'magazine', label: '极简现代杂志' },
        ],
        description: '命令中也可临时附加「报刊 / 赛博 / 杂志」切换，如：/年度总结 2026 赛博',
      },
      {
        key: 'renderImage',
        label: '启用高清长图海报渲染',
        type: 'boolean',
        default: true,
        description: '调用本机 Chrome/Edge 无头渲染高颜值 PNG 长图发群；无浏览器时自动降级纯文本。',
      },
      {
        key: 'naturalTrigger',
        label: '自然语言自动触发战绩海报与锐评',
        type: 'boolean',
        default: true,
        description: '群友直接问“总结一下2026年群友战绩”“本月谁最话痨”时，自动发长图并让猫猫按人设点评。',
      },
      {
        key: 'onebotHttpUrl',
        label: '本机 OneBot HTTP 地址（发图通道）',
        type: 'text',
        default: 'http://127.0.0.1:3002',
        description: '仅支持本机 loopback 地址，用于将高清长图直接发送到当前群。',
      },
      {
        key: 'onebotAccessToken',
        label: 'OneBot HTTP Access Token（可选）',
        type: 'password',
        default: '',
        description: '若本机 NapCat/OneBot 开启了 HTTP 鉴权请填写，未开启可留空。',
      },
      {
        key: 'browserPath',
        label: '无头浏览器路径（留空自动查找 Chrome/Edge）',
        type: 'text',
        default: '',
        description: '留空自动检测系统安装的 Chrome 或 Edge。',
      },
      { key: 'topMembers', label: '龙王榜展示人数', type: 'number', default: 8, min: 3, max: 10 },
      { key: 'maxFacts', label: '高光记忆摘录条数', type: 'number', default: 6, min: 2, max: 8 },
    ],

  commands: {
    '/年度总结': (ctx) => handleCommand(ctx, 'year'),
    '/月度总结': (ctx) => handleCommand(ctx, 'month'),
    '/战绩榜': (ctx) => handleCommand(ctx, 'days'),
  },

  hooks: {
    async onBeforeWake(ctx) {
      const config = ctx?.config || {};
      if (config.naturalTrigger === false) return null;
      const groupId = parseGroupId(ctx?.sessionKey);
      if (!groupId) return null;
      const text = String(
        ctx?.recentUserText || ctx?.latestMessage || ctx?.userMessage || ctx?.text || ctx?.channelMessage?.text || '',
      ).trim();
      if (!text || text.startsWith('/') || !NATURAL_TRIGGER_RE.test(text)) return null;

      const win = inferWindowFromText(text);
      const theme = parseThemeArg(text, config?.theme || 'editorial');
      const stats = await fetchStats({ sessionKey: ctx.sessionKey, config, getGroupRecapStats: ctx.getGroupRecapStats, win });
      if (!stats || (!stats.totalMessages && !stats.topMembers?.length)) return null;

      const cooldownKey = `${groupId}:${win.label}`;
      const now = Date.now();
      const canPost = now - (recentPosterSent.get(cooldownKey) || 0) > 60_000;
      let posterSent = false;
      if (canPost && config.renderImage !== false && findBrowserExecutable(config?.browserPath || '')) {
        posterSent = await renderAndSendPoster({
          stats, win, theme, config, dataDir: ctx.dataDir, groupId, sendGroupImage: ctx.sendGroupImage,
        }).catch(() => false);
        if (posterSent) recentPosterSent.set(cooldownKey, now);
      }

      const card = buildPromptCard(stats, win, posterSent);
      return { extraPrompt: card };
    },
  },
};
