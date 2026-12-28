import { fallbackChannel } from '../runtime-error-telemetry.js';
import { recordOperationFailure } from '../runtime-error-telemetry.js';
import { extractSafeSentencePrefix } from '../v2-hybrid-speedup.js';
export function createLearnerPrompt({ learnerCollectors = new Map(), waitLearnerTurn = null, }) {
    async function runSingleLearnerPrompt(api, turnSessionId, promptText, timeoutMs, previewText = '', opts = {}) {
        if (!waitLearnerTurn)
            throw new Error('Missing turn handler');
        learnerCollectors.delete(turnSessionId);
        const onFirstBubble = typeof opts?.onFirstBubble === 'function' ? opts.onFirstBubble : null;
        let earlyResolved = false;
        let resolveEarly = null;
        const earlyPromise = onFirstBubble
            ? new Promise((resolve) => {
                resolveEarly = resolve;
            })
            : null;
        const waitOpts = onFirstBubble
            ? {
                onDelta: ({ fullText }) => {
                    if (earlyResolved || !fullText)
                        return;
                    const delimIdx = fullText.indexOf('||');
                    let rawPrefix = '';
                    let firstRaw = '';
                    if (delimIdx > 0) {
                        rawPrefix = fullText.slice(0, delimIdx);
                        firstRaw = rawPrefix.trim();
                    }
                    else if (opts?.allowSentenceSplit !== false) {
                        const trimmedLead = fullText.trimStart();
                        if (!trimmedLead || trimmedLead.startsWith('<') || /^\[silent\]/i.test(trimmedLead))
                            return;
                        const sentPrefix = extractSafeSentencePrefix(trimmedLead, {
                            minFirstChars: 8,
                            minTrailingChars: 6,
                        });
                        if (!sentPrefix || !trimmedLead.startsWith(sentPrefix))
                            return;
                        const leadWsLen = fullText.length - trimmedLead.length;
                        rawPrefix = fullText.slice(0, leadWsLen + sentPrefix.length);
                        firstRaw = sentPrefix;
                    }
                    if (!firstRaw)
                        return;
                    const acceptedBubble = onFirstBubble(firstRaw);
                    if (acceptedBubble) {
                        earlyResolved = true;
                        resolveEarly?.({ text: acceptedBubble, rawPrefix });
                    }
                },
            }
            : undefined;
        const waitP = waitOpts
            ? waitLearnerTurn(turnSessionId, timeoutMs, waitOpts)
            : waitLearnerTurn(turnSessionId, timeoutMs);
        let needStop = true;
        try {
            const accepted = await api.sessions.prompt({
                sessionId: turnSessionId,
                mode: 'queue',
                content: [{ type: 'text', text: promptText }],
                ...(previewText ? { promptPreview: previewText } : {}),
            });
            if (!accepted?.result?.ok) {
                waitP.cancel?.('whale webhook prompt rejected');
                waitP.catch((cause) => fallbackChannel.publish('v5.whale-learner:fallback:runSingleLearnerPrompt', cause));
                needStop = false;
                return { ok: false, error: accepted?.result?.error?.message || '推理请求被拒绝' };
            }
            if (earlyPromise) {
                const winner = await Promise.race([
                    waitP.then((raw) => ({ kind: 'full', raw })),
                    earlyPromise.then((first) => ({ kind: 'early', first })),
                ]);
                if (winner.kind === 'early') {
                    needStop = false;
                    const safeFullTurnPromise = waitP.then((r) => String(r || ''));
                    safeFullTurnPromise.catch((cause) => fallbackChannel.publish('v5.whale-learner:fallback:runSingleLearnerPrompt', cause));
                    return {
                        ok: true,
                        earlyFirstBubble: winner.first.text,
                        earlyRawPrefix: winner.first.rawPrefix,
                        fullTurnPromise: safeFullTurnPromise,
                    };
                }
                needStop = false;
                return { ok: true, rawReply: String(winner.raw || '') };
            }
            const rawReply = await waitP;
            needStop = false;
            return { ok: true, rawReply: String(rawReply || '') };
        }
        catch (caught) {
            const err = caught instanceof Error ? caught : new Error(String(caught));
            waitP.cancel?.('whale webhook turn failed');
            waitP.catch((cause) => fallbackChannel.publish('v5.whale-learner:fallback:runSingleLearnerPrompt', cause));
            if (needStop) {
                try {
                    await api.stopSessionWork?.(turnSessionId);
                }
                catch (error) {
                    recordOperationFailure('whale', 'stopLearner', error);
                }
            }
            throw err;
        }
    }
    return runSingleLearnerPrompt;
}
