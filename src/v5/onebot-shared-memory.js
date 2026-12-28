export async function desktopHakimiMemoryAdd({ content, visibility = 'owner', category = 'note', pinned = false, }, { BOUND_AGENT_TOKEN_ENV, agentApi, desktopOwnerHeaders, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY_DENIAL, }) {
    if (RAW_SELF_KEY_ENV || BOUND_AGENT_TOKEN_ENV)
        return { content: [{ type: 'text', text: SELF_KEY_DENIAL }], isError: true };
    try {
        const route = category === 'qzone' ? 'qzone/add' : 'add';
        const data = await agentApi(`/api/shared-memory/desktop/${route}`, {
            method: 'POST',
            headers: desktopOwnerHeaders(),
            body: JSON.stringify({ content, visibility, category, pinned }),
            timeoutMs: 15000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `写入跨端共享记忆失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function desktopHakimiMemoryDelete({ id }, { BOUND_AGENT_TOKEN_ENV, agentApi, desktopOwnerHeaders, serializeModelData, RAW_SELF_KEY_ENV, SELF_KEY_DENIAL, }) {
    if (RAW_SELF_KEY_ENV || BOUND_AGENT_TOKEN_ENV)
        return { content: [{ type: 'text', text: SELF_KEY_DENIAL }], isError: true };
    try {
        const data = await agentApi('/api/shared-memory/desktop/delete', {
            method: 'POST',
            headers: desktopOwnerHeaders(),
            body: JSON.stringify({ id: String(id || '') }),
            timeoutMs: 15000,
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `删除跨端共享记忆失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSharedMemoryList({ key, token, keyword = '' }, { sharedMemoryKeyGuard, canonicalSharedMemoryKey, agentApi, serializeModelData, resolveBoundKey, }) {
    const denied = sharedMemoryKeyGuard(key);
    if (denied)
        return { content: [{ type: 'text', text: denied }], isError: true };
    try {
        const q = new URLSearchParams({
            key: resolveBoundKey(key) || canonicalSharedMemoryKey(key),
            keyword,
        });
        const data = await agentApi(`/api/socialV2/shared-memory?${q.toString()}`, {
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `读取共享记忆失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSharedMemoryAdd({ key, token, content, visibility, category, }, { sharedMemoryKeyGuard, canonicalSharedMemoryKey, agentApi, serializeModelData, resolveBoundKey, }) {
    const denied = sharedMemoryKeyGuard(key);
    if (denied)
        return { content: [{ type: 'text', text: denied }], isError: true };
    try {
        const data = await agentApi('/api/socialV2/shared-memory-add', {
            method: 'POST',
            headers: { 'x-agent-token': token },
            body: JSON.stringify({
                key: resolveBoundKey(key) || canonicalSharedMemoryKey(key),
                content,
                visibility,
                category,
            }),
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `写入共享记忆失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
