// @ts-check
/**
 * 私聊原生原地压缩 (agy compact) 与三次压缩后大交接引擎 (src/agy/private-compact.js)
 *
 * - 06 私聊原生压缩：保留原 conversationId，先安全关闭 warm 进程再以参数数组调用
 *   `agy compact --output-format stream-json --model <model> --conversation <id> --print-timeout <sec>s`，
 *   仅在退出码 0 且检测到 checkpoint/DONE 或 result.status=SUCCESS 时计成功并将 lastPromptTokens 归零。
 * - 07 三次压缩后换新与大交接：前 maxCompactsBeforeRotate 次（默认 3）原地压缩，
 *   之后再次达阈值时生成高密度交接摘要（450-1200 字）与最近完整对话样本，确保长私聊无缝衔接。
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { spawn as nodeSpawn } from 'node:child_process';
import { buildAgyCliEnv } from '../v5/agy-home-runtime.js';
import { normalizeEffortValue, MODEL_HAS_EFFORT_SUFFIX_RE, resolveAgyBinary, } from './prompt-budget-and-preview.js';
import { truncateText } from '../md-to-plain.js';
export const DEFAULT_PRIVATE_COMPACT_CONFIG = Object.freeze({
    enabled: false,
    tokenThreshold: 200_000,
    maxCompactsBeforeRotate: 3,
    idleDelayMs: 3000,
    compactTimeoutSec: 120,
    failureCooldownMs: 600_000,
    extendedHandover: true,
    privateCliPromptChars: 36_000,
    summaryTimeoutMs: 15_000,
    carryoverMaxMessages: 32,
    carryoverPerMsgChars: 350,
    carryoverTotalChars: 6500,
    carryoverSummaryMaxChars: 1200,
    carryoverSelfSamples: 10,
    carryoverSelfSampleChars: 160,
});
function clampInt(val, def, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n))
        return def;
    return Math.max(min, Math.min(max, Math.round(n)));
}
export function normalizePrivateCompactConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        enabled: src.enabled === true,
        tokenThreshold: clampInt(src.tokenThreshold, DEFAULT_PRIVATE_COMPACT_CONFIG.tokenThreshold, 20_000, 2_000_000),
        maxCompactsBeforeRotate: clampInt(src.maxCompactsBeforeRotate, DEFAULT_PRIVATE_COMPACT_CONFIG.maxCompactsBeforeRotate, 1, 20),
        idleDelayMs: clampInt(src.idleDelayMs, DEFAULT_PRIVATE_COMPACT_CONFIG.idleDelayMs, 500, 60_000),
        compactTimeoutSec: clampInt(src.compactTimeoutSec, DEFAULT_PRIVATE_COMPACT_CONFIG.compactTimeoutSec, 1, 600),
        failureCooldownMs: clampInt(src.failureCooldownMs, DEFAULT_PRIVATE_COMPACT_CONFIG.failureCooldownMs, 10_000, 3_600_000),
        extendedHandover: src.extendedHandover !== false,
        privateCliPromptChars: clampInt(src.privateCliPromptChars, DEFAULT_PRIVATE_COMPACT_CONFIG.privateCliPromptChars, 12_000, 64_000),
        summaryTimeoutMs: clampInt(src.summaryTimeoutMs, DEFAULT_PRIVATE_COMPACT_CONFIG.summaryTimeoutMs, 2000, 60_000),
        carryoverMaxMessages: clampInt(src.carryoverMaxMessages, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverMaxMessages, 0, 100),
        carryoverPerMsgChars: clampInt(src.carryoverPerMsgChars, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverPerMsgChars, 60, 1000),
        carryoverTotalChars: clampInt(src.carryoverTotalChars, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverTotalChars, 500, 16_000),
        carryoverSummaryMaxChars: clampInt(src.carryoverSummaryMaxChars, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverSummaryMaxChars, 200, 4000),
        carryoverSelfSamples: clampInt(src.carryoverSelfSamples, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverSelfSamples, 0, 30),
        carryoverSelfSampleChars: clampInt(src.carryoverSelfSampleChars, DEFAULT_PRIVATE_COMPACT_CONFIG.carryoverSelfSampleChars, 40, 500),
    };
}
/**
 * 判定私聊会话当前应执行原地压缩、触发大交接换新，还是无需维护。
 * @returns {{ action: 'none' | 'compact' | 'rotate_with_handover', reason: string }}
 */
