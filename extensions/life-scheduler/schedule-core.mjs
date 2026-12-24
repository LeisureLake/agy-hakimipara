/**
 * 拟人化生活日程核心引擎：时间线解析、节日感知、衣柜编号与 0-Token 日程生成 (schedule-core.mjs)
 * 移植自 muyouzhi6/astrbot_plugin_life_scheduler (MIT, Copyright (c) 2025 木有知)
 */

export const DAILY_THEMES = Object.freeze([
  '探索日', '社交日', '宅家日', '工作日', '自我提升日', '休闲放松日',
  '创意日', '运动日', '整理日', '美食日', '文艺日', '随性漫游日',
]);

export const MOOD_COLORS = Object.freeze([
  '慵懒', '活力', '优雅', '俏皮', '神秘', '温柔',
  '冷艳', '甜美', '知性', '随性', '浪漫', '清新',
]);

export const SCHEDULE_TYPES = Object.freeze([
  '户外活动型', '社交聚会型', '独处充电型', '技能学习型', '随性漫游型', '家务整理型',
  '工作专注型', '休闲娱乐型', '健身运动型', '美食探索型', '文化艺术型', '购物采买型',
]);

export const DEFAULT_WARDROBE = Object.freeze([
  { num: 1, style: '清新学院风', description: '奶白色针织开衫配浅灰百褶裙，白色中筒袜与小皮鞋，低双马尾系淡蓝细发带' },
  { num: 2, style: '慵懒居家风', description: '宽松燕麦色连帽卫衣配软糯棉质短裤，毛茸茸猫爪居家袜，随手挽起的丸子头' },
  { num: 3, style: '甜酷街头风', description: 'oversize 炭黑印花短袖叠穿条纹长袖，高腰工装阔腿裤与帆布鞋，银色细耳钉' },
  { num: 4, style: '温柔森系风', description: '浅杏色棉麻长裙配米白蕾丝小披肩，编织斜挎小包，自然垂落的微卷长发' },
  { num: 5, style: '轻复古文艺风', description: '焦糖色灯芯绒短外套内搭圆领白 T，深蓝直筒牛仔裤配贝雷帽与复古帆布包' },
  { num: 6, style: '元气运动风', description: '浅薄荷绿拉链运动外套配灰色抽绳卫裤，轻便跑鞋，利落的高马尾造型' },
]);

const WEEKDAYS_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const SOLAR_HOLIDAYS = {
  '01-01': '元旦',
  '02-14': '情人节',
  '03-08': '妇女节',
  '04-05': '清明节',
  '05-01': '劳动节',
  '06-01': '儿童节',
  '10-01': '国庆节',
  '10-31': '万圣夜',
  '12-24': '平安夜',
  '12-25': '圣诞节',
  '12-31': '跨年夜',
};

const SLOT_LIBRARY = {
  morning: [
    '拉开窗帘伸个懒腰，泡一杯热呼呼的牛奶咖啡醒神',
    '慢悠悠洗漱换好今天的穿搭，顺便听了两首轻快歌单',
    '在窗边晒太阳吃早餐，顺便翻了翻今天想做的小清单',
    '睡到自然醒后整理了一下书桌和床铺，心情亮堂堂的',
  ],
  forenoon: {
    户外活动型: '出门去附近公园或河边散步吹风，顺手拍了几张天空照片',
    社交聚会型: '和好友发消息约下午的见面地点，顺便整理要带的小物件',
    独处充电型: '窝在书桌前戴上降噪耳机，安静看一会儿喜欢的书和杂志',
    技能学习型: '泡了一杯茶专注打卡今天的技能练习，做了几页精致笔记',
    随性漫游型: '没有固定目的地，沿着熟悉的街道随便逛逛顺便探一家小店',
    家务整理型: '给房间做一次微型大扫除，把衣柜和小摆件都归位整齐',
    工作专注型: '进入番茄钟专注模式，把今天最重要的几件待办逐一勾掉',
    休闲娱乐型: '打开心爱的游戏或番剧补了一小段进度，开心得晃脚丫',
    健身运动型: '铺开瑜伽垫做了一组拉伸和轻有氧，微微出汗整个人都轻快了',
    美食探索型: '研究了一份新菜谱并准备食材，打算中午自己露一手',
    文化艺术型: '找了几个高分画展/摄影集线上欣赏，还随手涂鸦了几笔灵感',
    购物采买型: '列好补货清单去逛逛文创店和超市，挑了两样实用小物',
  },
  noon: [
    '好好吃了一顿丰盛午饭，顺便小憩二十分钟补足电量',
    '点了一家口碑很棒的午餐小馆，吃饱喝足满足地摸摸肚子',
    '慢吞吞享受午间时光，配着喜欢的下饭视频吃完午餐',
  ],
  afternoon: [
    '泡了一杯水果茶或手冲咖啡，享受一段慢节奏的下午茶时间',
    '午后阳光正好，继续推进今天的主线计划，偶尔刷群摸一会儿鱼',
    '出门买了一块刚出炉的小甜点，顺便在街角偶遇一只晒太阳的橘猫',
    '戴上耳机听着 Lo-fi 音乐整理近期灵感和相册，感觉时间变温柔了',
  ],
  evening: [
    '趁着傍晚微风出去散步看晚霞，顺便解决热腾腾的晚饭',
    '晚上做了简单又暖胃的晚餐，边吃边回味今天遇到的趣事',
    '和熟人聊了会儿近况，顺便逛了逛晚上的夜市或便利店',
  ],
  night: [
    '洗完热水澡换上舒服的睡衣，敷张面膜准备窝在被窝里和大家聊天',
    '窝在温暖的台灯下写今天的小日记，听着轻音乐慢慢放空大脑',
    '整理好明天要用的东西，刷会儿手机准备乖乖钻进被窝休息',
  ],
};

