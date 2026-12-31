import { buildIdiomLlmDirective, formatIdiomHelpText, formatIdiomNotFoundReply, formatLocalIdiomReply, lookupIdiomLocal, resolveIdiomEntry, } from '../idiom-analyzer.js';
function responseText(value) {
    return typeof value === 'string' && value.trim() && value.length <= 6000 ? value : null;
}
function legacyText(word, entry, config) {
    return entry
        ? formatLocalIdiomReply(entry, { showDerivation: config.showDerivation, prefix: config.replyPrefix })
        : formatIdiomNotFoundReply(word, { prefix: config.replyPrefix });
}
async function renderLocal(policy, word, entry, config) {
    const selected = entry ? { word, pinyin: entry.pinyin, explanation: entry.explanation, derivation: entry.derivation, example: entry.example } : null;
    const result = await policy.call('format', { word, entry: selected, showDerivation: config.showDerivation, prefix: config.replyPrefix });
    return responseText(result?.text);
}
async function choose(policy, trigger, config) {
    const { word, mode, useLlm } = trigger;
    const plan = await policy.call('plan', { word, mode, useLlm, enableOnlineLookup: config.enableOnlineLookup,
        packAsForward: config.packAsForward, triggerKeywords: config.triggerKeywords });
    if (!word)
        return plan?.kind === 'help' ? responseText(plan.text) : null;
    if (useLlm)
        return plan?.kind === 'llm' ? 'llm' : null;
    return plan?.kind === 'local' && plan.online === (config.enableOnlineLookup !== false) &&
        plan.forward === (config.packAsForward ? 'force' : 'never') ? 'local' : null;
}
// The host owns session routing, delivery receipts, history writes and model scheduling.
export async function planIdiom(trigger, config, sender, policy) {
    if (!trigger.triggered)
        return { kind: 'none' };
    const { word, mode } = trigger;
    if (policy) {
        const decision = await choose(policy, trigger, config);
        if (!decision)
            return { kind: 'none' };
        if (!word)
            return { kind: 'help', text: decision };
    }
    if (!word)
        return mode === 'slash' ? { kind: 'help', text: formatIdiomHelpText(config) } : { kind: 'none' };
    if (trigger.useLlm) {
        // Model requests only need local reference material. Never wait for the online dictionary here.
        const entry = lookupIdiomLocal(word);
        const directive = buildIdiomLlmDirective({ word, entry, config, sender });
        return {
            kind: 'llm',
            pending: { word, entry, directive, mode, sender },
            history: {
                word, sender, mode: 'llm', triggerMode: mode, source: entry?.source || 'web_search',
                preview: `已直唤大模型润色（参考来源：${entry?.source || '待联网核实'}）`,
            },
            activity: `[idiom_analyze] 触发大模型成语解析「${word}」（${mode}）`,
        };
    }
    const entry = await resolveIdiomEntry(word, { enableOnline: config.enableOnlineLookup !== false });
    const text = policy ? await renderLocal(policy, word, entry, config) : legacyText(word, entry, config);
    if (!text)
        return { kind: 'none' };
    const source = entry?.source || 'not_found';
    return {
        kind: 'local',
        text,
        forward: config.packAsForward ? 'force' : 'never',
        history: { word, sender, mode: 'local', triggerMode: mode, source, preview: text.slice(0, 260) },
        activity: `[idiom_analyze] 0-Token 秒回「${word}」（${source}）`,
    };
}
export function reservesIdiomCommand(text) {
    return /^\/(?:成语|idiom)(?:\s|$|[\u4e00-\u9fff])/iu.test(text) &&
        !/^\/成语(?:加白|移白|白名单)(?:\s|$)/u.test(text);
}
