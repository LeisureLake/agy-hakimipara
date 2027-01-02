import { fallbackChannel } from '../runtime-error-telemetry.js';
import { spawn as nodeSpawn } from 'node:child_process';
import { AGY_ACCEPTED_EFFORT_OPTIONS, DEFAULT_AGY_MODEL, MODEL_HAS_EFFORT_SUFFIX_RE, resolveAgyBinary, validateSafeAgyBinaryPath, } from '../agy/prompt-budget-and-preview.js';
import { buildAgyCliEnv } from './agy-home-runtime.js';
function createPrintParser({ onTextDelta, onConversationId, turnState }) {
    const plainLines = [];
    const stepTextByIndex = new Map();
    let finalResult = null;
    let conversationId = '';
    let lastNotifiedConvId = '';
    const notifyConvId = (cid) => {
        const clean = String(cid || '').trim();
        if (!clean)
            return;
        conversationId = clean;
        if (clean !== lastNotifiedConvId) {
            lastNotifiedConvId = clean;
            if (typeof onConversationId === 'function') {
                try {
                    onConversationId(clean);
                }
                catch (cause) {
                    fallbackChannel.publish('agy.cli-turn-executor:fallback:notifyConvId.onConversationId', cause);
                }
            }
        }
    };
    const handleLine = (rawLine) => {
        const line = String(rawLine || '').trim();
        if (!line)
            return;
        let msg;
        try {
            msg = JSON.parse(line);
        }
        catch {
            plainLines.push(line);
            return;
        }
        if (!msg || typeof msg !== 'object')
            return;
        if (msg.conversation_id)
            notifyConvId(msg.conversation_id);
        if (msg.event === 'init' && msg.init?.conversation_id) {
            notifyConvId(msg.init.conversation_id);
        }
        else if (msg.event === 'step_update' && msg.step_update && typeof msg.step_update === 'object') {
            const su = msg.step_update;
            if (su.conversation_id)
                notifyConvId(su.conversation_id);
            const idx = Number.isFinite(Number(su.step_index)) ? Number(su.step_index) : 0;
            if (typeof su.text_delta === 'string' && su.text_delta) {
                const nextStep = (stepTextByIndex.get(idx) || '') + su.text_delta;
                stepTextByIndex.set(idx, nextStep);
                if (typeof onTextDelta === 'function' && !turnState?.aborted) {
                    const fullText = [...stepTextByIndex.entries()]
                        .sort((a, b) => a[0] - b[0])
                        .map((x) => x[1])
                        .join('');
                    try {
                        onTextDelta(su.text_delta, nextStep, fullText);
                    }
                    catch (cause) {
                        fallbackChannel.publish('agy.cli-turn-executor:fallback:handleLine.onTextDelta', cause);
                    }
                }
            }
        }
        else if (msg.event === 'result' && msg.result && typeof msg.result === 'object') {
            finalResult = msg.result;
            if (finalResult.conversation_id)
                notifyConvId(finalResult.conversation_id);
        }
        else if (typeof msg.response === 'string') {
            finalResult = { ...(finalResult || {}), response: msg.response, status: msg.status || 'SUCCESS' };
        }
    };
    return {
        handleLine,
        stepTextByIndex,
        plainLines,
        get conversationId() {
            return conversationId;
        },
        get finalResult() {
            return finalResult;
        },
    };
}
function resolvePrintBinary(binaryPath, dataDir) {
    const rawCandidate = resolveAgyBinary(binaryPath, { dataDir });
    const checkRes = validateSafeAgyBinaryPath(rawCandidate, { checkExists: false });
    const resolvedBin = checkRes.ok ? checkRes.value : '';
    if (!resolvedBin) {
        throw new Error(checkRes.error || '未找到可用的 agy CLI 可执行文件');
    }
    return resolvedBin;
} /**
 * 纯无桌面端 / agy-cli 模式下单轮执行 `agy --print`（供长期记忆画像整理、AI Sleep 与好感评估使用）。
 */