export function timeDesc(hour = new Date().getHours()) {
  const h = ((Number(hour) || 0) % 24 + 24) % 24;
  if (h < 6) return '深夜';
  if (h < 9) return '清晨';
  if (h < 12) return '上午';
  if (h < 14) return '中午';
  if (h < 18) return '下午';
  if (h < 22) return '晚上';
  return '深夜';
}

export function parseScheduleTime(scheduleTime = '07:00') {
  const raw = String(scheduleTime || '07:00').trim();
  const m = raw.match(/^(\d{1,2})[:：](\d{1,2})$/);
  if (!m) return { hour: 7, minute: 0 };
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
    return { hour, minute };
  }
  return { hour: 7, minute: 0 };
}

export function formatDateYMD(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 忠实移植 muyouzhi6 的业务日界线：当前时间早于 scheduleTime（如凌晨 02:00 < 07:00）时归属前一日
 */
export function resolveBusinessNow(scheduleTime = '07:00', now = new Date()) {
  const { hour, minute } = parseScheduleTime(scheduleTime);
  const boundary = new Date(now.getTime());
  boundary.setHours(hour, minute, 0, 0);
  if (now.getTime() < boundary.getTime()) {
    return new Date(now.getTime() - 24 * 3600_000);
  }
  return new Date(now.getTime());
}

export function getHolidayLabel(d = new Date()) {
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (SOLAR_HOLIDAYS[md]) return SOLAR_HOLIDAYS[md];
  const w = d.getDay();
  return (w === 0 || w === 6) ? '周末' : '平常日';
}

const SCHEDULE_LINE_RE = /^\s*(?:[-*•·]\s*)?(?:\d+[.)、]\s*)?(?:[^\d\n]{0,10}?\s*)?([01]?\d|2[0-3])(?:[:：]([0-5]?\d)|点(?:(半)|([0-5]?\d)?分?))\s+(.+?)\s*$/;

