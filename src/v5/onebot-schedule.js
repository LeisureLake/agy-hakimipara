export async function qqReminderAdd({ key, token, scheduleType, time, message, date, speakVoice = false, }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const data = await agentApi('/api/socialV2/reminders/add', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify({
                key: resolveBoundKey(key) || canonicalKey(key),
                scheduleType,
                time,
                message,
                date,
                speakVoice: Boolean(speakVoice),
            }),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `设定持久化闹钟失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqReminderList({ key, token }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const q = new URLSearchParams({ key: resolveBoundKey(key) || canonicalKey(key) });
        const data = await agentApi(`/api/socialV2/reminders?${q.toString()}`, {
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `查询持久化闹钟失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqReminderRemove({ key, token, id }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const data = await agentApi('/api/socialV2/reminders/remove', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify({
                key: resolveBoundKey(key) || canonicalKey(key),
                id: String(id || '').trim(),
            }),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `删除持久化闹钟失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqScheduleView({ key, token, day = 'today', }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const q = new URLSearchParams({ key: resolveBoundKey(key) || canonicalKey(key), day });
        const data = await agentApi(`/api/socialV2/schedule-view?${q.toString()}`, {
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `查看每日日程失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqScheduleAdjust({ key, token, activity, start, end, scene, outfit, outfitNote, reason, }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const payload = { key: resolveBoundKey(key) || canonicalKey(key), activity };
        if (start !== undefined)
            payload.start = start;
        if (end !== undefined)
            payload.end = end;
        if (scene !== undefined)
            payload.scene = scene;
        if (outfit !== undefined)
            payload.outfit = outfit;
        if (outfitNote !== undefined)
            payload.outfitNote = outfitNote;
        if (reason !== undefined)
            payload.reason = reason;
        const data = await agentApi('/api/socialV2/schedule-adjust', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify(payload),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `调整每日日程失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqOwnerProactiveControl({ key, token, action, tier, title, delayMin, targetTime, alarmDelayMin, alarmId, slotIndex, name, reason, }, { agentApi, serializeModelData, canonicalKey, resolveBoundKey }) {
    try {
        const payload = { key: resolveBoundKey(key) || canonicalKey(key), action };
        if (tier !== undefined)
            payload.tier = tier;
        if (title !== undefined)
            payload.title = title;
        if (delayMin !== undefined)
            payload.delayMin = delayMin;
        if (targetTime !== undefined)
            payload.targetTime = targetTime;
        if (alarmDelayMin !== undefined)
            payload.alarmDelayMin = alarmDelayMin;
        if (alarmId !== undefined)
            payload.alarmId = alarmId;
        if (slotIndex !== undefined)
            payload.slotIndex = slotIndex;
        if (name !== undefined)
            payload.name = name;
        if (reason !== undefined)
            payload.reason = reason;
        const data = await agentApi('/api/socialV2/owner-proactive/agent-control', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify(payload),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `私聊作息/闹钟控制失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