export function evaluatePrivateCompactDecision({ session = null, config = {}, isPrivate = false, backend = 'agy-cli', nowMs = Date.now(), } = {}) {
    const cfg = normalizePrivateCompactConfig(config);
    if (!cfg.enabled)
        return { action: 'none', reason: 'disabled' };
    if (!isPrivate)
        return { action: 'none', reason: 'not_private' };
    if (backend !== 'agy-cli')
        return { action: 'none', reason: 'unsupported_backend' };
    if (!session || !session.conversationId)
        return { action: 'none', reason: 'no_conversation' };
    const lastTokens = Math.max(0, Number(session.lastPromptTokens) || 0);
    if (lastTokens < cfg.tokenThreshold) {
        return { action: 'none', reason: 'below_threshold' };
    }
    const count = Math.max(0, Number(session.privateCompactCount) || 0);
    if (count >= cfg.maxCompactsBeforeRotate) {
        return { action: 'rotate_with_handover', reason: `compact_limit_reached:${count}` };
    }
    const failedAt = Number(session.privateCompactFailedAt) || 0;
    if (failedAt > 0 && nowMs - failedAt < cfg.failureCooldownMs) {
        return { action: 'none', reason: 'failure_cooldown' };
    }
    return { action: 'compact', reason: `tokens:${lastTokens}>=${cfg.tokenThreshold}` };
}
/**
 * 以参数数组安全调用 `agy compact` 原地压缩指定会话。
 */
export async function executeAgyCliCompact({ binaryPath = '', dataDir = '', workspaceDir = '', botAgyHome = '', model = '', effort = '', conversationId = '', timeoutSec = 120, spawnImpl = nodeSpawn, } = {}) {
    const convId = String(conversationId || '').trim();
    if (!convId)
        return { ok: false, error: 'missing_conversation_id' };
    const bin = String(binaryPath || '').trim() || resolveAgyBinary('', { dataDir });
    if (!bin)
        return { ok: false, error: 'agy_binary_not_found' };
    const sec = clampInt(timeoutSec, 120, 1, 600);
    const args = [
        'compact',
        '--output-format',
        'stream-json',
        '--conversation',
        convId,
        '--print-timeout',
        `${sec}s`,
    ];
    const cleanModel = String(model || '').trim();
    if (cleanModel) {
        args.push('--model', cleanModel);
    }
    const cleanEffort = normalizeEffortValue(effort, '');
    if (cleanEffort && (!cleanModel || !MODEL_HAS_EFFORT_SUFFIX_RE.test(cleanModel))) {
        args.push('--effort', cleanEffort);
    }
    const env = buildAgyCliEnv({ botAgyHome, dataDir });
    return new Promise((resolve) => {
        let settled = false;
        let sawSuccessSignal = false;
        let stdoutBuf = '';
        let stderrTail = '';
        const child = spawnImpl(bin, args, {
            cwd: workspaceDir || process.cwd(),
            env,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(hardTimer);
            resolve(result);
        };
        let killTimer;
        const hardTimer = setTimeout(() => {
            try {
                child.kill('SIGTERM');
            }
            catch (cause) {
                fallbackChannel.publish('agy.private-compact:cleanup:executeAgyCliCompact.kill', cause);
            }
            killTimer = setTimeout(() => {
                try {
                    child.kill('SIGKILL');
                }
                catch (cause) {
                    fallbackChannel.publish('agy.private-compact:cleanup:executeAgyCliCompact.kill', cause);
                }
            }, 3000);
            finish({ ok: false, error: `compact_timeout:${sec}s` });
        }, (sec + 5) * 1000);
        const inspectLine = (line) => {
            const trimmed = String(line || '').trim();
            if (!trimmed)
                return;
            try {
                const obj = JSON.parse(trimmed);
                const t = String(obj?.type || '').toLowerCase();
                const st = String(obj?.status || obj?.result?.status || '').toUpperCase();
                if ((t === 'checkpoint' && (st === 'DONE' || st === 'SUCCESS')) ||
                    (t === 'result' && (st === 'SUCCESS' || obj?.ok === true)) ||
                    st === 'DONE') {
                    sawSuccessSignal = true;
                }
            }
            catch {
                if (/checkpoint.*DONE|result\.status=SUCCESS/i.test(trimmed)) {
                    sawSuccessSignal = true;
                }
            }
        };
        child.stdout?.setEncoding?.('utf8');
        child.stdout?.on('data', (chunk) => {
            stdoutBuf += String(chunk || '');
            let idx;
            while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
                const line = stdoutBuf.slice(0, idx);
                stdoutBuf = stdoutBuf.slice(idx + 1);
                inspectLine(line);
            }
        });
        child.stderr?.setEncoding?.('utf8');
        child.stderr?.on('data', (chunk) => {
            stderrTail = (stderrTail + String(chunk || '')).slice(-600);
        });
        child.on('error', (err) => {
            finish({ ok: false, error: err?.message || String(err) });
        });
        child.on('close', (code) => {
            clearTimeout(killTimer);
            if (stdoutBuf.trim())
                inspectLine(stdoutBuf);
            if (code === 0 && sawSuccessSignal) {
                finish({ ok: true, code: 0 });
            }
            else {
                finish({ ok: false, code, error: stderrTail.trim() || `compact_exit_${code}_no_done_signal` });
            }
        });
    });
}
/**
 * 构建三次压缩后换新的高保真大交接块 (P1-07)。
 */
