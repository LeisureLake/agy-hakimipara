export async function qqSlangQuery({ key, token, q }, { agentApi, serializeModelData }) {
    try {
        const query = q ? `&q=${encodeURIComponent(String(q))}` : '';
        const data = await agentApi(`/api/socialV2/slang/query?key=${encodeURIComponent(key)}${query}`, {
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `查询黑话失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqSlangSubmit({ key, token, content, context, }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/slang/submit', {
            method: 'POST',
            body: JSON.stringify({ key, content, context: context || '' }),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `提交黑话失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqMemoryAppend({ key, token, category, content, extra, }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/memory-append', {
            method: 'POST',
            body: JSON.stringify({ key, category, content, extra: extra || {} }),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `记忆写入失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqMemoryQuery({ key, token, category, }, { agentApi, serializeModelData }) {
    try {
        const q = new URLSearchParams({ key });
        if (category)
            q.set('category', category);
        const data = await agentApi(`/api/socialV2/memory?${q.toString()}`, {
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `记忆读取失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqMemoryRemove({ key, token, category, content, target, }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/memory-remove', {
            method: 'POST',
            body: JSON.stringify({ key, category, content: content || '', target: target || '' }),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `记忆删除失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
export async function qqMemoryClear({ key, token, category, }, { agentApi, serializeModelData }) {
    try {
        const data = await agentApi('/api/socialV2/memory-clear', {
            method: 'POST',
            body: JSON.stringify({ key, category: category || '' }),
            headers: { 'x-agent-token': token },
        });
        return { content: [{ type: 'text', text: serializeModelData(data) }] };
    }
    catch (error) {
        return {
            content: [{ type: 'text', text: `记忆清空失败：${error?.message ?? error}` }],
            isError: true,
        };
    }
}
