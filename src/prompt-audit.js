/**
 * 单轮 Prompt 构成剖析模块 (src/prompt-audit.js)
 *
 * 按来源分块统计每次唤醒发送给模型的文本长度与估算 Token 占比，
 * 便于直观看清角色卡、记忆、黑话、消息快照与系统引导谁最耗上下文额度。
 */
import { DEFAULT_PRICE_TABLE, ratesAt } from './model-prices.js';
export const PROMPT_AUDIT_LABELS = Object.freeze({
    role: '角色卡',
    sqliteMemory: 'SQLite 长期记忆',
    sharedMemory: '跨端共享记忆',
    legacyMemory: '前情 / 轻记忆',
    stickers: '表情包策略',
    slang: '群黑话词表',
    snapshot: '未读消息快照',
    systemGuide: '系统引导与规则',
});
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;
/**
 * 估算文本占用的 Token 数（CJK ~1.3 字符/token，非 CJK ~3.8 字符/token）。
 * @param {string} text
 */
export function estimatePromptTokens(text) {
    const s = String(text ?? '');
    if (!s)
        return 0;
    const cjkMatches = s.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, s.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount / 1.3 + otherCount / 3.8));
}
function measureSection(val) {
    if (typeof val === 'number' && Number.isFinite(val)) {
        const chars = Math.max(0, Math.round(val));
        return { chars, tokens: Math.ceil(chars / 2.2) };
    }
    const str = String(val ?? '');
    return { chars: str.length, tokens: estimatePromptTokens(str) };
}
/**
 * 创建单轮 Prompt 构成剖析环形记录器。
 */
