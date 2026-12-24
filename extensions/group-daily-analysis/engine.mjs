/**
 * 群聊日常分析核心统计与文本分词引擎 (engine.mjs)
 * 移植自 SXP-Simon/astrbot_plugin_qq_group_daily_analysis (MIT, Copyright (c) 2025 Helian Nuits)
 */

const STOPWORDS = new Set([
  '的', '了', '是', '在', '我', '有', '和', '就', '不', '人', '都', '一', '一个', '上', '也',
  '很', '到', '说', '要', '去', '你', '会', '着', '没有', '看', '好', '自己', '这', '那',
  '吗', '呢', '吧', '啊', '呀', '哦', '嗯', '哈', '哈哈', '哈哈哈', '哈哈哈哈', '就是',
  '什么', '怎么', '为什么', '可以', '还是', '不是', '这个', '那个', '感觉', '觉得', '真的',
  '一下', '一点', '已经', '现在', '今天', '明天', '昨天', '时候', '因为', '所以', '但是',
  '如果', '虽然', '或者', '而且', '然后', '比较', '其实', '应该', '可能', '大概', '好像',
  '我们', '你们', '他们', '她们', '它们', '大家', '这么', '那么', '这样', '那样', '还有',
  '知道', '出来', '起来', '下去', '回来', '过来', '不要', '不能', '不会', '没啥', '确实',
  'the', 'and', 'for', 'that', 'this', 'with', 'have', 'from', 'are', 'was', 'were',
  'you', 'your', 'not', 'but', 'all', 'can', 'just', 'like', 'www', 'com',
]);

const EMOJI_RE = /(?:\p{Extended_Pictographic}|\[(?:表情|动画表情|图片|CQ:face)[^\]]{0,24}\]|[:;]-?[)(DPp]|QwQ|QAQ|TvT|awa|owo|草|笑死)/gu;
const QUESTION_RE = /[?？]|(?:怎么|为啥|为什么|是不是|能不能|有没有|啥意思|什么情况|求问|请问)/;
const MENTION_RE = /@[^\s@]{1,24}|\[@[^\]]{1,32}\]/;
const SPARK_BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function formatLocalDate(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function resolveDateArg(argText = '', nowMs = Date.now()) {
  const raw = String(argText || '').trim().toLowerCase();
  if (!raw || raw === '今日' || raw === '今天' || raw === 'today') {
    return formatLocalDate(nowMs);
  }
  if (raw === '昨日' || raw === '昨天' || raw === 'yesterday') {
    return formatLocalDate(nowMs - 24 * 3600_000);
  }
  if (raw === '前天') {
    return formatLocalDate(nowMs - 48 * 3600_000);
  }
  const m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const da = Number(m[3]);
    if (y >= 2020 && y <= 2100 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
    }
  }
  return formatLocalDate(nowMs);
}

