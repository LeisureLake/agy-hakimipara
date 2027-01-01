import { defaultAtomicWriteJson, normalizeAgyScheduleConfig, DEFAULT_AGY_SCHEDULE_CONFIG, getBeijingParts, normalizeSlot, toMinutes, cleanText, DEFAULT_DAY_TYPES, alignStudioAssetName, buildFallbackDaySlots, errorDetail, normalizeTimeStr, } from './v5/agy-schedule-basics.js';
export { DEFAULT_DAY_TYPES, DEFAULT_AGY_SCHEDULE_CONFIG, getBeijingParts, normalizeAgyScheduleConfig };
import { fallbackChannel } from './runtime-error-telemetry.js';
import { inOrder } from './v5/atomic-json-writer.js';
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
    const commit = scheduleCommit(atomicWriteJson);
    return { configFile, atomicWriteJson, commit, overridesFile, daysDir, getStudioItems, getRoleName, getRoleText, chatJsonFn, log, scheduleDir };
}
function scheduleObject(bytes) {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw Error('日程文件格式无效');
    return value;
}
function scheduleError(cause) {
    const code = cause instanceof SyntaxError || cause instanceof TypeError ? '格式错误' : '读取失败或格式无效';
    // Do not echo the parser's input, local path, or private schedule fields.
    const error = Error('日程存档' + code + '，请检查原文件后重试');
    fallbackChannel.publish('agy-daily-schedule:protected-read', error);
    return error;
}
function signature(st) {
    if (!st)
        return '';
    if (!st.isFile())
        throw Error('日程存档不是普通文件');
    return `${st.dev}:${st.ino}:${st.ctimeNs}:${st.mtimeNs}:${st.size}`;
}
function scheduleCommit(writer) {
    // Do the entire read/modify/write in the same per-file queue. Older embedders
    // supply a synchronous writer only. No queued value is visible as committed.
    return function commit(file, prepare, refresh, cancelled) {
        return inOrder(file, async () => {
            if (cancelled?.())
                throw Error('日程保存已取消');
            const revision = await diskRevision(file);
            const { data, result } = prepare();
            async function beforeCommit() {
                if (await diskRevision(file) !== revision)
                    throw Error('日程已更改，请重新载入后再试');
                if (cancelled?.())
                    throw Error('日程保存已取消');
            }
            try {
                if (writer.async)
                    await writer.async(file, data, { beforeCommit });
                else
                    writer(file, data);
            }
            catch (cause) {
                if (cause instanceof Error && cause.message.startsWith('日程'))
                    throw cause;
                throw Error('日程写入失败，请检查空间和权限后重试', { cause });
            }
            refresh();
            return result;
        });
    };
}
async function diskRevision(file) {
    try {
        return signature(await fs.promises.stat(file, { bigint: true }));
    }
    catch (cause) {
        if (cause?.code === 'ENOENT')
            return '';
        throw scheduleError(cause);
    }
}
function createScheduleConfig({ configFile, atomicWriteJson, commit, overridesFile, }) {
    let cfgCache;
    let overridesCache = { sig: '', value: null };
    function fileStatSig(fp) {
        const st = fs.statSync(fp, { throwIfNoEntry: false, bigint: true });
        return signature(st);
    }
    function readConfig(fresh = false) {
        try {
            const sig = fileStatSig(configFile);
            if (!fresh && cfgCache?.sig === sig)
                return cfgCache;
            const raw = sig ? scheduleObject(fs.readFileSync(configFile)) : {};
            if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean')
                throw Error('日程开关无效');
            if (raw.dayTypes !== undefined && !Array.isArray(raw.dayTypes))
                throw Error('日程类型无效');
            cfgCache = { sig, raw, value: normalizeAgyScheduleConfig(raw) };
            return cfgCache;
        }
        catch (cause) {
            cfgCache = undefined;
            throw scheduleError(cause);
        }
    }
    function getConfig() {
        try {
            return readConfig().value;
        }
        catch {
            // Failed reads must not start automatic generation.
            return { ...DEFAULT_AGY_SCHEDULE_CONFIG, enabled: false };
        }
    }
    function configChange(patch) {
        const { raw, value } = readConfig(true);
        const next = normalizeAgyScheduleConfig(patch, value);
        return { data: { ...raw, ...next }, result: next };
    }
    function updateConfig(patch = {}) {
        const change = configChange(patch);
        atomicWriteJson(configFile, change.data);
        cfgCache = undefined;
        return change.result;
    }
    updateConfig.async = (patch = {}, cancelled) => commit(configFile, () => configChange(patch), () => { cfgCache = undefined; }, cancelled);
    function readSessionOverrides(fresh = false) {
        try {
            const sig = fileStatSig(overridesFile);
            if (!sig)
                return {};
            if (!fresh && overridesCache.sig === sig && overridesCache.value)
                return { ...overridesCache.value };
            const data = scheduleObject(fs.readFileSync(overridesFile));
            if (!Object.values(data).every(value => typeof value === 'boolean'))
                throw Error('日程会话开关无效');
            const value = data;
            overridesCache = { sig, value };
            return { ...value };
        }
        catch (cause) {
            overridesCache.value = null;
            throw scheduleError(cause);
        }
    }
    function isSessionEnabled(sessionKey) {
        const key = String(sessionKey || '').trim();
        if (!key)
            return true;
        try {
            return readSessionOverrides()[key] !== false;
        }
        catch {
            // Corrupt overrides cannot silently enable a disabled conversation.
            return false;
        }
    }
    function setSessionEnabled(sessionKey, enabled) {
        const key = String(sessionKey || '').trim();
        if (!key)
            return false;
        const map = { ...readSessionOverrides(true), [key]: Boolean(enabled) };
        atomicWriteJson(overridesFile, map);
        overridesCache.value = null;
        return map[key];
    }
    setSessionEnabled.async = async (sessionKey, enabled) => {
        const key = String(sessionKey || '').trim();
        if (!key)
            return false;
        return commit(overridesFile, () => ({
            data: { ...readSessionOverrides(true), [key]: Boolean(enabled) }, result: Boolean(enabled),
        }), () => { overridesCache.value = null; });
    };
    return { fileStatSig, readConfig: getConfig, isSessionEnabled, updateConfig, setSessionEnabled };
}
function createDayStore({ daysDir, atomicWriteJson, commit }, { fileStatSig }) {
    const dayCache = new Map(); // fp -> { sig, value }
    function dayFilePath(dateStr) {
        const safe = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
        return path.join(daysDir, `${safe}.json`);
    }
    function daySignature(dateStr) {
        try {
            return fileStatSig(dayFilePath(dateStr));
        }
        catch (cause) {
            throw scheduleError(cause);
        }
    }
    function getDay(dateStr, sig = daySignature(dateStr), fresh = false) {
        const fp = dayFilePath(dateStr);
        const hit = dayCache.get(fp);
        if (!fresh && sig && hit?.sig === sig)
            return hit;
        dayCache.delete(fp);
        if (!sig)
            return null;
        try {
            const raw = scheduleObject(fs.readFileSync(fp));
            if (!Array.isArray(raw.slots))
                throw Error('日程时段无效');
            const value = normalizeDay(dateStr, raw, raw.slots);
            const entry = { sig, value, raw };
            dayCache.set(fp, entry);
            if (dayCache.size > 14) {
                const oldest = dayCache.keys().next().value;
                if (oldest)
                    dayCache.delete(oldest);
            }
            return entry;
        }
        catch (cause) {
            throw scheduleError(cause);
        }
    }
    function normalizeDay(dateStr, parsed, slotsInput) {
        const slots = slotsInput
            .map(normalizeSlot)
            .filter((slot) => slot !== null)
            .sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
        if (slots.length !== slotsInput.length)
            throw Error('日程时段无效');
        return {
            date: String(parsed.date || dateStr),
            weekday: String(parsed.weekday || ''),
            dayTypeId: String(parsed.dayTypeId || 'chill'),
            dayTypeName: String(parsed.dayTypeName || '悠闲日常'),
            specialRequest: String(parsed.specialRequest || ''),
            source: String(parsed.source || 'local'),
            generatedAt: Number(parsed.generatedAt) || 0,
            slots,
        };
    }
    function dayForDisplay(dateStr) {
        try {
            return getDay(dateStr)?.value ?? null;
        }
        catch {
            // Read-only clients keep their null contract. Writers use the strict reader.
            return null;
        }
    }
    function normalizeDate(dateStr) {
        return /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
    }
    function makeDay(cleanDate, dayObj) {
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
        return finalObj;
    }
    function dayChange(cleanDate, dayObj, expected) {
        const sig = daySignature(cleanDate);
        if (expected !== undefined && expected !== sig)
            throw Error('日程已更改，请重新载入后再试');
        const prior = getDay(cleanDate, sig, true)?.raw;
        const result = makeDay(cleanDate, dayObj);
        return { data: { ...prior, ...result }, result };
    }
    function saveDay(dateStr, dayObj, expected) {
        const cleanDate = normalizeDate(dateStr);
        const fp = dayFilePath(cleanDate);
        const change = dayChange(cleanDate, dayObj, expected);
        atomicWriteJson(fp, change.data);
        dayCache.delete(fp);
        return change.result;
    }
    saveDay.async = (dateStr, day, expected, cancelled) => {
        const cleanDate = normalizeDate(dateStr);
        const fp = dayFilePath(cleanDate);
        return commit(fp, () => dayChange(cleanDate, typeof day === 'function' ? day() : day, expected), () => dayCache.delete(fp), cancelled);
    };
    function listRecentDays(limit = 7) {
        const maxN = Math.min(30, Math.max(1, Number(limit) || 7));
        try {
            return fs
                .readdirSync(daysDir)
                .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
                .sort()
                .slice(-maxN)
                .reverse()
                .map((f) => dayForDisplay(f.replace(/\.json$/, '')))
                .filter((day) => day !== null);
        }
        catch {
            return [];
        }
    }
    return { getDay: dayForDisplay, readDay: getDay, daySignature, saveDay, listRecentDays, makeDay, online: !!atomicWriteJson.async };
}
function createDayBuilder({ getStudioItems, getRoleName }, { readConfig }, { readDay, saveDay, makeDay, online }) {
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
    // A synchronous prompt or status lookup cannot wait for disk retries. Keep
    // its local fallback stable while the scheduler owns durable generation.
    let preview;
    function ensureDaySync(dateStr, previewOnly = online) {
        let existing;
        try {
            existing = readDay(dateStr)?.value;
        }
        catch {
            // A temporarily unreadable day is never eligible for automatic replacement.
            return null;
        }
        if (existing && existing.slots.length > 0)
            return existing;
        const cfg = readConfig();
        const ts = Date.parse(`${dateStr}T12:00:00+08:00`) || Date.now();
        const dateInfo = getBeijingParts(ts);
        const dayType = pickDayType(dateStr);
        const roleName = cleanText(typeof getRoleName === 'function' ? getRoleName() : '当前角色', 32) || '当前角色';
        if (previewOnly && preview?.day.date === dateStr && preview.config === cfg && preview.role === roleName)
            return preview.day;
        const buckets = collectStudioBuckets(cfg.linkImageStudio);
        const slots = alignDaySlotsWithStudio(buildFallbackDaySlots({
            dayType,
            roleName,
            dateInfo,
            studioBuckets: buckets,
            specialRequest: '',
            fixedBackground: cfg.fixedBackground,
        }), buckets);
        const day = makeDay(dateStr, {
            date: dateStr,
            weekday: dateInfo.weekdayLabel,
            dayTypeId: dayType.id,
            dayTypeName: dayType.name,
            source: 'local',
            generatedAt: Date.now(),
            slots,
        });
        if (!previewOnly)
            return saveDay(dateStr, day);
        preview = { day, config: cfg, role: roleName };
        return day;
    }
    return { pickDayType, collectStudioBuckets, alignDaySlotsWithStudio, ensureDaySync };
}
function createDayGenerator({ getRoleName, getRoleText, chatJsonFn, log }, { readConfig }, { readDay, daySignature, listRecentDays, saveDay }, { pickDayType, collectStudioBuckets, alignDaySlotsWithStudio, }) {
    async function generateDay({ dateStr = '', specialRequest = '', dayTypeId = '', force = false } = {}, cancelled) {
        const cfg = readConfig();
        const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : getBeijingParts().dateStr;
        const revision = daySignature(cleanDate);
        const cached = readDay(cleanDate, revision)?.value;
        if (!force && cached && cached.slots.length > 0)
            return cached;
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
        const saved = await saveDay.async(cleanDate, {
            date: cleanDate,
            weekday: dateInfo.weekdayLabel,
            dayTypeId: dayType.id,
            dayTypeName: dayType.name,
            specialRequest,
            source: llmSlots ? 'llm' : 'local',
            ...(!llmSlots && dayType._lastFallbackReason ? { llmFallbackReason: dayType._lastFallbackReason } : {}),
            generatedAt: Date.now(),
            slots: finalSlots,
        }, revision, cancelled);
        log(`[agy-schedule] 已生成 ${cleanDate} (${dayType.name}, source=${saved.source}, ${saved.slots.length} 段)`);
        return saved;
    }
    return { generateDay };
}
function createCurrentSlot({ readConfig }, { getDay }, { ensureDaySync }) {
    function getCurrentSlot(nowMs = Date.now()) {
        const cfg = readConfig();
        const nowInfo = getBeijingParts(nowMs);
        const day = cfg.enabled ? ensureDaySync(nowInfo.dateStr) : null;
        if (!day) {
            return {
                enabled: false,
                date: nowInfo.dateStr,
                timeStr: nowInfo.timeStr,
                weekday: nowInfo.weekdayLabel,
                day: cfg.enabled ? null : getDay(nowInfo.dateStr),
                current: null,
                prev: null,
                upcoming: [],
            };
        }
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
    function adjustment({ start = '', end = '', activity = '', scene = undefined, outfit = undefined, outfitNote = undefined, props = undefined, withWhom = undefined, mood = undefined, reason = '', nowMs = Date.now(), }, targetDate) {
        const cleanAct = cleanText(activity, 140);
        if (!cleanAct)
            throw new Error('调整日程的 activity 不能为空');
        const nowInfo = getBeijingParts(nowMs);
        const day = ensureDaySync(targetDate, true);
        if (!day)
            throw Error('日程存档不可用，请检查原文件后重试');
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
        return { next: { ...day, source: day.source || 'adjusted', slots: nextSlots }, updatedSlot, reason };
    }
    function describe(saved, { updatedSlot, reason }) {
        const targetDate = saved.date;
        log(`[agy-schedule] 角色已临时调整 ${targetDate} 日程 (${updatedSlot.start}-${updatedSlot.end}): ${updatedSlot.activity}${reason ? ` [${cleanText(reason, 60)}]` : ''}`);
        return { ok: true, date: targetDate, slot: updatedSlot, day: saved };
    }
    function dateFor(input) {
        const date = String(input.dateStr || '').trim();
        return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getBeijingParts(input.nowMs).dateStr;
    }
    function adjustCurrentOrUpcoming(input = {}) {
        const date = dateFor(input);
        const change = adjustment(input, date);
        return describe(saveDay(date, change.next), change);
    }
    adjustCurrentOrUpcoming.async = async (input = {}, cancelled) => {
        const date = dateFor(input);
        let change;
        const saved = await saveDay.async(date, () => {
            change = adjustment(input, date);
            return change.next;
        }, undefined, cancelled);
        return describe(saved, change);
    };
    return { adjustCurrentOrUpcoming };
}
function createScheduleHint({ readConfig, isSessionEnabled }, { getDay }, { ensureDaySync }, { getCurrentSlot }) {
    let scheduleHint;
    function buildPromptInjection(sessionKey, nowMs = Date.now(), { compact = false, stableSlot = false, scheduleMeta } = {}) {
        if (scheduleMeta)
            delete scheduleMeta.slotText;
        const cfg = readConfig();
        if (!cfg.enabled)
            return '';
        if (sessionKey && !isSessionEnabled(sessionKey))
            return '';
        const nowInfo = getBeijingParts(nowMs);
        const day = ensureDaySync(nowInfo.dateStr);
        if (!day)
            return '';
        const tmr = !compact && nowInfo.hour >= 19 ? getDay(getBeijingParts(nowMs, 1).dateStr) : null;
        const minute = Math.floor(nowMs / 60000);
        if (scheduleHint?.minute === minute && scheduleHint.day === day && scheduleHint.tmr === tmr && scheduleHint.compact === compact && scheduleHint.stableSlot === stableSlot) {
            if (scheduleMeta)
                scheduleMeta.slotText = scheduleHint.slotText;
            return scheduleHint.text;
        }
        const snap = getCurrentSlot(nowMs);
        if (!snap.current)
            return '';
        const text = renderScheduleHint(snap, compact, tmr, stableSlot);
        // Keep the displayed clock accurate without hashing it into the slot identity.
        const slotText = stableSlot ? text : renderScheduleHint(snap, compact, tmr, true);
        scheduleHint = { minute, day: snap.day, tmr, compact, stableSlot, text, slotText };
        if (scheduleMeta)
            scheduleMeta.slotText = slotText;
        return text;
    }
    function renderScheduleHint(snap, compact, tmr, stableSlot) {
        const c = snap.current;
        const clock = stableSlot ? c.start + '-' + c.end : snap.timeStr;
        if (compact) {
            const outfitBit = c.outfit ? `（穿${c.outfit}）` : '';
            const sceneBit = c.scene ? `@${c.scene}` : '';
            return `【此刻生活】${stableSlot ? snap.date + ' ' : ''}${clock} ${c.activity}${sceneBit}${outfitBit}`;
        }
        const bits = [`${snap.date} ${snap.weekday} ${clock}（${snap.day?.dayTypeName || '日常'}）`];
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
    let schedulerGeneration = 0;
    let lastAutoAttemptKey = '';
    async function runTick(nowMs = Date.now()) {
        if (schedulerBusy)
            return;
        const cfg = readConfig();
        if (!cfg.enabled)
            return;
        schedulerBusy = true;
        const generation = schedulerGeneration;
        const cancelled = () => generation !== schedulerGeneration;
        try {
            const todayInfo = getBeijingParts(nowMs, 0);
            if (!getDay(todayInfo.dateStr)) {
                await generateDay({ dateStr: todayInfo.dateStr }, cancelled);
                if (cancelled())
                    return;
            }
            if (todayInfo.hour >= cfg.generateHour) {
                const tomorrowInfo = getBeijingParts(nowMs, 1);
                const attemptKey = `${tomorrowInfo.dateStr}:${cfg.generateHour}`;
                if (!getDay(tomorrowInfo.dateStr) && lastAutoAttemptKey !== attemptKey) {
                    await generateDay({ dateStr: tomorrowInfo.dateStr }, cancelled);
                    lastAutoAttemptKey = attemptKey;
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
        schedulerGeneration++;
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
