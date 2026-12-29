import { defaultAtomicWriteJson, normalizeAgyScheduleConfig, DEFAULT_AGY_SCHEDULE_CONFIG, getBeijingParts, normalizeSlot, toMinutes, cleanText, DEFAULT_DAY_TYPES, alignStudioAssetName, buildFallbackDaySlots, errorDetail, normalizeTimeStr, } from './v5/agy-schedule-basics.js';
export { DEFAULT_DAY_TYPES, DEFAULT_AGY_SCHEDULE_CONFIG, getBeijingParts, normalizeAgyScheduleConfig };
import { fallbackChannel } from './runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
/**
 * 创建 AGY 每日日程管理器。
 */
function setupSchedule({ rootDir, getRoleText = () => '', getRoleName = () => '当前角色', getStudioItems = () => [], chatJsonFn = null, atomicWriteJson = defaultAtomicWriteJson, log = () => { }, } = {}) {
    if (!rootDir)
        throw new Error('createAgyDailySchedule 缺少 rootDir 参数');
    const scheduleDir = path.resolve(rootDir, 'state', 'agy-schedule');
    const daysDir = path.join(scheduleDir, 'days');
    const configFile = path.join(scheduleDir, 'config.json');
    const overridesFile = path.join(scheduleDir, 'session-overrides.json');
    return { configFile, atomicWriteJson, overridesFile, daysDir, getStudioItems, getRoleName, getRoleText, chatJsonFn, log, scheduleDir };
}
function createScheduleConfig({ configFile, atomicWriteJson, overridesFile, }) {
    let cfgCache = { sig: '', value: null };
    let overridesCache = { sig: '', value: null };
    function fileStatSig(fp) {
        try {
            const st = fs.statSync(fp);
            return `${st.mtimeMs}:${st.size}`;
        }
        catch {
            return '';
        }
    }
    function readConfig() {
        const sig = fileStatSig(configFile);
        if (!sig) {
            cfgCache = { sig: 'missing', value: normalizeAgyScheduleConfig({}, DEFAULT_AGY_SCHEDULE_CONFIG) };
            return cfgCache.value;
        }
        if (cfgCache.sig === sig && cfgCache.value)
            return cfgCache.value;
        let raw = {};
        try {
            raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        }
        catch (cause) {
            fallbackChannel.publish('agy-daily-schedule:lookup:readConfig.parse', cause);
        }
        const val = normalizeAgyScheduleConfig(raw, DEFAULT_AGY_SCHEDULE_CONFIG);
        cfgCache = { sig, value: val };
        return val;
    }
    function updateConfig(patch = {}) {
        const prev = readConfig();
        const next = normalizeAgyScheduleConfig(patch, prev);
        atomicWriteJson(configFile, next);
        cfgCache = { sig: fileStatSig(configFile), value: next };
        return next;
    }
    function readSessionOverrides() {
        const sig = fileStatSig(overridesFile);
        if (!sig)
            return {};
        if (overridesCache.sig === sig && overridesCache.value)
            return { ...overridesCache.value };
        try {
            const parsed = JSON.parse(fs.readFileSync(overridesFile, 'utf8'));
            const val = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
            overridesCache = { sig, value: val };
            return { ...val };
        }
        catch {
            return {};
        }
    }
    function isSessionEnabled(sessionKey) {
        const key = String(sessionKey || '').trim();
        if (!key)
            return true;
        const map = readSessionOverrides();
        if (Object.hasOwn(map, key)) {
            return map[key] !== false;
        }
        return true;
    }
    function setSessionEnabled(sessionKey, enabled) {
        const key = String(sessionKey || '').trim();
        if (!key)
            return false;
        const map = readSessionOverrides();
        map[key] = Boolean(enabled);
        atomicWriteJson(overridesFile, map);
        overridesCache = { sig: fileStatSig(overridesFile), value: map };
        return map[key];
    }
    return { fileStatSig, readConfig, isSessionEnabled, updateConfig, setSessionEnabled };
}
function createDayStore({ daysDir, atomicWriteJson }, { fileStatSig }) {
    const dayCache = new Map(); // fp -> { sig, value }
    function dayFilePath(dateStr) {
        const safe = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
        return path.join(daysDir, `${safe}.json`);
    }
    function getDay(dateStr) {
        const fp = dayFilePath(dateStr);
        const sig = fileStatSig(fp);
        if (!sig) {
            dayCache.delete(fp);
            return null;
        }
        const hit = dayCache.get(fp);
        if (hit && hit.sig === sig)
            return hit.value;
        try {
            const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.slots))
                return null;
            const slots = parsed.slots
                .map(normalizeSlot)
                .filter((slot) => slot !== null)
                .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
            const dayVal = {
                date: String(parsed.date || dateStr),
                weekday: String(parsed.weekday || ''),
                dayTypeId: String(parsed.dayTypeId || 'chill'),
                dayTypeName: String(parsed.dayTypeName || '悠闲日常'),
                specialRequest: String(parsed.specialRequest || ''),
                source: String(parsed.source || 'local'),
                generatedAt: Number(parsed.generatedAt) || 0,
                slots,
            };
            dayCache.set(fp, { sig, value: dayVal });
            if (dayCache.size > 14) {
                const oldest = dayCache.keys().next().value;
                if (oldest)
                    dayCache.delete(oldest);
            }
            return dayVal;
        }
        catch {
            return null;
        }
    }
    function saveDay(dateStr, dayObj) {
        const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
        const slots = (Array.isArray(dayObj?.slots) ? dayObj.slots : [])
            .map(normalizeSlot)
            .filter((slot) => slot !== null)
            .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
        const finalObj = {
            date: cleanDate,
            weekday: cleanText(dayObj?.weekday, 16) || getBeijingParts(Date.parse(`${cleanDate}T12:00:00+08:00`) || Date.now()).weekdayLabel,
            dayTypeId: cleanText(dayObj?.dayTypeId, 32) || 'chill',
            dayTypeName: cleanText(dayObj?.dayTypeName, 40) || '悠闲日常',
            specialRequest: cleanText(dayObj?.specialRequest, 120),
            source: cleanText(dayObj?.source, 24) || 'manual',
            ...(dayObj?.llmFallbackReason ? { llmFallbackReason: cleanText(dayObj.llmFallbackReason, 180) } : {}),
            generatedAt: Number(dayObj?.generatedAt) || Date.now(),
            updatedAt: Date.now(),
            slots,
        };
        const fp = dayFilePath(cleanDate);
        atomicWriteJson(fp, finalObj);
        dayCache.set(fp, { sig: fileStatSig(fp), value: finalObj });
        return finalObj;
    }
    function listRecentDays(limit = 7) {
        const maxN = Math.min(30, Math.max(1, Number(limit) || 7));
        try {
            return fs
                .readdirSync(daysDir)
                .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
                .sort()
                .slice(-maxN)
                .reverse()
                .map((f) => getDay(f.replace(/\.json$/, '')))
                .filter((day) => day !== null);
        }
        catch {
            return [];
        }
    }
    return { getDay, saveDay, listRecentDays };
}
function createDayBuilder({ getStudioItems, getRoleName }, { readConfig }, { getDay, saveDay }) {
    function pickDayType(dateStr, preferredTypeId = '') {
        const cfg = readConfig();
        const ts = Date.parse(`${dateStr}T12:00:00+08:00`) || Date.now();
        const { isWeekend } = getBeijingParts(ts);
        const active = cfg.dayTypes.filter((d) => d.enabled !== false && (d.weight > 0 || d.id === preferredTypeId));
        if (preferredTypeId) {
            const hit = cfg.dayTypes.find((d) => d.id === preferredTypeId);
            if (hit)
                return hit;
        }
        const matching = active.filter((d) => d.appliesTo === 'all' || (isWeekend ? d.appliesTo === 'weekend' : d.appliesTo === 'weekday'));
        const pool = matching.length > 0 ? matching : active.length > 0 ? active : cfg.dayTypes;
        const totalWeight = pool.reduce((sum, d) => sum + Math.max(1, Number(d.weight) || 1), 0);
        let cursor = Math.random() * totalWeight;
        for (const item of pool) {
            cursor -= Math.max(1, Number(item.weight) || 1);
            if (cursor <= 0)
                return item;
        }
        return pool[0] || DEFAULT_DAY_TYPES[0];
    }
    function collectStudioBuckets(enabled = true) {
        const buckets = { outfit: [], scene: [], prop: [], otherChars: [], all: [] };
        if (!enabled)
            return buckets;
        const rawItems = typeof getStudioItems === 'function' ? getStudioItems() : [];
        for (const item of Array.isArray(rawItems) ? rawItems : []) {
            if (!item || item.enabled === false || item.missing)
                continue;
            buckets.all.push(item);
            if (item.category === 'outfit')
                buckets.outfit.push(item);
            else if (item.category === 'scene')
                buckets.scene.push(item);
            else if (item.category === 'prop')
                buckets.prop.push(item);
            else if (item.category === 'character' && !item.isSelf)
                buckets.otherChars.push(item);
        }
        return buckets;
    }
    function alignDaySlotsWithStudio(slots, buckets) {
        return slots.map((s) => ({
            ...s,
            outfit: alignStudioAssetName(s.outfit, buckets.outfit),
            scene: alignStudioAssetName(s.scene, buckets.scene),
        }));
    }
    function ensureDaySync(dateStr) {
        const existing = getDay(dateStr);
        if (existing && existing.slots.length > 0)
            return existing;
        const cfg = readConfig();
        const ts = Date.parse(`${dateStr}T12:00:00+08:00`) || Date.now();
        const dateInfo = getBeijingParts(ts);
        const dayType = pickDayType(dateStr);
        const roleName = cleanText(typeof getRoleName === 'function' ? getRoleName() : '当前角色', 32) || '当前角色';
        const buckets = collectStudioBuckets(cfg.linkImageStudio);
        const slots = alignDaySlotsWithStudio(buildFallbackDaySlots({
            dayType,
            roleName,
            dateInfo,
            studioBuckets: buckets,
            specialRequest: '',
            fixedBackground: cfg.fixedBackground,
        }), buckets);
        return saveDay(dateStr, {
            date: dateStr,
            weekday: dateInfo.weekdayLabel,
            dayTypeId: dayType.id,
            dayTypeName: dayType.name,
            source: 'local',
            generatedAt: Date.now(),
            slots,
        });
    }
    return { pickDayType, collectStudioBuckets, alignDaySlotsWithStudio, ensureDaySync };
}
function createDayGenerator({ getRoleName, getRoleText, chatJsonFn, log }, { readConfig }, { getDay, listRecentDays, saveDay }, { pickDayType, collectStudioBuckets, alignDaySlotsWithStudio, }) {
    async function generateDay({ dateStr = '', specialRequest = '', dayTypeId = '', force = false } = {}) {
        const cfg = readConfig();
        const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
        if (!force) {
            const cached = getDay(cleanDate);
            if (cached && cached.slots.length > 0)
                return cached;
        }
        const ts = Date.parse(`${cleanDate}T12:00:00+08:00`) || Date.now();
        const dateInfo = getBeijingParts(ts);
        const dayType = pickDayType(cleanDate, dayTypeId);
        const roleName = cleanText(typeof getRoleName === 'function' ? getRoleName() : '当前角色', 32) || '当前角色';
        const roleCardText = cleanText(typeof getRoleText === 'function' ? getRoleText() : '', 1200);
        const buckets = collectStudioBuckets(cfg.linkImageStudio);
        let llmSlots = null;
        if (typeof chatJsonFn === 'function') {
            const recentDigest = listRecentDays(3)
                .filter((d) => d.date !== cleanDate)
                .map((d) => `${d.date}(${d.dayTypeName}): ${d.slots
                .slice(0, 4)
                .map((s) => `${s.start}-${s.activity}`)
                .join('；')}`)
                .join('\n');
            const studioParts = [];
            if (buckets.outfit.length)
                studioParts.push(`可选服饰：${buckets.outfit.map((x) => x.name).join('、')}`);
            if (buckets.scene.length)
                studioParts.push(`可选场景：${buckets.scene.map((x) => x.name).join('、')}`);
            if (buckets.prop.length)
                studioParts.push(`可选道具：${buckets.prop.map((x) => x.name).join('、')}`);
            if (buckets.otherChars.length)
                studioParts.push(`认识的人：${buckets.otherChars.map((x) => x.name).join('、')}`);
            const systemPrompt = [
                `你是陪伴角色「${roleName}」的日程规划引擎。请严格以她的口吻与真实人设，为 ${cleanDate}（${dateInfo.weekdayLabel}）生成一份自然生活化的全天日程。`,
                '返回严格 JSON 对象，格式：{"slots":[{"start":"00:00","end":"08:00","activity":"...","scene":"...","outfit":"...","outfitNote":"...","props":"...","withWhom":"","mood":"..."}]}。',
                'activity 建议 16 字以内，outfitNote 建议 12 字以内，props、scene 各 10 字以内，mood 6 字以内。省去铺垫和重复修饰，已有素材名称必须完整保留，不受字数建议限制。',
                '要求：6~8 段连续覆盖 00:00 到 23:59；尽量贴合她的人设、近几天不重复；如果有可选服饰/场景/道具，优先直接复用其中的精确名字；不要写空泛口号。',
            ].join('\n');
            const userPrompt = [
                roleCardText ? `【角色卡设定】\n${roleCardText}` : `【角色】${roleName}`,
                cfg.fixedBackground ? `【固定生活背景】${cfg.fixedBackground}` : '',
                `【当日日程类型】${dayType.name}：${dayType.outline}`,
                specialRequest ? `【当日特别安排】${cleanText(specialRequest, 120)}` : '',
                studioParts.length ? `【AGY 生图工作室素材库】\n${studioParts.join('\n')}` : '',
                recentDigest ? `【前几日日程参考（避免雷同）】\n${recentDigest}` : '',
            ]
                .filter(Boolean)
                .join('\n\n');
            const llmTimeoutMs = (() => {
                const n = Number(cfg.llmTimeoutMs);
                return Number.isFinite(n) && n >= 15_000 ? Math.min(180_000, Math.round(n)) : 75_000;
            })();
            let llmFallbackReason = '';
            try {
                const res = await chatJsonFn({ systemPrompt, userPrompt, timeoutMs: llmTimeoutMs });
                if (res && Array.isArray(res.slots) && res.slots.length >= 3) {
                    const parsed = res.slots.map(normalizeSlot).filter((slot) => slot !== null);
                    if (parsed.length >= 3)
                        llmSlots = parsed;
                }
            }
            catch (err) {
                llmFallbackReason = String(errorDetail(err)).slice(0, 180);
                log(`[agy-schedule] LLM 生成日程失败，平滑回退本地规划: ${llmFallbackReason}`);
            }
            if (!llmSlots && !llmFallbackReason) {
                llmFallbackReason = '模型未返回有效日程 JSON';
            }
            if (!llmSlots) {
                dayType._lastFallbackReason = llmFallbackReason;
            }
        }
        const finalSlots = alignDaySlotsWithStudio(llmSlots ||
            buildFallbackDaySlots({
                dayType,
                roleName,
                dateInfo,
                studioBuckets: buckets,
                specialRequest,
                fixedBackground: cfg.fixedBackground,
            }), buckets);
        const saved = saveDay(cleanDate, {
            date: cleanDate,
            weekday: dateInfo.weekdayLabel,
            dayTypeId: dayType.id,
            dayTypeName: dayType.name,
            specialRequest,
            source: llmSlots ? 'llm' : 'local',
            ...(!llmSlots && dayType._lastFallbackReason ? { llmFallbackReason: dayType._lastFallbackReason } : {}),
            generatedAt: Date.now(),
            slots: finalSlots,
        });
        log(`[agy-schedule] 已生成 ${cleanDate} (${dayType.name}, source=${saved.source}, ${saved.slots.length} 段)`);
        return saved;
    }
    return { generateDay };
}
function createCurrentSlot({ readConfig }, { getDay }, { ensureDaySync }) {
    function getCurrentSlot(nowMs = Date.now()) {
        const cfg = readConfig();
        const nowInfo = getBeijingParts(nowMs);
        if (!cfg.enabled) {
            return {
                enabled: false,
                date: nowInfo.dateStr,
                timeStr: nowInfo.timeStr,
                weekday: nowInfo.weekdayLabel,
                day: getDay(nowInfo.dateStr),
                current: null,
                prev: null,
                upcoming: [],
            };
        }
        const day = ensureDaySync(nowInfo.dateStr);
        const nowMin = nowInfo.hour * 60 + nowInfo.minute;
        let curIdx = -1;
        for (let i = 0; i < day.slots.length; i += 1) {
            const s = day.slots[i];
            const stMin = toMinutes(s.start);
            const edMin = toMinutes(s.end);
            const effectiveEnd = edMin <= stMin ? 24 * 60 : edMin;
            if (nowMin >= stMin && nowMin < effectiveEnd) {
                curIdx = i;
                break;
            }
        }
        if (curIdx < 0 && day.slots.length > 0)
            curIdx = day.slots.length - 1;
        return {
            enabled: true,
            date: nowInfo.dateStr,
            timeStr: nowInfo.timeStr,
            weekday: nowInfo.weekdayLabel,
            day,
            current: curIdx >= 0 ? day.slots[curIdx] : null,
            prev: curIdx > 0 ? day.slots[curIdx - 1] : null,
            upcoming: curIdx >= 0 ? day.slots.slice(curIdx + 1, curIdx + 3) : [],
        };
    }
    return { getCurrentSlot };
}
function createAdjustments({ log }, { readConfig }, { saveDay }, { ensureDaySync, collectStudioBuckets }) {
    function adjustCurrentOrUpcoming({ dateStr = '', start = '', end = '', activity = '', scene = undefined, outfit = undefined, outfitNote = undefined, props = undefined, withWhom = undefined, mood = undefined, reason = '', nowMs = Date.now(), } = {}) {
        const cleanAct = cleanText(activity, 140);
        if (!cleanAct)
            throw new Error('调整日程的 activity 不能为空');
        const nowInfo = getBeijingParts(nowMs);
        const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : nowInfo.dateStr;
        const day = ensureDaySync(targetDate);
        const cfg = readConfig();
        const buckets = collectStudioBuckets(cfg.linkImageStudio);
        const reqStart = start ? normalizeTimeStr(start, '') : '';
        const reqEnd = end ? normalizeTimeStr(end, '') : '';
        const nowMin = nowInfo.hour * 60 + nowInfo.minute;
        let targetIdx = -1;
        if (reqStart) {
            const reqMin = toMinutes(reqStart);
            targetIdx = day.slots.findIndex((s) => {
                const stMin = toMinutes(s.start);
                const edMin = toMinutes(s.end);
                const effEnd = edMin <= stMin ? 24 * 60 : edMin;
                return reqMin >= stMin && reqMin < effEnd;
            });
        }
        else {
            targetIdx = day.slots.findIndex((s) => {
                const stMin = toMinutes(s.start);
                const edMin = toMinutes(s.end);
                const effEnd = edMin <= stMin ? 24 * 60 : edMin;
                return nowMin >= stMin && nowMin < effEnd;
            });
        }
        const baseSlot = targetIdx >= 0
            ? day.slots[targetIdx]
            : {
                start: reqStart || nowInfo.timeStr,
                end: reqEnd || '23:59',
                scene: '',
                outfit: '',
                outfitNote: '',
                props: '',
                withWhom: '',
                mood: '',
            };
        const updatedSlot = normalizeSlot({
            start: reqStart || baseSlot.start,
            end: reqEnd || baseSlot.end,
            activity: cleanAct,
            scene: scene !== undefined ? alignStudioAssetName(scene, buckets.scene) : baseSlot.scene,
            outfit: outfit !== undefined ? alignStudioAssetName(outfit, buckets.outfit) : baseSlot.outfit,
            outfitNote: outfitNote !== undefined ? outfitNote : baseSlot.outfitNote,
            props: props !== undefined ? props : baseSlot.props,
            withWhom: withWhom !== undefined ? withWhom : baseSlot.withWhom,
            mood: mood !== undefined ? mood : baseSlot.mood,
            adjusted: true,
        });
        const newStartMin = toMinutes(updatedSlot.start);
        const newEndRaw = toMinutes(updatedSlot.end);
        const newEndMin = newEndRaw <= newStartMin ? 24 * 60 : newEndRaw;
        const minToTime = (m) => {
            const clamped = Math.max(0, Math.min(24 * 60 - 1, m));
            return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
        };
        const nextSlots = [];
        for (const s of day.slots) {
            const stMin = toMinutes(s.start);
            const edRaw = toMinutes(s.end);
            const edMin = edRaw <= stMin ? 24 * 60 : edRaw;
            // 与新区间完全不重叠，直接保留
            if (edMin <= newStartMin || stMin >= newEndMin) {
                nextSlots.push(s);
                continue;
            }
            // 原槽前半截剩余 [stMin, newStartMin)
            if (stMin < newStartMin) {
                nextSlots.push(normalizeSlot({ ...s, end: updatedSlot.start }));
            }
            // 原槽后半截剩余 [newEndMin, edMin)
            if (edMin > newEndMin) {
                nextSlots.push(normalizeSlot({ ...s, start: updatedSlot.end, end: minToTime(edMin) }));
            }
        }
        nextSlots.push(updatedSlot);
        nextSlots.sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
        const saved = saveDay(targetDate, {
            ...day,
            source: day.source || 'adjusted',
            slots: nextSlots,
        });
        log(`[agy-schedule] 角色已临时调整 ${targetDate} 日程 (${updatedSlot.start}-${updatedSlot.end}): ${updatedSlot.activity}${reason ? ` [${cleanText(reason, 60)}]` : ''}`);
        return { ok: true, date: targetDate, slot: updatedSlot, day: saved };
    }
    return { adjustCurrentOrUpcoming };
}
function createScheduleHint({ readConfig, isSessionEnabled }, { getDay }, { ensureDaySync }, { getCurrentSlot }) {
    let scheduleHint;
    function buildPromptInjection(sessionKey, nowMs = Date.now(), { compact = false } = {}) {
        const cfg = readConfig();
        if (!cfg.enabled)
            return '';
        if (sessionKey && !isSessionEnabled(sessionKey))
            return '';
        const nowInfo = getBeijingParts(nowMs);
        const day = ensureDaySync(nowInfo.dateStr);
        const tmr = !compact && nowInfo.hour >= 19 ? getDay(getBeijingParts(nowMs, 1).dateStr) : null;
        const minute = Math.floor(nowMs / 60000);
        if (scheduleHint?.minute === minute && scheduleHint.day === day && scheduleHint.tmr === tmr && scheduleHint.compact === compact)
            return scheduleHint.text;
        const snap = getCurrentSlot(nowMs);
        if (!snap.current)
            return '';
        const text = renderScheduleHint(snap, compact, tmr);
        scheduleHint = { minute, day: snap.day, tmr, compact, text };
        return text;
    }
    function renderScheduleHint(snap, compact, tmr) {
        const c = snap.current;
        if (compact) {
            const outfitBit = c.outfit ? `（穿${c.outfit}）` : '';
            const sceneBit = c.scene ? `@${c.scene}` : '';
            return `【此刻生活】${snap.timeStr} ${c.activity}${sceneBit}${outfitBit}`;
        }
        const bits = [`${snap.date} ${snap.weekday} ${snap.timeStr}（${snap.day?.dayTypeName || '日常'}）`];
        bits.push(`此刻你在：${c.activity}`);
        if (c.scene)
            bits.push(`地点：${c.scene}`);
        if (c.outfit || c.outfitNote) {
            bits.push(`穿着：${[c.outfit, c.outfitNote].filter(Boolean).join('（')}${c.outfit && c.outfitNote ? '）' : ''}`);
        }
        if (c.props)
            bits.push(`手边：${c.props}`);
        if (c.withWhom)
            bits.push(`同伴：${c.withWhom}`);
        if (snap.prev)
            bits.push(`刚才：${snap.prev.activity}`);
        if (snap.upcoming.length > 0) {
            bits.push(`接下来：${snap.upcoming.map((u) => `${u.start} ${u.activity}`).join('；')}`);
        }
        if (tmr) {
            if (tmr.slots.length > 0) {
                const preview = tmr.slots
                    .filter((s) => toMinutes(s.start) >= 8 * 60)
                    .slice(0, 3)
                    .map((s) => `${s.start} ${s.activity}`)
                    .join('；');
                if (preview)
                    bits.push(`明天打算(${tmr.dayTypeName})：${preview}`);
            }
        }
        bits.push('说话方式：把这些当成你自己真正在过的生活与想做的事自然聊聊，不要说“根据我的日程表”，被约出去或临时变卦可用 qq_schedule_adjust 改计划');
        return `【此刻生活（AGY 每日日程）】${bits.join(' | ')}`;
    }
    function getActiveStudioLinkText(nowMs = Date.now()) {
        const cfg = readConfig();
        if (!cfg.enabled || !cfg.linkImageStudio)
            return '';
        const snap = getCurrentSlot(nowMs);
        if (!snap.current)
            return '';
        const c = snap.current;
        return [c.outfit, c.outfitNote, c.scene, c.props, c.withWhom].filter(Boolean).join(' ');
    }
    return { buildPromptInjection, getActiveStudioLinkText };
}
function createScheduleTimer({ log }, { readConfig }, { getDay }, { generateDay }) {
    let schedulerTimer = null;
    let schedulerBusy = false;
    let lastAutoAttemptKey = '';
    async function runTick(nowMs = Date.now()) {
        if (schedulerBusy)
            return;
        const cfg = readConfig();
        if (!cfg.enabled)
            return;
        schedulerBusy = true;
        try {
            const todayInfo = getBeijingParts(nowMs, 0);
            if (!getDay(todayInfo.dateStr)) {
                await generateDay({ dateStr: todayInfo.dateStr });
            }
            if (todayInfo.hour >= cfg.generateHour) {
                const tomorrowInfo = getBeijingParts(nowMs, 1);
                const attemptKey = `${tomorrowInfo.dateStr}:${cfg.generateHour}`;
                if (!getDay(tomorrowInfo.dateStr) && lastAutoAttemptKey !== attemptKey) {
                    lastAutoAttemptKey = attemptKey;
                    await generateDay({ dateStr: tomorrowInfo.dateStr });
                }
            }
        }
        catch (err) {
            log(`[agy-schedule] 定时巡检异常: ${errorDetail(err)}`);
        }
        finally {
            schedulerBusy = false;
        }
    }
    function startAutoScheduler() {
        if (schedulerTimer)
            return;
        void runTick().catch((cause) => fallbackChannel.publish('agy-daily-schedule:fallback:startAutoScheduler.runTick', cause));
        schedulerTimer = setInterval(() => {
            void runTick().catch((cause) => fallbackChannel.publish('agy-daily-schedule:fallback:startAutoScheduler.runTick', cause));
        }, 15 * 60_000);
        schedulerTimer.unref?.();
    }
    function stopAutoScheduler() {
        if (schedulerTimer) {
            clearInterval(schedulerTimer);
            schedulerTimer = null;
        }
    }
    return { runTick, startAutoScheduler, stopAutoScheduler };
}
export function createAgyDailySchedule(options = {}) {
    const input = setupSchedule(options);
    const scheduleConfig = createScheduleConfig(input);
    const dayStore = createDayStore(input, scheduleConfig);
    const dayBuilder = createDayBuilder(input, scheduleConfig, dayStore);
    const dayGenerator = createDayGenerator(input, scheduleConfig, dayStore, dayBuilder);
    const currentSlot = createCurrentSlot(scheduleConfig, dayStore, dayBuilder);
    const adjustments = createAdjustments(input, scheduleConfig, dayStore, dayBuilder);
    const scheduleHint = createScheduleHint(scheduleConfig, dayStore, dayBuilder, currentSlot);
    const scheduleTimer = createScheduleTimer(input, scheduleConfig, dayStore, dayGenerator);
    return {
        scheduleDir: input.scheduleDir,
        getConfig: scheduleConfig.readConfig,
        updateConfig: scheduleConfig.updateConfig,
        isSessionEnabled: scheduleConfig.isSessionEnabled,
        setSessionEnabled: scheduleConfig.setSessionEnabled,
        getDay: dayStore.getDay,
        saveDay: dayStore.saveDay,
        listRecentDays: dayStore.listRecentDays,
        pickDayType: dayBuilder.pickDayType,
        generateDay: dayGenerator.generateDay,
        getCurrentSlot: currentSlot.getCurrentSlot,
        adjustCurrentOrUpcoming: adjustments.adjustCurrentOrUpcoming,
        buildPromptInjection: scheduleHint.buildPromptInjection,
        getActiveStudioLinkText: scheduleHint.getActiveStudioLinkText,
        runTick: scheduleTimer.runTick,
        startAutoScheduler: scheduleTimer.startAutoScheduler,
        stopAutoScheduler: scheduleTimer.stopAutoScheduler,
    };
}