export function buildExtendedPrivateHandover({ recentMessages = [], unreadSeqs = new Set(), summaryText = '', config = {}, isRefusalFn = () => false, } = {}) {
    const cfg = normalizePrivateCompactConfig(config);
    const unreadSet = unreadSeqs instanceof Set ? unreadSeqs : new Set(Array.isArray(unreadSeqs) ? unreadSeqs : []);
    const cleanSummary = truncateText(String(summaryText || '').trim(), cfg.carryoverSummaryMaxChars);
    const readHistory = [];
    const seenKeys = new Set();
    for (const m of Array.isArray(recentMessages) ? recentMessages : []) {
        if (!m || typeof m !== 'object')
            continue;
        if (Number.isSafeInteger(m.seq) && unreadSet.has(m.seq))
            continue;
        const body = String(m.plain ?? m.text ?? '').trim();
        if (!body)
            continue;
        if (m.isSelf && isRefusalFn(body))
            continue;
        const dedupeKey = `${m.seq ?? ''}|${m.messageId ?? ''}|${m.sender ?? ''}|${body.slice(0, 80)}`;
        if (seenKeys.has(dedupeKey))
            continue;
        seenKeys.add(dedupeKey);
        readHistory.push(m);
    }
    const parts = [];
    let usedChars = 0;
    if (cleanSummary) {
        const sumBlock = `【前序长对话交接摘要】\n${cleanSummary}`;
        parts.push(sumBlock);
        usedChars += sumBlock.length;
    }
    const selfSamples = readHistory
        .filter((m) => m.isSelf)
        .slice(cfg.carryoverSelfSamples ? -cfg.carryoverSelfSamples : readHistory.length)
        .map((m) => `- ${truncateText(String(m.plain ?? m.text ?? '').trim(), cfg.carryoverSelfSampleChars)}`)
        .filter(Boolean);
    if (selfSamples.length > 0 && usedChars < cfg.carryoverTotalChars) {
        const sampleBlock = `【近期自述口吻样本】\n${selfSamples.join('\n')}`;
        if (usedChars + sampleBlock.length <= cfg.carryoverTotalChars) {
            parts.push(sampleBlock);
            usedChars += sampleBlock.length;
        }
    }
    const tailMsgs = cfg.carryoverMaxMessages ? readHistory.slice(-cfg.carryoverMaxMessages) : [];
    const keptLines = [];
    for (let i = tailMsgs.length - 1; i >= 0; i -= 1) {
        const m = tailMsgs[i];
        const who = m.isSelf ? '我' : String(m.sender || '对方').trim() || '对方';
        const line = `${who}：${truncateText(String(m.plain ?? m.text ?? '').trim(), cfg.carryoverPerMsgChars)}`;
        if (usedChars + line.length + 2 > cfg.carryoverTotalChars)
            break;
        keptLines.push(line);
        usedChars += line.length + 2;
    }
    if (keptLines.length > 0) {
        keptLines.reverse();
        parts.push(`【换新前近期完整对话摘录】\n${keptLines.join('\n')}`);
    }
    return parts.join('\n\n').trim();
}