export function cleanMessageText(raw = '') {
  return String(raw || '')
    .replace(/\[CQ:[^\]]+\]/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractKeywords(text = '') {
  const cleaned = cleanMessageText(text);
  if (!cleaned) return [];
  const tokens = [];

  // English / alphanumeric terms (length 3-20)
  const enMatches = cleaned.match(/[A-Za-z][A-Za-z0-9_+#-]{2,19}/g) || [];
  for (const w of enMatches) {
    const low = w.toLowerCase();
    if (!STOPWORDS.has(low) && !/^\d+$/.test(low)) {
      tokens.push(low);
    }
  }

  // Chinese runs -> extract 2-char and 3-char meaningful n-grams
  const zhRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const run of zhRuns) {
    if (run.length <= 4) {
      if (!STOPWORDS.has(run)) tokens.push(run);
    } else {
      const cap = Math.min(run.length, 24);
      for (let i = 0; i <= cap - 2; i += 2) {
        const bi = run.slice(i, i + 2);
        if (!STOPWORDS.has(bi)) tokens.push(bi);
      }
      for (let i = 0; i <= cap - 3; i += 3) {
        const tri = run.slice(i, i + 3);
        if (!STOPWORDS.has(tri)) tokens.push(tri);
      }
    }
  }

  // Deduplicate within a single message so spam repeating one word doesn't skew counts
  return [...new Set(tokens)].slice(0, 12);
}

export function createEmptyDayBucket(dateStr) {
  return {
    date: dateStr,
    totalMessages: 0,
    totalChars: 0,
    emojiTotal: 0,
    hours: new Array(24).fill(0),
    users: {},
    words: {},
    lastNormalizedText: '',
    lastSenderId: '',
    quotes: [],
    updatedAt: Date.now(),
  };
}

export function recordMessageIntoBucket(bucket, {
  userId = '',
  senderName = '',
  text = '',
  timestamp = Date.now(),
} = {}) {
  const uid = String(userId || 'unknown').trim().slice(0, 64) || 'unknown';
  const name = String(senderName || uid).trim().slice(0, 48) || uid;
  const raw = String(text || '');
  const cleaned = cleanMessageText(raw);
  const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now();
  const hour = new Date(ts).getHours();

  bucket.totalMessages += 1;
  bucket.totalChars += cleaned.length;
  bucket.hours[hour] = (bucket.hours[hour] || 0) + 1;

  const emojiMatches = raw.match(EMOJI_RE) || [];
  const emojiCount = emojiMatches.length;
  bucket.emojiTotal += emojiCount;

  if (!bucket.users[uid]) {
    bucket.users[uid] = {
      userId: uid,
      name,
      msgCount: 0,
      charCount: 0,
      nightCount: 0,
      earlyCount: 0,
      questionCount: 0,
      mentionCount: 0,
      emojiCount: 0,
      repeatCount: 0,
      lastActiveAt: ts,
    };
  }
  const u = bucket.users[uid];
  u.name = name;
  u.msgCount += 1;
  u.charCount += cleaned.length;
  u.lastActiveAt = ts;
  if (hour >= 0 && hour < 6) u.nightCount += 1;
  if (hour >= 5 && hour < 9) u.earlyCount += 1;
  if (QUESTION_RE.test(cleaned)) u.questionCount += 1;
  if (MENTION_RE.test(raw)) u.mentionCount += 1;
  u.emojiCount += emojiCount;

  const normKey = cleaned.toLowerCase();
  if (normKey.length >= 2 && normKey === bucket.lastNormalizedText && bucket.lastSenderId && bucket.lastSenderId !== uid) {
    u.repeatCount += 1;
  }
  bucket.lastNormalizedText = normKey.slice(0, 120);
  bucket.lastSenderId = uid;

  // Hot words
  const kws = extractKeywords(cleaned);
  for (const kw of kws) {
    bucket.words[kw] = (bucket.words[kw] || 0) + 1;
  }
  // Keep word map bounded
  const wordKeys = Object.keys(bucket.words);
  if (wordKeys.length > 420) {
    wordKeys
      .sort((a, b) => bucket.words[b] - bucket.words[a])
      .slice(260)
      .forEach((k) => { delete bucket.words[k]; });
  }

  // Notable quotes candidate (expressive, medium length, non-command)
  if (
    cleaned.length >= 10
    && cleaned.length <= 90
    && !cleaned.startsWith('/')
    && (/[!！?？~～…]/.test(cleaned) || emojiCount > 0)
  ) {
    if (!Array.isArray(bucket.quotes)) bucket.quotes = [];
    if (bucket.quotes.length < 30 && !bucket.quotes.some((q) => q.text === cleaned)) {
      bucket.quotes.push({
        sender: name,
        text: cleaned,
        hour: `${String(hour).padStart(2, '0')}:${String(new Date(ts).getMinutes()).padStart(2, '0')}`,
      });
    }
  }

  bucket.updatedAt = Date.now();
}

export function computeAnalytics(bucket) {
  if (!bucket || !bucket.totalMessages) {
    return {
      date: bucket?.date || formatLocalDate(),
      totalMessages: 0,
      totalChars: 0,
      participantCount: 0,
      avgCharsPerMsg: 0,
      emojiTotal: 0,
      hours: new Array(24).fill(0),
      peakHour: 0,
      peakCount: 0,
      peakPeriod: '暂无',
      topUsers: [],
      titles: [],
      hotWords: [],
      quotes: [],
    };
  }

  const users = Object.values(bucket.users || {});
  const sortedUsers = [...users].sort((a, b) => (b.msgCount - a.msgCount) || (b.charCount - a.charCount));

  let peakHour = 0;
  let peakCount = 0;
  const hours = Array.isArray(bucket.hours) && bucket.hours.length === 24 ? bucket.hours : new Array(24).fill(0);
  for (let h = 0; h < 24; h += 1) {
    if ((hours[h] || 0) > peakCount) {
      peakCount = hours[h] || 0;
      peakHour = h;
    }
  }
  const peakPeriod = `${String(peakHour).padStart(2, '0')}:00-${String((peakHour + 1) % 24).padStart(2, '0')}:00`;

  // Compute fun group titles (inspired by SXP-Simon's user persona titles)
  const titles = [];
  const usedRoles = new Set();
  const addTitle = (badge, title, winner, metric) => {
    if (!winner) return;
    titles.push({
      badge,
      title,
      userId: winner.userId,
      name: winner.name,
      metric,
    });
    usedRoles.add(title);
  };

  if (sortedUsers[0]) {
    addTitle('🐉', '本群龙王', sortedUsers[0], `${sortedUsers[0].msgCount} 条发言`);
  }
  const nightKing = [...users]
    .filter((u) => u.nightCount >= 2)
    .sort((a, b) => b.nightCount - a.nightCount)[0];
  if (nightKing) {
    addTitle('🦉', '熬夜冠军', nightKing, `深夜发言 ${nightKing.nightCount} 条`);
  }
  const repeatKing = [...users]
    .filter((u) => u.repeatCount >= 1)
    .sort((a, b) => b.repeatCount - a.repeatCount)[0];
  if (repeatKing) {
    addTitle('🦜', '人类复读机', repeatKing, `复读接龙 ${repeatKing.repeatCount} 次`);
  }
  const essayKing = [...users]
    .filter((u) => u.msgCount >= 2 && u.charCount >= 30)
    .sort((a, b) => (b.charCount / b.msgCount) - (a.charCount / a.msgCount))[0];
  if (essayKing) {
    const avg = Math.round(essayKing.charCount / essayKing.msgCount);
    addTitle('📖', '小作文达人', essayKing, `均长 ${avg} 字/条`);
  }
  const curiousKing = [...users]
    .filter((u) => u.questionCount >= 2)
    .sort((a, b) => b.questionCount - a.questionCount)[0];
  if (curiousKing) {
    addTitle('❓', '好奇宝宝', curiousKing, `提问 ${curiousKing.questionCount} 次`);
  }
  const emojiKing = [...users]
    .filter((u) => u.emojiCount >= 2)
    .sort((a, b) => b.emojiCount - a.emojiCount)[0];
  if (emojiKing) {
    addTitle('😆', '表情包大户', emojiKing, `表情/颜文字 ${emojiKing.emojiCount} 次`);
  }
  const earlyBird = [...users]
    .filter((u) => u.earlyCount >= 2)
    .sort((a, b) => b.earlyCount - a.earlyCount)[0];
  if (earlyBird) {
    addTitle('🌅', '早八战神', earlyBird, `清晨发言 ${earlyBird.earlyCount} 条`);
  }
  const socialKing = [...users]
    .filter((u) => u.mentionCount >= 2)
    .sort((a, b) => b.mentionCount - a.mentionCount)[0];
  if (socialKing) {
    addTitle('💬', '互动达人', socialKing, `@互动 ${socialKing.mentionCount} 次`);
  }

  const hotWords = Object.entries(bucket.words || {})
    .filter(([, cnt]) => cnt >= 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map(([word, count]) => ({ word, count }));

  return {
    date: bucket.date,
    totalMessages: bucket.totalMessages,
    totalChars: bucket.totalChars,
    participantCount: users.length,
    avgCharsPerMsg: bucket.totalMessages ? Math.round(bucket.totalChars / bucket.totalMessages) : 0,
    emojiTotal: bucket.emojiTotal || 0,
    hours,
    peakHour,
    peakCount,
    peakPeriod,
    topUsers: sortedUsers.slice(0, 10),
    titles,
    hotWords,
    quotes: Array.isArray(bucket.quotes) ? bucket.quotes.slice(-5).reverse() : [],
  };
}

export function buildSparkline(hours = []) {
  const maxVal = Math.max(1, ...hours);
  return hours
    .map((v) => {
      if (!v) return '·';
      const idx = Math.min(SPARK_BLOCKS.length - 1, Math.floor((v / maxVal) * (SPARK_BLOCKS.length - 1)));
      return SPARK_BLOCKS[idx];
    })
    .join('');
}

export function formatDailyReportText(analytics, { groupLabel = '本群', topN = 5 } = {}) {
  if (!analytics || analytics.totalMessages === 0) {
    return `📊 ${groupLabel} · ${analytics?.date || formatLocalDate()} 群聊日报\n今日还没有记录到有效群聊发言哦，大家快来水一水吧~`;
  }
  const lines = [
    `📊 ${groupLabel} · ${analytics.date} 群聊日报`,
    `━━━━━━━━━━━━━━━━━━`,
    `💬 总发言：${analytics.totalMessages} 条 ｜ 👥 参与：${analytics.participantCount} 人`,
    `📝 总字数：${analytics.totalChars} 字（均长 ${analytics.avgCharsPerMsg} 字）`,
    `🔥 峰值时段：${analytics.peakPeriod}（${analytics.peakCount} 条）`,
    `📈 24h 脉搏：${buildSparkline(analytics.hours)}`,
  ];

  const leaders = analytics.topUsers.slice(0, Math.max(1, Math.min(10, topN)));
  if (leaders.length) {
    lines.push('', '🏆 活跃水王榜：');
    const medals = ['🥇', '🥈', '🥉'];
    leaders.forEach((u, idx) => {
      const pct = Math.round((u.msgCount / analytics.totalMessages) * 100);
      const tag = medals[idx] || `${idx + 1}.`;
      lines.push(`${tag} ${u.name} — ${u.msgCount} 条 (${pct}%) · ${u.charCount} 字`);
    });
  }

  if (analytics.titles.length) {
    lines.push('', '🎖️ 今日趣味称号：');
    analytics.titles.slice(0, 6).forEach((t) => {
      lines.push(`${t.badge} ${t.title}：${t.name}（${t.metric}）`);
    });
  }

  if (analytics.hotWords.length) {
    const topW = analytics.hotWords.slice(0, 8).map((w) => `${w.word}(${w.count})`).join(' · ');
    lines.push('', `🏷️ 今日热词：${topW}`);
  }

  if (analytics.quotes.length) {
    const q = analytics.quotes[0];
    lines.push('', `✨ 今日精选金句：\n「${q.text}」—— ${q.sender} (${q.hour})`);
  }

  return lines.join('\n');
}

export function formatRankingText(analytics, groupLabel = '本群') {
  if (!analytics || !analytics.topUsers.length) {
    return `🏆 ${groupLabel} · ${analytics?.date || formatLocalDate()} 水王榜\n暂无发言数据。`;
  }
  const maxMsg = Math.max(1, analytics.topUsers[0].msgCount);
  const lines = [`🏆 ${groupLabel} · ${analytics.date} 活跃水王榜 Top ${analytics.topUsers.length}`];
  analytics.topUsers.forEach((u, idx) => {
    const filled = Math.max(1, Math.round((u.msgCount / maxMsg) * 8));
    const bar = '█'.repeat(filled) + '░'.repeat(8 - filled);
    lines.push(`${String(idx + 1).padStart(2, ' ')}. ${u.name} ${bar} ${u.msgCount}条 (${u.charCount}字)`);
  });
  return lines.join('\n');
}

export function formatHoursText(analytics, groupLabel = '本群') {
  if (!analytics || !analytics.totalMessages) {
    return `🕒 ${groupLabel} · ${analytics?.date || formatLocalDate()} 活跃时段\n暂无发言数据。`;
  }
  const periods = [
    { label: '深夜 00-05', sum: analytics.hours.slice(0, 6).reduce((a, b) => a + b, 0) },
    { label: '清晨 06-08', sum: analytics.hours.slice(6, 9).reduce((a, b) => a + b, 0) },
    { label: '上午 09-11', sum: analytics.hours.slice(9, 12).reduce((a, b) => a + b, 0) },
    { label: '中午 12-13', sum: analytics.hours.slice(12, 14).reduce((a, b) => a + b, 0) },
    { label: '下午 14-17', sum: analytics.hours.slice(14, 18).reduce((a, b) => a + b, 0) },
    { label: '晚间 18-23', sum: analytics.hours.slice(18, 24).reduce((a, b) => a + b, 0) },
  ];
  const maxP = Math.max(1, ...periods.map((p) => p.sum));
  const lines = [
    `🕒 ${groupLabel} · ${analytics.date} 24小时活跃分布`,
    `峰值时段：${analytics.peakPeriod}（${analytics.peakCount} 条）`,
    `00h ${buildSparkline(analytics.hours)} 23h`,
    '',
  ];
  for (const p of periods) {
    const n = Math.round((p.sum / maxP) * 10);
    lines.push(`${p.label} | ${'▓'.repeat(n)}${'░'.repeat(10 - n)} ${p.sum}`);
  }
  return lines.join('\n');
}

export function formatHotWordsText(analytics, groupLabel = '本群') {
  if (!analytics || !analytics.hotWords.length) {
    return `🏷️ ${groupLabel} · ${analytics?.date || formatLocalDate()} 热词榜\n今日热词样本还不够多，再多聊几句吧~`;
  }
  const lines = [`🏷️ ${groupLabel} · ${analytics.date} 高频热词榜`];
  analytics.hotWords.slice(0, 12).forEach((item, idx) => {
    lines.push(`${String(idx + 1).padStart(2, ' ')}. #${item.word} — 提及 ${item.count} 次`);
  });
  return lines.join('\n');
}

export function formatTitlesText(analytics, groupLabel = '本群') {
  if (!analytics || !analytics.titles.length) {
    return `🎖️ ${groupLabel} · ${analytics?.date || formatLocalDate()} 趣味群称号\n今日发言数据不足，暂未评出称号。`;
  }
  const lines = [`🎖️ ${groupLabel} · ${analytics.date} 趣味群称号榜`];
  for (const t of analytics.titles) {
    lines.push(`${t.badge}【${t.title}】${t.name} — ${t.metric}`);
  }
  return lines.join('\n');
}