export function createPromptAuditStore({ maxEntries = 40 } = {}) {
    const cap = Math.max(1, Math.min(200, Math.round(Number(maxEntries) || 40)));
    const entries = [];
    function record({ key = '', reason = '', sections = {}, nowMs = Date.now() } = {}) {
        const rawMap = sections && typeof sections === 'object' ? sections : {};
        const breakdown = [];
        let totalChars = 0;
        let totalTokens = 0;
        for (const [id, label] of Object.entries(PROMPT_AUDIT_LABELS)) {
            const { chars, tokens } = measureSection(rawMap[id]);
            totalChars += chars;
            totalTokens += tokens;
            breakdown.push({ id, label, chars, tokens, pct: 0 });
        }
        let topSection = null;
        for (const item of breakdown) {
            item.pct = totalTokens > 0 ? Math.round((item.tokens / totalTokens) * 1000) / 10 : 0;
            if (!topSection || item.tokens > topSection.tokens) {
                topSection = item;
            }
        }
        breakdown.sort((a, b) => b.tokens - a.tokens);
        const entry = {
            time: Number(nowMs) || Date.now(),
            key: String(key || ''),
            reason: String(reason || ''),
            totalChars,
            totalTokens,
            topSection: topSection && topSection.tokens > 0
                ? { id: topSection.id, label: topSection.label, pct: topSection.pct, tokens: topSection.tokens }
                : null,
            breakdown,
        };
        entries.push(entry);
        if (entries.length > cap) {
            entries.splice(0, entries.length - cap);
        }
        return entry;
    }
    function getReport({ key = '', limit = 20 } = {}) {
        const filterKey = String(key || '').trim();
        const list = filterKey ? entries.filter((e) => e.key === filterKey) : entries;
        const count = list.length;
        const maxRet = Math.max(1, Math.min(cap, Math.round(Number(limit) || 20)));
        const recent = list.slice(-maxRet).reverse();
        const latest = recent[0] || null;
        const sumMap = new Map();
        for (const [id, label] of Object.entries(PROMPT_AUDIT_LABELS)) {
            sumMap.set(id, { id, label, chars: 0, tokens: 0 });
        }
        let grandTokens = 0;
        for (const e of list) {
            grandTokens += e.totalTokens;
            for (const b of e.breakdown) {
                const acc = sumMap.get(b.id);
                if (acc) {
                    acc.chars += b.chars;
                    acc.tokens += b.tokens;
                }
            }
        }
        const averageBreakdown = count > 0
            ? [...sumMap.values()]
                .map((acc) => ({
                id: acc.id,
                label: acc.label,
                avgChars: Math.round(acc.chars / count),
                avgTokens: Math.round(acc.tokens / count),
                avgPct: grandTokens > 0 ? Math.round((acc.tokens / grandTokens) * 1000) / 10 : 0,
            }))
                .sort((a, b) => b.avgTokens - a.avgTokens)
            : [];
        return {
            count,
            latest,
            averageBreakdown,
            recent,
        };
    }
    function clear() {
        entries.length = 0;
    }
    return {
        record,
        getReport,
        clear,
    };
}
function estimateSkipRatio(stats) {
    const sEvaluated = Number(stats?.totalEvaluated) || 0;
    const sWould = (Number(stats?.wouldSkip) || 0) + (Number(stats?.actuallyBlocked) || 0);
    return sEvaluated >= 10 ? Math.min(0.45, Math.max(0.05, sWould / sEvaluated)) : 0.18;
}
function prepareSavingsEstimate({ cfg = {}, auditReport = null, runtimeMetrics = null, silenceStats = null, priceTable = null, modelId = '', overrides = {}, } = {}) {
    const safeCfg = cfg && typeof cfg === 'object' ? cfg : {};
    const ov = overrides && typeof overrides === 'object' ? overrides : {};
    const table = priceTable && typeof priceTable === 'object' && priceTable.models && typeof priceTable.models === 'object'
        ? priceTable
        : DEFAULT_PRICE_TABLE;
    const rates = ratesAt(String(modelId || table.fallbackModel || ''), Date.now(), table);
    const blendedPerMillion = (Number(rates.cacheHit) || 0) * 0.65 +
        (Number(rates.cacheMiss) || 0) * 0.25 +
        (Number(rates.output) || 0) * 0.1;
    const unit = Math.max(1, Number(rates.unit) || 1e6);
    const toCost = (tokens) => Math.round((Math.max(0, Number(tokens) || 0) / unit) * blendedPerMillion * 10000) / 10000;
    let dailyTurnsBasis = Number(ov.dailyTurns);
    if (!Number.isFinite(dailyTurnsBasis) || dailyTurnsBasis <= 0) {
        const snapWakes = Number(runtimeMetrics?.counters?.wakeCount || 0);
        dailyTurnsBasis = snapWakes >= 10 ? Math.min(300, Math.max(30, snapWakes)) : 60;
    }
    else {
        dailyTurnsBasis = Math.min(1000, Math.max(5, Math.round(dailyTurnsBasis)));
    }
    const avgList = Array.isArray(auditReport?.averageBreakdown) ? auditReport.averageBreakdown : [];
    const sumAvgTokens = avgList.reduce((acc, row) => acc + (Number(row?.avgTokens) || 0), 0);
    const roleRow = avgList.find((row) => row?.id === 'role');
    const avgTurnTokens = sumAvgTokens > 0
        ? Math.max(1500, Math.round(sumAvgTokens))
        : Math.max(1500, Number(auditReport?.latest?.totalTokens) || 12000);
    const avgRoleTokens = roleRow && Number(roleRow.avgTokens) > 0 ? Math.max(300, Math.round(roleRow.avgTokens)) : 1800;
    const silenceMode = ['off', 'shadow', 'active'].includes(ov.silenceMode ?? '')
        ? ov.silenceMode
        : safeCfg.socialV2?.silenceJudge?.mode || 'shadow';
    const silenceSkipRatio = estimateSkipRatio(silenceStats);
    const overrideTokens = Number(ov.maxContextTokens);
    const overrideInterval = Number(ov.injectEveryNWakes);
    const cgCfg = safeCfg.agy?.contextGuard || {};
    const cgEnabled = ov.contextGuardEnabled !== undefined ? Boolean(ov.contextGuardEnabled) : cgCfg.enabled !== false;
    const cgMaxTokens = Number.isFinite(overrideTokens) && overrideTokens > 0
        ? overrideTokens
        : Number(cgCfg.maxContextTokens) || 80000;
    const cgTargetMaxTokens = 65000;
    const cgMaxRatio = 0.38;
    const cgCurrentRatio = !cgEnabled ? 0 : cgMaxTokens <= 65000 ? 0.38 : cgMaxTokens <= 80000 ? 0.28 : 0.18;
    const preSleepWaitEnabled = ov.preSleepWaitEnabled !== undefined
        ? Boolean(ov.preSleepWaitEnabled)
        : safeCfg.socialV2?.wake?.preSleepWaitEnabled === true;
    const slangAutoExtract = ov.slangAutoExtract !== undefined ? Boolean(ov.slangAutoExtract) : safeCfg.slang?.autoExtract === true;
    const injectEveryNWakes = Number.isFinite(overrideInterval) && overrideInterval >= 1
        ? Math.round(overrideInterval)
        : Math.max(1, Number(safeCfg.role?.injectEveryNWakes) || 12);
    const repeatChainEnabled = ov.repeatChainEnabled !== undefined
        ? Boolean(ov.repeatChainEnabled)
        : safeCfg.socialV2?.repeatChain?.enabled !== false;
    return {
        silenceMode,
        avgTurnTokens,
        get dailyTurnsBasis() {
            return dailyTurnsBasis;
        },
        set dailyTurnsBasis(value) {
            dailyTurnsBasis = value;
        },
        silenceSkipRatio,
        cgMaxRatio,
        cgCurrentRatio,
        cgEnabled,
        cgMaxTokens,
        cgTargetMaxTokens,
        preSleepWaitEnabled,
        slangAutoExtract,
        avgRoleTokens,
        injectEveryNWakes,
        repeatChainEnabled,
        toCost,
        rates,
        priceTable,
    };
}
function buildSavingsItems(store) {
    const { silenceMode, avgTurnTokens, silenceSkipRatio, cgMaxRatio, cgCurrentRatio, cgEnabled, cgMaxTokens, cgTargetMaxTokens, preSleepWaitEnabled, slangAutoExtract, avgRoleTokens, injectEveryNWakes, repeatChainEnabled, } = store;
    const rawItems = [
        {
            id: 'silenceJudgeActive',
            label: '沉默判官拦截（active 模式）',
            enabled: silenceMode === 'active',
            currentState: silenceMode === 'active'
                ? '已开启 (active)'
                : silenceMode === 'shadow'
                    ? '影子观察 (shadow)'
                    : '已关闭 (off)',
            perTriggerTokens: avgTurnTokens,
            savedDailyTokens: silenceMode === 'active' ? Math.round(store.dailyTurnsBasis * silenceSkipRatio * avgTurnTokens) : 0,
            potentialDailyTokens: silenceMode === 'active' ? 0 : Math.round(store.dailyTurnsBasis * silenceSkipRatio * avgTurnTokens),
            recommendation: silenceMode === 'active'
                ? '已生效，正在拦截纯水群消息'
                : '切换为 active 可在网关 0-Token 拦截无营养短句',
        },
        (() => {
            const targetTokens = Math.round(store.dailyTurnsBasis * avgTurnTokens * cgMaxRatio);
            const savedTokens = Math.round(store.dailyTurnsBasis * avgTurnTokens * cgCurrentRatio);
            const potentialTokens = Math.max(0, targetTokens - savedTokens);
            return {
                id: 'contextGuardTight',
                label: '上下文定量换新护栏',
                enabled: cgEnabled && cgMaxTokens <= cgTargetMaxTokens,
                currentState: !cgEnabled
                    ? '已关闭'
                    : cgMaxTokens <= 65000
                        ? `紧档 (${Math.round(cgMaxTokens / 1000)}k)`
                        : `标准 (${Math.round(cgMaxTokens / 1000)}k)`,
                perTriggerTokens: Math.round(avgTurnTokens * 1.4),
                savedDailyTokens: savedTokens,
                potentialDailyTokens: potentialTokens,
                recommendation: !cgEnabled
                    ? '开启定量换新并设为 65k 可大幅砍掉长对话尾气'
                    : cgMaxTokens > 65000
                        ? '上限收紧至 65k 可进一步降低长程缓存重算'
                        : '已在推荐省流紧档',
            };
        })(),
        {
            id: 'preSleepWaitOff',
            label: '关闭 5 分钟沉睡前蹲守',
            enabled: !preSleepWaitEnabled,
            currentState: preSleepWaitEnabled ? '已开启（每轮强制蹲守）' : '已关闭（省流默认）',
            perTriggerTokens: Math.round(avgTurnTokens * 0.85),
            savedDailyTokens: !preSleepWaitEnabled ? Math.round(store.dailyTurnsBasis * 0.22 * avgTurnTokens) : 0,
            potentialDailyTokens: !preSleepWaitEnabled
                ? 0
                : Math.round(store.dailyTurnsBasis * 0.22 * avgTurnTokens),
            recommendation: !preSleepWaitEnabled
                ? '已关闭，群聊可直接收尾'
                : '建议关闭，避免空闲群每次收尾多等 5 分钟续杯',
        },
        (() => {
            const bgRuns = Math.max(4, Math.round(store.dailyTurnsBasis * 0.12));
            const fullBgTokens = bgRuns * 8500;
            return {
                id: 'slangLearnerThrottle',
                label: '后台黑话自动抽取节流',
                enabled: !slangAutoExtract,
                currentState: slangAutoExtract ? '后台自动抽取中' : '已设为手动 / 静默',
                perTriggerTokens: 8500,
                savedDailyTokens: !slangAutoExtract ? fullBgTokens : 0,
                potentialDailyTokens: !slangAutoExtract ? 0 : fullBgTokens,
                recommendation: !slangAutoExtract ? '已避免后台无人值守抽词消耗与弹窗' : '建议改为按需手动抽取',
            };
        })(),
        (() => {
            const targetSaved = Math.round(store.dailyTurnsBasis * avgRoleTokens * (1 - 1 / 12));
            const curRatio = injectEveryNWakes > 1 ? 1 - 1 / injectEveryNWakes : 0;
            const savedTokens = Math.round(store.dailyTurnsBasis * avgRoleTokens * curRatio);
            const potentialTokens = Math.max(0, targetSaved - savedTokens);
            return {
                id: 'roleInjectInterval',
                label: '角色卡稀疏全量注入',
                enabled: injectEveryNWakes >= 12,
                currentState: injectEveryNWakes <= 1 ? '每轮全量注入' : `每 ${injectEveryNWakes} 轮全量一次`,
                perTriggerTokens: Math.round(avgRoleTokens * 0.85),
                savedDailyTokens: savedTokens,
                potentialDailyTokens: potentialTokens,
                recommendation: injectEveryNWakes >= 12 ? '已大幅减少重复角色卡文本输入' : '建议设 injectEveryNWakes ≥ 12',
            };
        })(),
        (() => {
            const chainDailyTokens = Math.max(1, Math.round(store.dailyTurnsBasis * 0.06)) * avgTurnTokens;
            return {
                id: 'repeatChainZeroToken',
                label: '0-Token 跟风复读拦截',
                enabled: repeatChainEnabled,
                currentState: repeatChainEnabled ? '已开启' : '已关闭',
                perTriggerTokens: avgTurnTokens,
                savedDailyTokens: repeatChainEnabled ? chainDailyTokens : 0,
                potentialDailyTokens: repeatChainEnabled ? 0 : chainDailyTokens,
                recommendation: repeatChainEnabled
                    ? '已开启，三人刷屏同句由网关 0-Token 代发'
                    : '开启后无需唤醒大模型即可自动跟风接龙',
            };
        })(),
    ];
    return { rawItems };
}
/**
 * 事前省流预估（开关前算账）：
 * 根据真实 Prompt 构成均值、运行态统计与当前价格表，计算各省流开关当前已省流量及开启/收紧后的日均潜在节省额度。
 */
export function estimatePreToggleSavings(options = {}) {
    const store = prepareSavingsEstimate(options);
    const savingsItems = buildSavingsItems(store);
    const { toCost, avgTurnTokens, avgRoleTokens, rates, priceTable } = store;
    const { rawItems } = savingsItems;
    let totalPotentialDailyTokens = 0;
    let alreadySavedDailyTokens = 0;
    const items = rawItems.map((it) => {
        totalPotentialDailyTokens += it.potentialDailyTokens;
        alreadySavedDailyTokens += it.savedDailyTokens;
        return {
            ...it,
            potentialDailyCost: toCost(it.potentialDailyTokens),
            savedDailyCost: toCost(it.savedDailyTokens),
        };
    });
    return {
        dailyTurnsBasis: store.dailyTurnsBasis,
        avgTurnTokens,
        avgRoleTokens,
        model: rates.model,
        currency: rates.currency,
        currencySymbol: priceTable?.symbol || rates.symbol || '¥',
        totalPotentialDailyTokens,
        totalPotentialDailyCost: toCost(totalPotentialDailyTokens),
        alreadySavedDailyTokens,
        alreadySavedDailyCost: toCost(alreadySavedDailyTokens),
        items,
    };
}
