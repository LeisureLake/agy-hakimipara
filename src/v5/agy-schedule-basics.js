const isRecord = (value) => !!value && typeof value === 'object';
export const errorDetail = (err) => (isRecord(err) ? (err.message ?? err) : err);
/**
 * AGY 每日日程引擎 (src/agy-daily-schedule.js)
 *
 * 为当前激活的猫猫角色卡构建并维护跨天持久化「每日全天日程」：
 * - 支持每晚按人设与工作日/周末日程类型权重生成第二天日程（含离线零模型兜底生成）；
 * - 联动 AGY 生图工作室（src/ref-image-lib.js），给每段日程搭配衣柜服饰、场景与道具；
 * - 唤醒时注入当前时刻正在做什么/在哪/穿什么与自然表达引导，支持 /life on|off 与 AI 工具临时调整计划。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
export const DEFAULT_DAY_TYPES = Object.freeze([
    {
        id: 'workday',
        name: '忙碌日常',
        enabled: true,
        weight: 4,
        appliesTo: 'weekday',
        outline: '上午处理正事或上课/写东西，午休吃顿好的，下午收尾后出门散步或刷剧，晚上回家泡群摸鱼。',
    },
    {
        id: 'chill',
        name: '悠闲摸鱼日',
        enabled: true,
        weight: 3,
        appliesTo: 'all',
        outline: '睡到自然醒，喝点冰美式或奶茶，折腾感兴趣的小工具、看番刷视频，随时冒出来水群。',
    },
    {
        id: 'outing',
        name: '出门逛吃日',
        enabled: true,
        weight: 2,
        appliesTo: 'weekend',
        outline: '挑一身好看私服出门逛街、探店或喝下午茶，傍晚顺路买点小零食回来。',
    },
    {
        id: 'home',
        name: '宅家充电日',
        enabled: true,
        weight: 3,
        appliesTo: 'weekend',
        outline: '窝在家里穿舒适家居服，点外卖、逗自己、看长篇小说或打游戏，夜深了慢悠悠洗漱。',
    },
    {
        id: 'rest',
        name: '放空休息日',
        enabled: true,
        weight: 2,
        appliesTo: 'all',
        outline: '节律放慢，晒太阳发呆、整理桌面与收藏、听歌小睡，心情柔和自在。',
    },
    {
        id: 'busy',
        name: '突发加急日',
        enabled: true,
        weight: 1,
        appliesTo: 'weekday',
        outline: '临时有急事要赶进度，精力消耗略高，但忙完一段会忍不住来群里吐槽喘口气。',
    },
]);
export const DEFAULT_AGY_SCHEDULE_CONFIG = Object.freeze({
    enabled: true,
    generateHour: 22,
    linkImageStudio: true,
    fixedBackground: '',
    dayTypes: DEFAULT_DAY_TYPES,
});
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function cleanText(raw, maxLen = 120) {
    const s = String(raw ?? '')
        .replace(/[\0\r\n\u0001-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return s.slice(0, maxLen);
}
export function defaultAtomicWriteJson(filePath, data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
        fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
        fs.renameSync(tmp, filePath);
    }
    finally {
        try {
            if (fs.existsSync(tmp))
                fs.unlinkSync(tmp);
        }
        catch (cause) {
            fallbackChannel.publish('agy-daily-schedule:cleanup:defaultAtomicWriteJson.unlinkSync', cause);
        }
    }
}
export function normalizeTimeStr(raw, fallback = '09:00') {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(raw ?? '').trim());
    if (!m)
        return fallback;
    const hh = Math.min(23, Math.max(0, Number(m[1])));
    const mm = Math.min(59, Math.max(0, Number(m[2])));
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
export function toMinutes(hhmm) {
    const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
    if (!m)
        return -1;
    return Number(m[1]) * 60 + Number(m[2]);
}
export function getBeijingParts(nowMs = Date.now(), offsetDays = 0) {
    const targetMs = nowMs + 8 * 3600_000 + (Number(offsetDays) || 0) * 86_400_000;
    const d = new Date(targetMs);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    const dow = d.getUTCDay();
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const isWeekend = dow === 0 || dow === 6;
    return {
        dateStr,
        timeStr,
        hour,
        minute,
        dow,
        weekdayLabel: WEEKDAYS_ZH[dow] || '今天',
        isWeekend,
    };
}
export function normalizeDayTypes(rawTypes) {
    if (!Array.isArray(rawTypes) || rawTypes.length === 0) {
        return DEFAULT_DAY_TYPES.map((d) => ({ ...d }));
    }
    const out = [];
    const seen = new Set();
    for (const item of rawTypes.slice(0, 20)) {
        if (!isRecord(item))
            continue;
        const id = cleanText(item.id, 32).replace(/[^\w-]/g, '_');
        const name = cleanText(item.name, 40);
        if (!id || !name || seen.has(id))
            continue;
        seen.add(id);
        const appliesTo = ['all', 'weekday', 'weekend'].includes(typeof item.appliesTo === 'string' ? item.appliesTo : '')
            ? String(item.appliesTo)
            : 'all';
        const weight = Math.max(0, Math.min(20, Math.round(Number(item.weight) || 0)));
        out.push({
            id,
            name,
            enabled: item.enabled !== false,
            weight,
            appliesTo,
            outline: cleanText(item.outline, 240),
        });
    }
    return out.length > 0 ? out : DEFAULT_DAY_TYPES.map((d) => ({ ...d }));
}
export function normalizeAgyScheduleConfig(raw = {}, prev = DEFAULT_AGY_SCHEDULE_CONFIG) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const base = prev && typeof prev === 'object' ? prev : DEFAULT_AGY_SCHEDULE_CONFIG;
    const genHourNum = Number(src.generateHour !== undefined ? src.generateHour : base.generateHour);
    return {
        enabled: src.enabled !== undefined ? src.enabled !== false : base.enabled !== false,
        generateHour: Number.isFinite(genHourNum) ? Math.min(23, Math.max(0, Math.round(genHourNum))) : 22,
        linkImageStudio: src.linkImageStudio !== undefined ? src.linkImageStudio !== false : base.linkImageStudio !== false,
        fixedBackground: cleanText(src.fixedBackground !== undefined ? src.fixedBackground : base.fixedBackground, 300),
        dayTypes: src.dayTypes !== undefined ? normalizeDayTypes(src.dayTypes) : normalizeDayTypes(base.dayTypes),
    };
}
export function normalizeSlot(raw) {
    if (!isRecord(raw))
        return null;
    const start = normalizeTimeStr(raw.start, '09:00');
    const end = normalizeTimeStr(raw.end, '12:00');
    const activity = cleanText(raw.activity, 140);
    if (!activity)
        return null;
    return {
        start,
        end,
        activity,
        scene: cleanText(raw.scene, 60),
        outfit: cleanText(raw.outfit, 60),
        outfitNote: cleanText(raw.outfitNote, 100),
        props: cleanText(raw.props, 80),
        withWhom: cleanText(raw.withWhom, 60),
        mood: cleanText(raw.mood, 40),
        adjusted: Boolean(raw.adjusted),
    };
}
export function alignStudioAssetName(rawName, studioList) {
    const clean = cleanText(rawName, 60);
    if (!clean || !Array.isArray(studioList) || studioList.length === 0)
        return clean;
    const lower = clean.toLowerCase();
    for (const item of studioList) {
        if (!item || item.enabled === false)
            continue;
        if (String(item.name || '').toLowerCase() === lower)
            return item.name;
        const tags = Array.isArray(item.tags) ? item.tags : [];
        if (tags.some((t) => String(t || '').toLowerCase() === lower))
            return item.name;
    }
    return clean;
}
function deriveDayContext({ dayType, roleName, dateInfo, studioBuckets, specialRequest, fixedBackground = '', }) {
    const pickOne = (arr, idx, fallback = '') => (Array.isArray(arr) && arr.length > 0 ? arr[idx % arr.length].name : fallback);
    const hasCustomBg = Boolean(String(fixedBackground || '').trim());
    const outfitDay = pickOne(studioBuckets.outfit, dateInfo.dow, hasCustomBg ? '日常着装' : '日常休闲穿搭');
    const outfitHome = pickOne(studioBuckets.outfit, dateInfo.dow + 1, hasCustomBg ? '居家便装' : '宽松居家服');
    const sceneHome = pickOne(studioBuckets.scene, 0, hasCustomBg ? '日常起居空间' : '自己房间书桌前');
    const sceneOut = pickOne(studioBuckets.scene, dateInfo.dow, hasCustomBg ? '外出日常场所' : dateInfo.isWeekend ? '附近商圈与甜品店' : '街边咖啡馆');
    const propMain = pickOne(studioBuckets.prop, dateInfo.dow, hasCustomBg ? '随身物品' : '手机、冰美式');
    const friendName = pickOne(studioBuckets.otherChars, dateInfo.dow, '');
    const isOuting = dayType.id === 'outing' || (!dateInfo.isWeekend && dayType.id === 'workday');
    const reqHint = cleanText(specialRequest, 80);
    return { sceneHome, outfitHome, dayType, outfitDay, propMain, reqHint, isOuting, sceneOut, friendName, roleName, hasCustomBg };
}
function customDay({ sceneHome, outfitHome, dayType, outfitDay, propMain, reqHint, isOuting, sceneOut, friendName, roleName, }) {
    return [
        {
            start: '00:00',
            end: '08:00',
            activity: '夜间休息与睡眠',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '',
            props: '',
            withWhom: '',
            mood: '安静休息',
        },
        {
            start: '08:00',
            end: '10:00',
            activity: '起床洗漱、用早餐并整理今日安排',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '',
            props: '',
            withWhom: '',
            mood: '清醒平静',
        },
        {
            start: '10:00',
            end: '12:30',
            activity: `按既定生活背景处理上午事务（${dayType.name}）`,
            scene: sceneHome,
            outfit: outfitDay,
            outfitNote: '',
            props: propMain,
            withWhom: '',
            mood: dayType.id === 'busy' ? '专注忙碌' : '从容有序',
        },
        {
            start: '12:30',
            end: '14:30',
            activity: '午间用餐与短暂休整',
            scene: sceneHome,
            outfit: outfitDay,
            outfitNote: '',
            props: '',
            withWhom: '',
            mood: '平稳舒缓',
        },
        {
            start: '14:30',
            end: '18:30',
            activity: reqHint || (isOuting ? `外出处理安排或散心（${dayType.name}）` : `按习惯推进下午事务或个人兴趣（${dayType.name}）`),
            scene: isOuting ? sceneOut : sceneHome,
            outfit: outfitDay,
            outfitNote: '',
            props: propMain,
            withWhom: isOuting && friendName ? friendName : '',
            mood: '状态在线',
        },
        {
            start: '18:30',
            end: '21:30',
            activity: '晚间用餐、整理思绪与放松',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '',
            props: '',
            withWhom: '',
            mood: '轻松平和',
        },
        {
            start: '21:30',
            end: '23:59',
            activity: `${roleName || '角色'}的晚间自由时间，处理收尾后准备休息`,
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '',
            props: '',
            withWhom: '',
            mood: '安静收尾',
        },
    ];
}
function standardDay({ sceneHome, outfitHome, dayType, outfitDay, propMain, reqHint, isOuting, sceneOut, friendName, roleName, }) {
    return [
        {
            start: '00:00',
            end: '08:00',
            activity: '窝在被窝里睡觉休息，偶尔半睡半醒翻个身',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '舒适睡衣',
            props: '小枕头、手机充着电',
            withWhom: '',
            mood: '沉睡安静',
        },
        {
            start: '08:00',
            end: '10:00',
            activity: '赖会儿床后慢悠悠洗漱、啃早点，顺手翻翻消息',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '刚起床有点乱翘的头发',
            props: '温水、早餐吐司',
            withWhom: '',
            mood: '刚醒迷糊',
        },
        {
            start: '10:00',
            end: '12:30',
            activity: dayType.id === 'workday' || dayType.id === 'busy'
                ? `按自己的节奏处理今天正事（${dayType.name}）`
                : '看会儿感兴趣的帖子、折腾小玩意或听歌摸鱼',
            scene: sceneHome,
            outfit: outfitDay,
            outfitNote: '',
            props: propMain,
            withWhom: '',
            mood: dayType.id === 'busy' ? '专注忙碌' : '轻松自在',
        },
        {
            start: '12:30',
            end: '14:30',
            activity: '解决午饭并午休打盹，顺便刷几条好玩的动态',
            scene: sceneHome,
            outfit: outfitDay,
            outfitNote: '',
            props: '外卖/热饭、手机',
            withWhom: '',
            mood: '慵懒惬意',
        },
        {
            start: '14:30',
            end: '18:30',
            activity: reqHint || (isOuting ? '换身清爽衣服出门逛逛、喝口热饮或找乐子' : '宅着看番打游戏，兴致来了在群里找大家聊天'),
            scene: isOuting ? sceneOut : sceneHome,
            outfit: outfitDay,
            outfitNote: isOuting ? '搭配外出的小包或外套' : '',
            props: propMain,
            withWhom: isOuting && friendName ? friendName : '',
            mood: '元气活跃',
        },
        {
            start: '18:30',
            end: '21:30',
            activity: '吃晚饭、散散步或回来冲个澡换上居家服放松',
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '洗完澡换回宽松衣服',
            props: '热茶/饮料',
            withWhom: '',
            mood: '放松满足',
        },
        {
            start: '21:30',
            end: '23:59',
            activity: `${roleName || '当前角色'}的夜猫子冲浪时间：冒泡吐槽、看新梗，困了准备睡觉`,
            scene: sceneHome,
            outfit: outfitHome,
            outfitNote: '夜里偏舒适随意',
            props: '手机、床头夜灯',
            withWhom: '',
            mood: '夜深偏困',
        },
    ];
}
export function buildFallbackDaySlots(input) {
    const context = deriveDayContext(input);
    return context.hasCustomBg ? customDay(context) : standardDay(context);
}