function printArgs(autoMode, turnModel, effort, reuseConvId, planOnly, secs, promptText) {
    const cliArgs = ['--output-format', 'stream-json', '--model', turnModel];
    if (!MODEL_HAS_EFFORT_SUFFIX_RE.test(turnModel) && effort && AGY_ACCEPTED_EFFORT_OPTIONS.includes(effort)) {
        cliArgs.push('--effort', effort);
    }
    if (reuseConvId) {
        cliArgs.push('--conversation', reuseConvId);
    }
    if (planOnly)
        cliArgs.push('--mode', 'plan');
    else if (autoMode)
        cliArgs.push('--mode', 'auto');
    else
        cliArgs.push('--dangerously-skip-permissions');
    cliArgs.push('--disable-slash-commands', '--print-timeout', `${secs}s`, `--print=${String(promptText || '')}`);
    return cliArgs;
}
export async function executeAgyCliPrintTurn({ autoMode = false, planOnly = false, binaryPath = '', dataDir = '', workspaceDir = '', botAgyHome = '', conversationId: existingConversationId = '', model = DEFAULT_AGY_MODEL, effort = 'low', promptText = '', timeoutMs = 45_000, turnState = null, onConversationId = null, onTextDelta = null, spawnImpl = nodeSpawn, } = {}) {
    const resolvedBin = resolvePrintBinary(binaryPath, dataDir);
    const startedAt = Date.now();
    const turnModel = String(model || DEFAULT_AGY_MODEL).trim() || DEFAULT_AGY_MODEL;
    const safeTimeout = Math.min(3_600_000, Math.max(10_000, Number(timeoutMs) || 45_000));
    const secs = Math.max(10, Math.ceil(safeTimeout / 1000));
    const reuseConvId = autoMode ? '' : String(existingConversationId || '').trim();
    const cliArgs = printArgs(autoMode, turnModel, effort, reuseConvId, planOnly, secs, promptText);
    if (turnState?.aborted) {
        return { response: '', conversationId: '', aborted: true, timings: { totalMs: 0, backend: 'agy-cli' } };
    }
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawnImpl(resolvedBin, cliArgs, {
                cwd: workspaceDir || process.cwd(),
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
                env: buildAgyCliEnv({ childCli: true, botAgyHome, dataDir, baseEnv: process.env }),
            });
        }
        catch (err) {
            reject(err);
            return;
        }
        let stdoutBuf = '';
        let stderrText = '';
        const parser = createPrintParser({ onTextDelta, onConversationId, turnState });
        const { handleLine, stepTextByIndex, plainLines } = parser;
        let settled = false;
        const killChild = () => {
            try {
                child.kill('SIGTERM');
            }
            catch (cause) {
                fallbackChannel.publish('agy.cli-turn-executor:cleanup:killChild.kill', cause);
            }
        };
        if (turnState && typeof turnState === 'object') {
            turnState.child = child;
            turnState.cancelClientLs = () => {
                turnState.aborted = true;
                killChild();
            };
            if (turnState.aborted) {
                killChild();
            }
        }
        const timer = setTimeout(() => {
            killChild();
            if (!settled) {
                settled = true;
                reject(Object.assign(new Error(`agy --print 单轮执行超时 (${secs}s)`), { timedOut: true }));
            }
        }, safeTimeout + 5000);
        timer.unref?.();
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk) => {
            stdoutBuf += chunk;
            let nl;
            while ((nl = stdoutBuf.indexOf('\n')) !== -1) {
                const line = stdoutBuf.slice(0, nl);
                stdoutBuf = stdoutBuf.slice(nl + 1);
                handleLine(line);
            }
        });
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            if (stderrText.length < 4096)
                stderrText += chunk;
        });
        child.on('error', (err) => {
            clearTimeout(timer);
            if (settled)
                return;
            settled = true;
            if (turnState?.aborted) {
                resolve({
                    response: '',
                    conversationId: parser.conversationId,
                    aborted: true,
                    timings: { totalMs: Date.now() - startedAt, backend: 'agy-cli' },
                });
                return;
            }
            reject(err);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (stdoutBuf.trim())
                handleLine(stdoutBuf);
            if (settled)
                return;
            settled = true;
            if (turnState?.aborted) {
                resolve({
                    response: '',
                    conversationId: parser.conversationId,
                    aborted: true,
                    timings: { totalMs: Date.now() - startedAt, backend: 'agy-cli' },
                });
                return;
            }
            const { finalResult } = parser;
            if (finalResult && String(finalResult.status || '').toUpperCase() === 'ERROR') {
                const errMsg = String(finalResult.error?.message || finalResult.error || stderrText || 'agy --print 执行错误').trim();
                reject(new Error(errMsg.slice(0, 200)));
                return;
            }
            const stepJoined = [...stepTextByIndex.entries()]
                .sort((a, b) => a[0] - b[0])
                .map((x) => x[1])
                .join('')
                .trim();
            const response = String(finalResult?.response || stepJoined || plainLines.join('\n') || '').trim();
            if (!response && code !== 0) {
                reject(new Error((stderrText || `agy CLI 退出码 ${code}`).trim().slice(0, 200)));
                return;
            }
            resolve({ response, conversationId: parser.conversationId, aborted: false, timings: { totalMs: Date.now() - startedAt, backend: 'agy-cli' } });
        });
    });
}