export function extractScheduleActivities(scheduleText = '') {
  const lines = String(scheduleText || '').split(/\r?\n/);
  const activities = [];
  for (const line of lines) {
    const m = line.match(SCHEDULE_LINE_RE);
    if (!m) continue;
    const hour = Number(m[1]);
    const minute = m[3] ? 30 : Number(m[2] ?? m[4] ?? 0);
    const text = String(m[5] || '').trim();
    if (!text) continue;
    activities.push({
      minuteOfDay: hour * 60 + minute,
      timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      text,
      full: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${text}`,
    });
  }
  return activities.sort((a, b) => a.minuteOfDay - b.minuteOfDay);
}

export function selectCurrentActivity(scheduleText = '', now = new Date(), { wrapPreviousDay = false } = {}) {
  const activities = extractScheduleActivities(scheduleText);
  if (!activities.length) return null;
  const curMin = now.getHours() * 60 + now.getMinutes();
  if (curMin < activities[0].minuteOfDay) {
    return wrapPreviousDay ? activities[activities.length - 1] : activities[0];
  }
  let current = activities[0];
  for (const item of activities) {
    if (item.minuteOfDay <= curMin) current = item;
    else break;
  }
  return current;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickAvoiding(pool, recentValues = [], seedNum = 0) {
  const recentSet = new Set(recentValues.filter(Boolean));
  const candidates = pool.filter((item) => !recentSet.has(item));
  const src = candidates.length ? candidates : pool;
  return src[seedNum % src.length];
}

export function generateDailySchedule({
  businessDate,
  wardrobe = [],
  recentHistory = [],
  forcedOutfitNum = null,
  customRequirement = '',
  nonce = 0,
} = {}) {
  const d = businessDate instanceof Date ? businessDate : new Date();
  const dateStr = formatDateYMD(d);
  const weekday = WEEKDAYS_ZH[d.getDay()];
  const holiday = getHolidayLabel(d);
  const seed = hashSeed(`${dateStr}:${nonce}:${customRequirement}`);

  const recentThemes = recentHistory.slice(-3).map((h) => h.dailyTheme);
  const recentMoods = recentHistory.slice(-3).map((h) => h.moodColor);
  const recentTypes = recentHistory.slice(-3).map((h) => h.scheduleType);
  const recentOutfits = recentHistory.slice(-2).map((h) => h.outfitNum);

  const dailyTheme = pickAvoiding(DAILY_THEMES, recentThemes, seed);
  const moodColor = pickAvoiding(MOOD_COLORS, recentMoods, seed >>> 3);
  const scheduleType = pickAvoiding(SCHEDULE_TYPES, recentTypes, seed >>> 6);

  const activeWardrobe = wardrobe.length ? wardrobe : DEFAULT_WARDROBE;
  let pickedOutfit = forcedOutfitNum
    ? activeWardrobe.find((o) => o.num === Number(forcedOutfitNum))
    : null;
  if (!pickedOutfit) {
    const avail = activeWardrobe.filter((o) => !recentOutfits.includes(o.num));
    const src = avail.length ? avail : activeWardrobe;
    pickedOutfit = src[(seed >>> 9) % src.length];
  }

  const morning = SLOT_LIBRARY.morning[(seed >>> 2) % SLOT_LIBRARY.morning.length];
  const forenoon = SLOT_LIBRARY.forenoon[scheduleType] || SLOT_LIBRARY.forenoon['休闲娱乐型'];
  const noon = SLOT_LIBRARY.noon[(seed >>> 4) % SLOT_LIBRARY.noon.length];
  const afternoon = SLOT_LIBRARY.afternoon[(seed >>> 5) % SLOT_LIBRARY.afternoon.length];
  const evening = SLOT_LIBRARY.evening[(seed >>> 7) % SLOT_LIBRARY.evening.length];
  const night = SLOT_LIBRARY.night[(seed >>> 8) % SLOT_LIBRARY.night.length];

  const req = String(customRequirement || '').trim().slice(0, 120);
  const isSpecialHoliday = holiday !== '平常日' && holiday !== '周末';
  const holidayTag = isSpecialHoliday ? `（${holiday}特别气氛）` : '';

  const timeline = [
    `08:15 ${morning}`,
    `10:00 ${forenoon}${holidayTag}`,
    `12:20 ${noon}`,
    req ? `15:00 ${req}` : `15:00 ${afternoon}`,
    `18:30 ${evening}`,
    `21:30 ${night}`,
  ].join('\n');

  return {
    date: dateStr,
    weekday,
    holiday,
    dailyTheme,
    moodColor,
    scheduleType,
    outfitNum: pickedOutfit.num,
    outfitStyle: pickedOutfit.style || `穿搭${pickedOutfit.num}`,
    outfit: `风格：${pickedOutfit.style || `穿搭${pickedOutfit.num}`}｜${pickedOutfit.description}`,
    schedule: timeline,
    customRequirement: req,
    generatedAt: Date.now(),
  };
}

export function buildCharacterStatePrompt(entry, now = new Date(), scheduleTime = '07:00') {
  if (!entry) return '';
  const biz = resolveBusinessNow(scheduleTime, now);
  const wrapPrev = formatDateYMD(biz) < formatDateYMD(now);
  const curAct = selectCurrentActivity(entry.schedule, now, { wrapPreviousDay: wrapPrev });
  const currentState = curAct ? curAct.full : '按今日日程自由安排中';
  const shortOutfit = String(entry.outfit || '').slice(0, 110);
  const shortNote = entry.customRequirement ? `；今日特别计划：${entry.customRequirement.slice(0, 60)}` : '';
  return [
    '<character_state>',
    `时间: ${timeDesc(now.getHours())} (${entry.date} ${entry.weekday})`,
    `今日基调: ${entry.dailyTheme} · ${entry.moodColor} · ${entry.scheduleType}`,
    `今日穿搭: ${shortOutfit}`,
    `当前状态: ${currentState}${shortNote}`,
    '</character_state>',
    '请自然保持与上述今日状态、穿搭一致，切勿生硬念出标签。',
  ].join('\n').slice(0, 480);
}
