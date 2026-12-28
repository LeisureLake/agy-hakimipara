import { handleGlobalHelpCommand } from '../command-hub.js';
import { getOrCreateBuiltinHakimiHeart } from '../memory/hakimi-heart-core.js';
// A denied command is consumed too: never forward private control text to plugins or the model.
export async function handleBuiltinCommands({ plainContent, cfg, extensionManager, kind, key, isOwner, event, ownerContext, sqliteMemory, sendToQQ, appendActivity, STATE_DIR, log, }) {
    const globalHelpRes = handleGlobalHelpCommand(plainContent, {
        cfg,
        extensionManager,
        kind,
        sessionKey: key,
        isOwner,
    });
    if (globalHelpRes?.handled) {
        if (globalHelpRes.reply)
            await sendToQQ(key, globalHelpRes.reply);
        appendActivity?.(`${key} [help] 0-Token 全局命令总览：${plainContent.slice(0, 40)}`);
        return true;
    }
    if (/^\/成长(?:\s|$)/u.test(plainContent)) {
        if (!isOwner || ownerContext?.isTargetKey?.(key) || !['private', 'group'].includes(kind))
            return true;
        if (kind === 'group' &&
            (!Array.isArray(event.message) ||
                !event.message.length ||
                !event.message.every((seg) => seg?.type === 'text') ||
                event.message
                    .map((seg) => seg.data?.text)
                    .join('')
                    .trim() !== plainContent.trim()))
            return true;
        const [, action, item] = plainContent.trim().split(/\s+/);
        const disabled = cfg.socialV2?.memoryV2?.enabled === false;
        const reply = disabled && !['暂停', '断开', '清空'].includes(action ?? '')
            ? '请先开启长期记忆。'
            : sqliteMemory?.growth?.command(key, action, item);
        await sendToQQ(key, reply || '成长模块暂不可用。');
        return true;
    }
    if (/^(?:\/心|\/heart)(?:\s|$)/iu.test(plainContent)) {
        if (!isOwner || ownerContext?.isTargetKey?.(key) || kind !== 'private')
            return true;
        const args = plainContent.trim().replace(/^(?:\/心|\/heart)\s*/iu, '');
        const builtinHeart = getOrCreateBuiltinHakimiHeart({ stateDir: STATE_DIR, log });
        const res = builtinHeart.handleCommand({
            sessionKey: key,
            isOwner,
            kind,
            args,
            growth: sqliteMemory?.growth || null,
        });
        if (res?.handled && res.reply) {
            await sendToQQ(key, res.reply);
        }
        return true;
    }
    return false;
}
