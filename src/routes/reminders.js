import { setTimeout as delay } from 'node:timers/promises';
/**
 * 持久化每日闹钟与定时提醒 HTTP 路由 (src/routes/reminders.js)
 *
 * - 控制台管理端：/api/reminders/*（拒绝 agent token）
 * - 智能体对话端：/api/socialV2/reminders*（校验 x-agent-token 与目标会话归属）
 */
import { normalizeReminderKey } from '../reminders.js';
// Only pre-commit lock failures are retryable. Rebuild against the latest store
// after each wait and recheck session permissions before another attempt.
async function writeReminder(allowed, write) {
    let result = write();
    for (const ms of [25, 50]) {
        if (result.ok || !result.busy)
            break;
        await delay(ms);
        if (!allowed())
            return null;
        result = write();
    }
    return result;
}
export function createReminderRoutes(ctx) {
    const { reminderStore } = ctx;
    const { requireAdmin, requireAgentKey } = reminderGuards(ctx);
    return async function handleReminderRoutes(req, _res, url, { readBody, sendJson }) {
        if (!reminderStore)
            return false;
        if (req.method === 'GET')
            return readReminders(ctx, reminderStore, req, url, sendJson);
        if (req.method !== 'POST')
            return false;
        if (url.pathname === '/api/reminders/add') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const resAdd = await writeReminder(() => requireAdmin(req, sendJson), () => reminderStore.add({
                key: body?.key,
                scheduleType: body?.scheduleType,
                time: body?.time,
                date: body?.date,
                message: body?.message,
                speakVoice: Boolean(body?.speakVoice),
                createdBy: 'console',
            }, true));
            if (!resAdd)
                return true;
            if (!resAdd.ok) {
                sendJson({ ok: false, error: resAdd.error }, resAdd.status || 400);
                return true;
            }
            ctx.log?.(`控制台：新增定时提醒 ${resAdd.reminder.key} [${resAdd.reminder.scheduleType} ${resAdd.reminder.time}] ${resAdd.reminder.message.slice(0, 40)}`);
            sendJson({ ok: true, reminder: resAdd.reminder, reminders: reminderStore.list() });
            return true;
        }
        if (url.pathname === '/api/reminders/toggle') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const resToggle = await writeReminder(() => requireAdmin(req, sendJson), () => reminderStore.toggle(body?.id, body?.enabled, true));
            if (!resToggle)
                return true;
            if (!resToggle.ok) {
                sendJson({ ok: false, error: resToggle.error }, resToggle.status || 404);
                return true;
            }
            sendJson({ ok: true, reminder: resToggle.reminder, reminders: reminderStore.list() });
            return true;
        }
        if (url.pathname === '/api/reminders/delete') {
            if (!requireAdmin(req, sendJson))
                return true;
            const body = await readBody();
            const resDel = await writeReminder(() => requireAdmin(req, sendJson), () => reminderStore.remove(body?.id, {}, true));
            if (!resDel)
                return true;
            if (!resDel.ok) {
                sendJson({ ok: false, error: resDel.error }, resDel.status || 404);
                return true;
            }
            ctx.log?.(`控制台：删除定时提醒 ${resDel.removed?.key || ''} (${body?.id})`);
            sendJson({ ok: true, reminders: reminderStore.list() });
            return true;
        }
        return handleReminderMutation(ctx, reminderStore, req, url, { readBody, sendJson }, { requireAdmin, requireAgentKey });
    };
}
function readReminders(ctx, reminderStore, req, url, sendJson) {
    const { requireAdmin, requireAgentKey } = reminderGuards(ctx);
    const key = String(url.searchParams.get('key') || '').trim();
    if (url.pathname === '/api/reminders') {
        if (requireAdmin(req, sendJson))
            sendJson({ ok: true, reminders: reminderStore.list({ key }) });
        return true;
    }
    if (url.pathname !== '/api/socialV2/reminders')
        return false;
    if (requireAgentKey(req, key, sendJson))
        sendJson({ ok: true, key, reminders: reminderStore.list({ key }) });
    return true;
}
async function handleReminderMutation(ctx, reminderStore, req, url, { readBody, sendJson }, { requireAdmin, requireAgentKey }) {
    if (url.pathname === '/api/reminders/trigger') {
        if (!requireAdmin(req, sendJson))
            return true;
        const body = await readBody();
        const hit = reminderStore.get(body?.id);
        if (!hit) {
            sendJson({ ok: false, error: '未找到该定时提醒' }, 404);
            return true;
        }
        if (typeof ctx.triggerReminderNow !== 'function') {
            sendJson({ ok: false, error: '提醒触发器未就绪' }, 503);
            return true;
        }
        const resTrig = await ctx.triggerReminderNow(hit, { manual: true });
        if (!resTrig?.ok) {
            const denied = resTrig?.reason === 'not_allowed';
            const paused = resTrig?.reason === 'paused';
            const msg = resTrig?.error || (denied ? '目标会话不在当前运行模式白名单内' : paused ? 'AI 已暂停' : '触发闹钟失败');
            const sc = paused || denied ? 409 : 503;
            sendJson({ ok: false, error: msg, ...(resTrig || {}) }, sc);
            return true;
        }
        sendJson({ ok: true, ...resTrig });
        return true;
    }
    // ── 智能体 MCP 端点 ────────────────────────────────────────────────────
    if (url.pathname === '/api/socialV2/reminders/add') {
        const body = await readBody();
        const key = String(body?.key || '').trim();
        if (!requireAgentKey(req, key, sendJson))
            return true;
        const resAdd = await writeReminder(() => requireAgentKey(req, key, sendJson), () => reminderStore.add({
            key,
            scheduleType: body?.scheduleType || 'daily',
            time: body?.time,
            date: body?.date,
            message: body?.message,
            speakVoice: Boolean(body?.speakVoice),
            createdBy: 'agent',
        }, true));
        if (!resAdd)
            return true;
        if (!resAdd.ok) {
            sendJson({ ok: false, error: resAdd.error }, resAdd.status || 400);
            return true;
        }
        ctx.log?.(`[reminder] AI 为 ${resAdd.reminder.key} 设定闹钟 [${resAdd.reminder.scheduleType} ${resAdd.reminder.time}] ${resAdd.reminder.message.slice(0, 40)}`);
        ctx.appendActivity?.(`${resAdd.reminder.key} 设定闹钟 ${resAdd.reminder.time}：${resAdd.reminder.message.slice(0, 50)}`);
        sendJson({ ok: true, reminder: resAdd.reminder, reminders: reminderStore.list({ key }) });
        return true;
    }
    if (url.pathname === '/api/socialV2/reminders/remove') {
        const body = await readBody();
        const key = String(body?.key || '').trim();
        if (!requireAgentKey(req, key, sendJson))
            return true;
        const resDel = await writeReminder(() => requireAgentKey(req, key, sendJson), () => reminderStore.remove(body?.id, { key }, true));
        if (!resDel)
            return true;
        if (!resDel.ok) {
            sendJson({ ok: false, error: resDel.error }, resDel.status || 404);
            return true;
        }
        ctx.log?.(`[reminder] AI 删除 ${key} 闹钟 (${body?.id})`);
        sendJson({ ok: true, removedId: body?.id, reminders: reminderStore.list({ key }) });
        return true;
    }
    return false;
}
function reminderGuards(ctx) {
    const requireAdmin = (req, sendJson) => {
        if (req.headers['x-agent-token'] || req.headers['x-agent-call'] !== undefined) {
            sendJson({ ok: false, error: '该接口仅控制台管理员可用' }, 403);
            return false;
        }
        return true;
    };
    const requireAgentKey = (req, key, sendJson) => {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) {
            sendJson({ ok: false, error: 'key 不能为空' }, 400);
            return false;
        }
        if (!normalizeReminderKey(cleanKey)) {
            sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400);
            return false;
        }
        if (req.headers['x-agent-token'] && !ctx.agentTokenOk?.(cleanKey, req.headers['x-agent-token'])) {
            sendJson({ ok: false, error: 'agent token 无效' }, 403);
            return false;
        }
        if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed?.(cleanKey)) {
            sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
            return false;
        }
        if (req.headers['x-agent-token'] &&
            typeof ctx.v2ToolEnabled === 'function' &&
            !ctx.v2ToolEnabled('reminders')) {
            sendJson({ ok: false, error: '工具未启用：持久化闹钟 (tools.reminders)' }, 403);
            return false;
        }
        return true;
    };
    return { requireAdmin, requireAgentKey };
}
