import { SENSITIVE_RE } from '../sensitive.js';
import { isSuppressedSendToolArgs, isSuppressedSendToolResult } from './bootstrap-fs-and-lock.js';
import { recordGenerated, rememberGeneratedCallTask, takeGeneratedCallTask } from '../generated-preview.js';
import { observeFactCheckToolCall, observeFactCheckToolResult } from '../fact-check.js';
import { captureTask, errorMessage } from './v5-mux-contracts.js';
export function createRequestHandler(ports) {
    const { getApi, learnerSessions, log, reverse, isCurrentSession, cancelPendingEntry, shouldAuditKey, sendToQQ, registerPending } = ports;
    async function handleMuxControlRequestFrame(envelope, frame) {
        const api = getApi();
        if ((frame.type === 'question/requested' || frame.type === 'approval/requested') && learnerSessions.has(frame.sessionId)) {
            try {
                if (frame.type === 'question/requested') {
                    await api.respond({
                        clientId: frame.clientId,
                        eventId: frame.eventId,
                        outcome: {
                            kind: 'result',
                            value: { answers: frame.questions.map((q) => ({ id: q.id, selected: [], custom: '' })) },
                        },
                    });
                }
                else {
                    await api.respond({
                        clientId: frame.clientId,
                        eventId: frame.eventId,
                        outcome: { kind: 'result', value: 'rejected' },
                    });
                }
                log('黑话学习会话自动跳过提问/审批');
            }
            catch (error) {
                log('自动响应学习会话提问/审批失败:', errorMessage(error) ?? error);
            }
            return true;
        }
        if (frame.type === 'question/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key)
                return true;
            if (!isCurrentSession(key, frame.sessionId)) {
                await cancelPendingEntry({ ...frame, kind: 'question' });
                return true;
            }
            const lines = frame.questions.map((q, i) => {
                const qText = String(q.question ?? '');
                const sensitive = shouldAuditKey(key) && SENSITIVE_RE.test(qText);
                if (sensitive)
                    log(`⚠️ 提问文本含敏感信息，已隐藏 (${key})`);
                const safeQuestion = sensitive ? '（含敏感信息，已隐藏）' : qText;
                let s = `${i + 1}. ${safeQuestion}`;
                if (q.options?.length) {
                    const opts = q.options.map((o) => {
                        const label = String(o.label ?? '');
                        const optSensitive = shouldAuditKey(key) && SENSITIVE_RE.test(label);
                        if (optSensitive)
                            log(`⚠️ 提问选项含敏感信息，已隐藏 (${key})`);
                        return `「${optSensitive ? '（含敏感信息，已隐藏）' : label}」`;
                    });
                    s += '\n   ' + opts.join(' ');
                }
                return s;
            });
            await sendToQQ(key, '❓ agent 需要你回答：\n' + lines.join('\n') + '\n（直接回复选项文字或输入你的回答）');
            await registerPending(key, {
                kind: 'question',
                rpcId: envelope.rpcId,
                sessionId: frame.sessionId,
                clientId: frame.clientId,
                eventId: frame.eventId,
                questions: frame.questions,
            });
            return true;
        }
        if (frame.type === 'approval/requested') {
            const key = reverse.get(frame.sessionId);
            if (!key)
                return true;
            if (!isCurrentSession(key, frame.sessionId)) {
                await cancelPendingEntry({ ...frame, kind: 'approval' });
                return true;
            }
            const rawReason = frame.reason ?? '';
            const sensitiveReason = shouldAuditKey(key) && SENSITIVE_RE.test(rawReason);
            if (sensitiveReason)
                log(`⚠️ 审批理由含敏感信息，已隐藏 (${key})`);
            const safeReason = sensitiveReason ? '（含敏感信息，已隐藏）' : rawReason;
            const reason = safeReason ? `\n理由：${safeReason}` : '';
            const rawToolName = frame.toolName ?? '';
            const sensitiveTool = shouldAuditKey(key) && SENSITIVE_RE.test(rawToolName);
            if (sensitiveTool)
                log(`⚠️ 审批工具名含敏感信息，已隐藏 (${key})`);
            const safeToolName = sensitiveTool ? '（含敏感信息，已隐藏）' : rawToolName;
            await sendToQQ(key, `🔐 agent 请求审批：${safeToolName}${reason}\n回复「通过」或「拒绝」`);
            await registerPending(key, {
                kind: 'approval',
                rpcId: envelope.rpcId,
                sessionId: frame.sessionId,
                clientId: frame.clientId,
                eventId: frame.eventId,
                toolName: frame.toolName,
            });
            return true;
        }
        if (frame.type === 'stream/error') {
            log('事件流错误:', frame.error);
            return true;
        }
        return false;
    }
    return { handleMuxControlRequestFrame };
}
export function createToolHandler(ports) {
    const { getSocialV2State, activeTurnReadOnlyLeases, canonicalV2Key } = ports;
    function handleMuxToolEvent({ frame, key, ROOT, isSendToolName, sanitizeToolArgs, appendToolLog, nonSendToolCounts, pendingSendToolCalls, toolCallNames, sendToolSucceededSessions, wakeTimings, pendingFactCheckByKey, }) {
        if (frame.event.type === 'tool/call') {
            const toolName = String(frame.event.data?.name ?? '');
            const callId = frame.event.data?.callId;
            const rawArgs = frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data;
            const effectiveSendCall = isSendToolName(toolName) && !isSuppressedSendToolArgs(rawArgs);
            if (toolName && !effectiveSendCall)
                nonSendToolCounts.set(frame.sessionId, (nonSendToolCounts.get(frame.sessionId) || 0) + 1);
            if (key)
                observeFactCheckToolCall(pendingFactCheckByKey?.get(key), toolName, callId, rawArgs);
            const args = sanitizeToolArgs(rawArgs);
            appendToolLog({
                type: 'call',
                time: new Date().toISOString(),
                key,
                sessionId: frame.sessionId,
                tool: toolName,
                args,
            });
            if (callId != null) {
                if (effectiveSendCall) {
                    let pendingSet = pendingSendToolCalls.get(frame.sessionId);
                    if (!pendingSet)
                        pendingSendToolCalls.set(frame.sessionId, (pendingSet = new Set()));
                    pendingSet.add(callId);
                }
                let nameMap = toolCallNames.get(frame.sessionId);
                if (!nameMap)
                    toolCallNames.set(frame.sessionId, (nameMap = new Map()));
                nameMap.set(String(callId), toolName);
                if (key && toolName === 'generate_image') {
                    const tSnap = wakeTimings.get(frame.sessionId);
                    rememberGeneratedCallTask(`${frame.sessionId}:${callId}`, tSnap && 'imageTask' in tSnap
                        ? captureTask(tSnap.imageTask, tSnap.imageLease)
                        : captureTask(getSocialV2State?.(key)?._activeImageTask, activeTurnReadOnlyLeases?.get?.(canonicalV2Key(key) || key)));
                }
            }
            return true;
        }
        if (frame.event.type === 'tool/result') {
            const callId = frame.event.data?.message?.source?.callId;
            const names = toolCallNames.get(frame.sessionId);
            const toolName = callId != null ? (names?.get(String(callId)) ?? '') : '';
            const resultBlock = frame.event.data?.message?.content?.[0];
            const resultError = frame.event.data?.message?.isError === true || resultBlock?.isError === true;
            const errorText = resultError ? String(resultBlock?.text ?? resultBlock?.error ?? frame.event.data?.message?.error ?? '') : '';
            const genMeta = callId != null && toolName === 'generate_image' ? takeGeneratedCallTask(`${frame.sessionId}:${callId}`) : null;
            if (!resultError && key && toolName === 'generate_image') {
                const canonKey = canonicalV2Key(key) || key;
                recordGenerated(ROOT, canonKey, resultBlock?.text, Date.now(), genMeta || { strictBinding: true });
            }
            if (key)
                observeFactCheckToolResult(pendingFactCheckByKey?.get(key), toolName, callId, {
                    isError: resultError,
                    outputText: String(resultBlock?.text ?? ''),
                });
            appendToolLog({
                type: 'result',
                time: new Date().toISOString(),
                key,
                sessionId: frame.sessionId,
                tool: toolName,
                ok: !resultError,
                error: errorText ? sanitizeToolArgs(errorText) : null,
            });
            if (callId != null) {
                names?.delete(String(callId));
                const pendingSet = pendingSendToolCalls.get(frame.sessionId);
                if (pendingSet?.has(callId)) {
                    pendingSet.delete(callId);
                    if (pendingSet.size === 0)
                        pendingSendToolCalls.delete(frame.sessionId);
                    if (!resultError) {
                        if (!isSuppressedSendToolResult(resultBlock?.text, toolName)) {
                            sendToolSucceededSessions.add(frame.sessionId);
                        }
                    }
                    else {
                        const liveClock = wakeTimings.get(frame.sessionId)?.clock;
                        if (liveClock)
                            liveClock.sendFailed = true;
                    }
                }
            }
            return true;
        }
        return false;
    }
    return { handleMuxToolEvent };
}
