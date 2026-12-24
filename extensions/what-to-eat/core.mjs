/**
 * 美食数据、复读/推荐决策器与防多 Bot 循环滑动窗口频控 (core.mjs)
 * 移植自 Sisyphbaous-DT-Project/astrbot_plugin_what_to_eat (MIT, Copyright (c) 2026 C₂₂H₂₅NO₆)
 */

export const ECHO_RESPONSE = '是啊，吃什么';

export const BUILTIN_FOODS = Object.freeze([
  '黄焖鸡米饭', '麻辣烫', '兰州拉面', '沙县小吃', '重庆小面',
  '螺蛳粉', '米线', '炒饭', '炒面', '盖浇饭',
  '水饺', '馄饨', '煎饼果子', '肉夹馍', '烤冷面',
  '关东煮', '冒菜', '香锅', '炸鸡', '汉堡',
  '披萨', '寿司', '便当', '凉皮', '凉面',
  '热干面', '酸辣粉', '炸酱面', '牛肉面', '叉烧饭',
  '烧腊饭', '煲仔饭', '石锅拌饭', '部队锅', '烤肉饭',
  '猪脚饭', '卤肉饭', '烤鸭饭', '口水鸡', '酸菜鱼',
  '水煮鱼', '毛血旺', '干锅', '烤鱼', '烧烤',
  '奶茶+面包', '便利店', '泡面', '食堂自选', '轻食沙拉',
]);

export const RECOMMEND_TEMPLATES = Object.freeze([
  '要不吃{food}？',
  '试试{food}吧！',
  '{food}怎么样？',
  '推荐你吃{food}！',
  '今天吃{food}吧！',
  '{food}了解一下？',
]);

export function parseKeywordList(raw) {
  const str = String(raw ?? '吃什么,吃啥,吃点什么').trim();
  const list = str
    .split(/[,，\n|]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 24);
  return list.length ? [...new Set(list)] : ['吃什么'];
}

export function parseCustomList(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return [];
  return [...new Set(
    str
      .split(/[,，、\n]+/)
      .map((s) => s.trim().slice(0, 24))
      .filter(Boolean),
  )];
}

export function buildEffectiveFoodPool({ configCustom = '', groupCustom = [], groupDislikes = [] } = {}) {
  const dislikes = new Set((groupDislikes || []).map((x) => String(x || '').trim()));
  const merged = [
    ...BUILTIN_FOODS,
    ...parseCustomList(configCustom),
    ...(Array.isArray(groupCustom) ? groupCustom : []),
  ];
  const seen = new Set();
  const out = [];
  for (const item of merged) {
    const clean = String(item || '').trim();
    if (!clean || dislikes.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function pickFood(pool = [], lastFood = '', rng = Math.random) {
  if (!Array.isArray(pool) || pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const filtered = lastFood ? pool.filter((f) => f !== lastFood) : pool;
  const source = filtered.length ? filtered : pool;
  const idx = Math.floor(rng() * source.length);
  return source[Math.min(source.length - 1, Math.max(0, idx))];
}

export function formatRecommendation(food, rng = Math.random) {
  if (!food) return ECHO_RESPONSE;
  const idx = Math.floor(rng() * RECOMMEND_TEMPLATES.length);
  const tpl = RECOMMEND_TEMPLATES[Math.min(RECOMMEND_TEMPLATES.length - 1, Math.max(0, idx))];
  return tpl.replace('{food}', food);
}

/**
 * 滑动窗口频率限制 + 复读冷却控制器（移植自 rate_limiter.py）
 */
export function createRateLimiter() {
  const history = new Map(); // sessionKey -> number[] (timestamps in ms)
  const lastEchoAt = new Map(); // sessionKey -> number (ms)

  return {
    evaluateAndRecord(sessionKey, {
      rateLimitEnabled = true,
      rateLimitMax = 3,
      rateLimitWindowSeconds = 60,
      echoCooldownEnabled = true,
      echoCooldownSeconds = 15,
      nowMs = Date.now(),
    } = {}) {
      const k = String(sessionKey || 'default');
      const winMs = Math.max(5, Number(rateLimitWindowSeconds) || 60) * 1000;
      const maxCnt = Math.max(1, Number(rateLimitMax) || 3);
      const prev = (history.get(k) || []).filter((ts) => nowMs - ts < winMs);
      const forceByRateLimit = Boolean(rateLimitEnabled && prev.length >= maxCnt);
      prev.push(nowMs);
      history.set(k, prev.slice(-50));

      const echoCdMs = Math.max(1, Number(echoCooldownSeconds) || 15) * 1000;
      const lastEcho = lastEchoAt.get(k) || 0;
      const forceByEchoCooldown = Boolean(echoCooldownEnabled && lastEcho > 0 && (nowMs - lastEcho) < echoCdMs);

      return {
        forceRecommend: forceByRateLimit || forceByEchoCooldown,
        forceByRateLimit,
        forceByEchoCooldown,
        windowHits: prev.length,
      };
    },
    recordEcho(sessionKey, nowMs = Date.now()) {
      lastEchoAt.set(String(sessionKey || 'default'), nowMs);
    },
  };
}
