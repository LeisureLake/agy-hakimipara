// @ts-check
/**
 * 模型慢响应与超时自动降级熔断守卫 (src/model-fallback-guard.js)
 *
 * 当主模型连续出现超时或慢响应达到阈值时，在冷却窗口内自动将请求切换至备用模型；
 * 冷却期满后进入半开探测状态，一旦正常快速响应立即恢复主模型。
 */
export function createModelFallbackGuard({ timeoutMs = 15_000, slowThresholdMs = 8_000, strikeLimit = 2, cooldownMs = 120_000, } = {}) {
    const safeTimeoutMs = Math.max(500, Math.round(Number(timeoutMs) || 15_000));
    const safeSlowMs = Math.max(200, Math.round(Number(slowThresholdMs) || 8_000));
    const safeStrikeLimit = Math.max(1, Math.round(Number(strikeLimit) || 2));
    const safeCooldownMs = Math.max(1000, Math.round(Number(cooldownMs) || 120_000));
    /** @type {Map<string, { consecutiveSlow: number, cooldownUntil: number, totalCalls: number, totalFailures: number, totalTimeouts: number, lastElapsedMs: number, lastState: string }>} */
    const states = new Map();
    let switchCount = 0;
    function ensureState(modelId) {
        let st = states.get(modelId);
        if (!st) {
            st = {
                consecutiveSlow: 0,
                cooldownUntil: 0,
                totalCalls: 0,
                totalFailures: 0,
                totalTimeouts: 0,
                lastElapsedMs: 0,
                lastState: 'closed',
            };
            states.set(modelId, st);
        }
        return st;
    }
    /**
     * 记录一次模型调用结果。
     * @param {string} modelId
     * @param {{ elapsedMs?: number, timedOut?: boolean, failed?: boolean, now?: number }} [outcome]
     */
    function recordResult(modelId, { elapsedMs = 0, timedOut = false, failed = false, now = Date.now() } = {}) {
        const cleanId = String(modelId || '').trim();
        if (!cleanId)
            return null;
        const st = ensureState(cleanId);
        const ms = Number.isFinite(Number(elapsedMs)) && Number(elapsedMs) >= 0 ? Number(elapsedMs) : 0;
        st.totalCalls += 1;
        st.lastElapsedMs = Math.round(ms * 100) / 100;
        const isSlow = timedOut === true || failed === true || ms >= safeSlowMs || ms >= safeTimeoutMs;
        if (timedOut)
            st.totalTimeouts += 1;
        if (failed)
            st.totalFailures += 1;
        if (isSlow) {
            st.consecutiveSlow += 1;
            if (st.consecutiveSlow >= safeStrikeLimit) {
                st.cooldownUntil = now + safeCooldownMs;
                st.lastState = 'open';
            }
            else {
                st.lastState = 'degraded';
            }
        }
        else {
            st.consecutiveSlow = 0;
            st.cooldownUntil = 0;
            st.lastState = 'closed';
        }
        return { modelId: cleanId, ...st };
    }
    /**
     * 在主模型与备用模型候选列表中挑选当前应使用的模型。
     * @param {string} primaryModel
     * @param {string[]} [fallbackModels]
     * @param {number} [now]
     * @returns {{ model: string, switched: boolean, reason: string }}
     */
    function pickModel(primaryModel, fallbackModels = [], now = Date.now()) {
        const primary = String(primaryModel || '').trim();
        const fallbacks = Array.isArray(fallbackModels)
            ? fallbackModels.map((m) => String(m || '').trim()).filter((m) => m && m !== primary)
            : [];
        if (!primary) {
            return {
                model: fallbacks[0] || '',
                switched: false,
                reason: fallbacks[0] ? 'fallback_only' : 'empty',
            };
        }
        const primaryState = states.get(primary);
        if (!primaryState || primaryState.cooldownUntil <= now) {
            if (primaryState && primaryState.cooldownUntil > 0 && primaryState.cooldownUntil <= now) {
                primaryState.lastState = 'half_open';
                return { model: primary, switched: false, reason: 'half_open_probe' };
            }
            return { model: primary, switched: false, reason: 'primary_healthy' };
        }
        for (const candidate of fallbacks) {
            const cState = states.get(candidate);
            if (!cState || cState.cooldownUntil <= now) {
                switchCount += 1;
                return { model: candidate, switched: true, reason: 'primary_cooldown' };
            }
        }
        // 所有备用均在冷却中时回退主模型，避免请求完全饿死。
        return { model: primary, switched: false, reason: 'all_cooldown_fallback_primary' };
    }
    function getSnapshot(now = Date.now()) {
        const models = {};
        for (const [id, st] of states) {
            const cooling = st.cooldownUntil > now;
            models[id] = {
                ...st,
                cooling,
                remainingCooldownMs: cooling ? st.cooldownUntil - now : 0,
            };
        }
        return {
            timeoutMs: safeTimeoutMs,
            slowThresholdMs: safeSlowMs,
            strikeLimit: safeStrikeLimit,
            cooldownMs: safeCooldownMs,
            switchCount,
            models,
        };
    }
    function reset(modelId = '') {
        const cleanId = String(modelId || '').trim();
        if (cleanId)
            states.delete(cleanId);
        else {
            states.clear();
            switchCount = 0;
        }
    }
    return {
        recordResult,
        pickModel,
        getSnapshot,
        reset,
    };
}
