import { createNovelStore, NovelError, novelUsage } from '../v5/novelai-settings.js';
import { renderNovelAI } from '../v5/novelai-image.js';
import { hasOnlyTextSegments } from './incoming-preprocess.js';

const frames = { 横: 'landscape', 方: 'square', 竖: 'portrait' };
const usage = '发送 /nai 画面描述，可选横、方、竖。描述不自动翻译。用 /nai 横 原样 画面描述 可跳过正向前后缀，保留负向词。每次请求一张，可能消耗 Anlas。';

function owner(input, ports) {
    const { ticket, event, prep, id, kind } = input;
    const uid = String(id);
    return kind === 'private' && prep.incomingChannel === 'qq' && prep.isOwner === true &&
        ticket.liveOneBot === true && !ticket.recalled && !ticket.staleQuote && ticket.replySource?.current() === true &&
        event.post_type === 'message' && event.message_type === 'private' && (!event._channel || event._channel === 'qq') &&
        /^\d+$/.test(uid) && String(ports.getCfg().ownerQQ) === uid && prep.key === 'qq:private:' + uid &&
        String(event.user_id) === uid && (event.sender?.user_id == null || String(event.sender.user_id) === uid) &&
        String(event.self_id) !== uid && !!event.self_id && String(ports.getSelfUserId()) === String(event.self_id) &&
        ports.enabled(prep.key, uid);
}

export function createNovelOrders(ports) {
    const { stateDir, now = Date.now, render = renderNovelAI } = ports;
    const store = ports.store ?? (stateDir && createNovelStore(stateDir));
    let pending;
    const recent = new Map();

    function recall(key, messageId) {
        if (pending?.key === key && pending.id === String(messageId)) pending.controller.abort();
    }

    function start(input) {
        const { event, prep } = input;
        const text = prep.plainContent?.trim();
        if (!store || !/^\/nai(?:\s|$)/iu.test(text)) return null;
        let config;
        try {
            config = store.read();
        } catch {
            return Promise.resolve();
        }
        // Reserve /nai in the owner's QQ DM even before setup. A disabled
        // channel must not forward private prompts to the ordinary pipeline.
        if (!config.settings.enabled && !(input.kind === 'private' && prep.incomingChannel === 'qq' &&
            prep.key === 'qq:private:' + ports.getCfg().ownerQQ)) return null;
        if (!input.ticket || !owner(input, ports) || !hasOnlyTextSegments(event.message) ||
            event.message.map(s => s.data.text).join('').trim() !== text) return Promise.resolve();
        return run(input, config, text.slice(4).trim());
    }

    async function run(input, config, body) {
        const { event, prep: { key } } = input;
        const id = String(event.message_id ?? event.msg_id);
        const seconds = Number(event.time);
        const time = now();
        if (!/^-?[1-9]\d*$/.test(id) || !Number.isSafeInteger(seconds) ||
            time - seconds * 1000 > 120000 || seconds * 1000 - time > 10000) return;
        for (const [msg, at] of recent) if (time - at > 135000) recent.delete(msg);
        if (recent.has(id) || recent.size >= 256) return;
        recent.set(id, time);
        const controller = new AbortController();
        const caller = { sessionKey: key, callerUserId: String(event.user_id), isOwner: true };
        let delivery;
        const current = () => {
            try {
                if (delivery) {
                    delivery.assertAllowed();
                    if (!ports.guard.isSessionWhitelisted(caller).allowed) return false;
                }
                return !controller.signal.aborted && owner(input, ports) && store.read().revision === config.revision;
            } catch { return false; }
        };
        const reply = msg => current() && ports.sendToQQ(key, msg, { checkCurrentTarget: current, ai: false });
        const settings = { ...config.settings };
        const match = /^([横方竖])(?:\s+|$)/u.exec(body);
        let prompt = match ? body.slice(match[0].length).trim() : body;
        if (match) settings.shape = frames[match[1]];
        if (/^原样(?:\s|$)/u.test(prompt)) {
            settings.prefix = settings.suffix = '';
            prompt = prompt.slice(2).trim();
        }
        let reservation, sent = false;
        try {
            if (input.hasPending) return reply('还有待处理的提问或审批，请先回复它。本次没有点单。');
            if (!settings.enabled) return reply('NovelAI 点单未开启。可在本机「AGY 生图工作室」设置，本次没有生成图片。');
            const ledger = novelUsage(stateDir, time);
            if (!prompt) return reply(usage + ' 今日已请求 ' + ledger.used + '/' + settings.dailyLimit + ' 次。');
            if (prompt.length > 3000) return reply('请把画面描述缩短到 3000 字以内。');
            if (pending) return reply('上一张还在生成中，本次没有排队。');
            if (seconds <= ledger.lastEvent) return;
            if (ledger.used >= settings.dailyLimit) return reply('今日点单已达上限，北京时间零点重置。');
            const wait = Math.ceil((ledger.lastAt + settings.cooldown * 1000 - time) / 1000);
            if (wait > 0) return reply('请等 ' + wait + ' 秒后再点单。');
            const gate = ports.guard.reserve(caller);
            if (!gate.allowed) return reply('工作室白名单或生图限流未放行。');
            reservation = gate.reservation;
            try { delivery = ports.preparePrivateImage(key); }
            catch { return reply('当前会话已暂停发图或达到上限。'); }
            pending = { key, id, controller };
            const token = store.token();
            if (!current()) return;
            ledger.charge(seconds);
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]);
            const png = await render({ settings, prompt, token, signal, current });
            if (!current() || signal.aborted) return;
            sent = await delivery.send(png, () => !signal.aborted && current());
            if (!sent) return reply('图片未确认送达，可能已计费，未自动重试。');
        } catch (err) {
            return reply(err instanceof NovelError ? err.message : 'NovelAI 点单未完成，请核对用量和本机配置。');
        } finally {
            if (pending?.controller === controller) pending = undefined;
            if (reservation && !sent) ports.guard.rollback(reservation);
        }
    }
    return { start, recall };
}
