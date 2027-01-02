import { CODEX_MODE, selectCodexModel, safeCodexError } from '../codex-app-server.js';
/**
 * AgyApiClient DSH 兼容 RPC 路由与工作区/会话/预设门面构建器 (src/agy/unary-rpc-router.js)
 */
import path from 'node:path';
import { botPrompt } from '../v5/bot-turn-images.js';
import { randomUUID } from 'node:crypto';
import { archiveClientConversationQuietly } from '../client-ls-runner.js';
import { AGY_ACCEPTED_EFFORT_OPTIONS, EFFORT_LABELS, normalizeEffortValue, promptContentToText } from './prompt-budget-and-preview.js';
export async function dispatchAgyUnaryRpc(client, method, payload = {}) {
    const endpoint = String(method || '').replace(/\./g, '/');
    if (endpoint === 'session/modelCatalog' || endpoint === 'session/models') {
        const mode = client.backendMode;
        const { models } = await client.fetchAvailableModels();
        if (mode !== client.backendMode) return client._err('session/engine-changed', '推理引擎已切换，请重新加载模型');
        const efforts = AGY_ACCEPTED_EFFORT_OPTIONS.map((id) => ({
            id,
            name: EFFORT_LABELS[id]?.name || id,
            description: EFFORT_LABELS[id]?.description || '',
        }));
        const catId = client.backendMode === 'openai-compat' ? 'openai-compat' : client.backendMode === 'gemini-api' ? 'gemini-api' : 'antigravity';
        const catName = client.backendMode === 'openai-compat'
            ? 'OpenAI 兼容 API'
            : client.backendMode === 'gemini-api'
                ? 'Google Gemini API'
                : 'Antigravity CLI (Ultra)';
        return client._ok({
            groups: [
                {
                    id: client.backendMode === CODEX_MODE ? CODEX_MODE : catId,
                    name: client.backendMode === CODEX_MODE ? 'Codex CLI' : catName,
                    models: models.map((m) => ({
                        id: m.id,
                        name: m.name,
                        group: m.group,
                        reasoning: {
                            defaultEffort: client.backendMode === CODEX_MODE ? m.defaultEffort : (AGY_ACCEPTED_EFFORT_OPTIONS.includes(client.defaultEffort) ? client.defaultEffort : 'medium'),
                            efforts: client.backendMode === CODEX_MODE ? m.efforts.map(id => ({ id, name: id })) : efforts,
                        },
                    })),
                },
            ],
        });
    }
    if (endpoint === 'session/projections') {
        const sid = String(payload?.sessionId || '');
        const session = client._sessions.get(sid);
        if (!session)
            return client._ok(null);
        const codex = client.backendMode === CODEX_MODE ? client.codexSelection(client._resolveSessionKey(sid), session) : null;
        return client._ok({
            asOfSeq: session.eventSeq || 0,
            values: {
                inbox: {
                    'next-turn': session.queue.map((q) => ({ id: q.requestId })),
                    'next-step': [],
                },
                modelSelection: {
                    lastUsed: {
                        provider: codex ? CODEX_MODE : 'antigravity',
                        model: codex?.model ?? (session.model || client.defaultModel),
                        reasoningEffort: codex?.effort ?? session.effort,
                    },
                },
            },
        });
    }
    if (endpoint === 'session/cancel') {
        const sid = String(payload?.sessionId || '');
        if (!sid)
            return client._err('session/invalid', 'sessionId is required');
        const res = await client.stopSessionWork(sid);
        return client._ok({ cancelled: true, ...res });
    }
    if (endpoint === 'session/list')
        return client.sessions.list();
    if (endpoint === 'session/create')
        return client.sessions.create(payload);
    if (endpoint === 'session/selectModel')
        return client.sessions.selectModel(payload);
    if (endpoint === 'session/prompt')
        return client.sessions.prompt(payload);
    if (endpoint === 'workspace/create')
        return client.workspace.create(payload);
    if (endpoint === 'workspace/rename')
        return client.workspace.rename(payload);
    if (endpoint === 'workspace/archiveSession')
        return client.workspace.archiveSession(payload);
    if (endpoint === 'agentPresets/list')
        return client.agentPresets.list();
    if (endpoint === 'settings/describe')
        return client.settings.describe();
    if (endpoint === 'settings/update')
        return client.settings.update(payload);
    return client._err('method/not-found', `unsupported agy-client method: ${method}`);
}
function createWorkspaceRpc(client) {
    const agentPresets = {
        list: async () => client._ok({
            presets: [
                { id: 'qq-chat-v2', name: 'QQ 二代仿真猫猫 (AGY)', isDefault: false },
                { id: 'qq-chat', name: 'QQ 聊天猫猫 (AGY)', isDefault: false },
                { id: 'standard', name: '标准模式 (AGY)', isDefault: true },
            ],
        }),
    };
    const settings = {
        describe: async () => {
            const namespaces = [
                {
                    ns: 'agent-presets',
                    user: { default: 'standard' },
                    value: { default: 'standard' },
                },
            ];
            for (const [ns, data] of client._settings.entries()) {
                if (ns === 'agent-presets')
                    continue;
                namespaces.push({
                    ns,
                    user: { ...data },
                    value: { ...data },
                });
            }
            return client._ok({ namespaces });
        },
        update: async (payload = {}) => {
            const ns = String(payload?.ns || '').trim();
            if (!ns)
                return client._err('settings/invalid', 'ns is required');
            const patch = payload?.patch && typeof payload.patch === 'object' ? payload.patch : {};
            const prev = client._settings.get(ns) || {};
            const next = { ...prev, ...patch };
            client._settings.set(ns, next);
            return client._ok({ ns, value: next });
        },
    };
    const workspace = {
        create: async (payload = {}) => {
            const rawPath = String(payload?.path || client.workspaceDir);
            const normPath = path.resolve(rawPath);
            const existing = client._workspacesByPath.get(normPath);
            if (existing) {
                return client._ok({ created: false, workspace: { ...existing } });
            }
            const ws = {
                workspaceId: `agy-ws-${client._workspacesById.size + 1}`,
                path: normPath,
                title: String(payload?.title || 'QQ 聊天'),
            };
            client._workspacesById.set(ws.workspaceId, ws);
            client._workspacesByPath.set(normPath, ws);
            return client._ok({ created: true, workspace: { ...ws } });
        },
        rename: async (payload = {}) => {
            const workspaceId = String(payload?.workspaceId || '');
            const title = String(payload?.title || '');
            const ws = client._workspacesById.get(workspaceId);
            if (ws)
                ws.title = title;
            return client._ok({ workspace: ws ? { ...ws } : { workspaceId, title } });
        },
        archiveSession: async (payload = {}) => {
            const sessionId = String(payload?.sessionId || '');
            if (!sessionId)
                return client._err('session/invalid', 'sessionId is required');
            await client.stopSessionWork(sessionId);
            const prev = client._sessions.get(sessionId);
            if (prev?.conversationId) {
                if (String(prev.conversationId).startsWith('ext-')) {
                    client._externalConvStore.delete(prev.conversationId);
                    client.codexChat.release(prev.conversationId);
                }
                else if (!client._hasCustomSpawn) {
                    void archiveClientConversationQuietly(prev.conversationId, {
                        fetchImpl: client._fetch,
                        homeDir: client._homeDir,
                    });
                }
            }
            client._desiredFollows.delete(sessionId);
            client._sessions.delete(sessionId);
            client._saveState();
            await client.flushStateAsync();
            return client._ok({ archived: true, sessionId });
        },
    };
    return { agentPresets, settings, workspace };
}
function queuePrompt(sessionId, payload) {
    const content = payload.content ?? payload.text ?? '';
    return botPrompt(sessionId, content) ?? { promptText: promptContentToText(content) };
}
export function createAgyRpcFacades(client, { slotHeadStartMs }) {
    const { agentPresets, settings, workspace } = createWorkspaceRpc(client);
    const sessions = {
        list: async () => {
            const items = [];
            for (const s of client._sessions.values()) {
                items.push({
                    sessionId: s.sessionId,
                    workspaceId: s.workspaceId,
                    cwd: s.cwd || client.workspaceDir,
                    agentPreset: s.agentPreset,
                    origin: 'root',
                    conversationId: s.conversationId || null,
                    model: s.model || client.defaultModel,
                    effort: s.effort ?? client.defaultEffort,
                    ...(client.backendMode === CODEX_MODE && client.codexSelection(client._resolveSessionKey(s.sessionId), s)),
                });
            }
            return client._ok({ items });
        },
        create: async (payload = {}) => {
            const workspaceId = String(payload?.workspaceId || 'ws-default');
            const ws = client._workspacesById.get(workspaceId);
            const sessionId = String(payload?.sessionId || `agy-session-${randomUUID()}`);
            const session = client._ensureSessionRecord(sessionId, {
                workspaceId,
                cwd: ws?.path || client.workspaceDir,
                agentPreset: payload?.agentPreset || 'qq-chat-v2',
            });
            await client.preparePromptTokens?.(sessionId);
            return client._ok({
                sessionId: session.sessionId,
                session: {
                    sessionId: session.sessionId,
                    workspaceId: session.workspaceId,
                    agentPreset: session.agentPreset,
                },
            });
        },
        selectModel: async (payload = {}) => {
            const sessionId = String(payload?.sessionId || '');
            if (!sessionId)
                return client._err('session/invalid', 'sessionId is required');
            const session = client._ensureSessionRecord(sessionId);
            const provider = String(payload?.provider || 'antigravity');
            if (client.backendMode === CODEX_MODE || provider === CODEX_MODE) {
                const choices = client.codexSelections;
                if (client.backendMode !== CODEX_MODE) return client._err('session/engine-changed', '推理引擎已切换');
                try {
                    const status = await client.probeCodex(null, { force: false });
                    if (choices !== client.codexSelections || client._sessions.get(sessionId) !== session) {
                        return client._err('session/engine-changed', '模型或会话已切换');
                    }
                    const current = client.codexSelection(client._resolveSessionKey(sessionId), session);
                    const requested = String(payload.model || '').trim() || current.model;
                    if (requested && !status.models.some(m => m.id === requested)) {
                        return client._err('model/not-found', 'Codex model not found');
                    }
                    const selection = selectCodexModel(status, {
                        model: requested, effort: payload.reasoningEffort ?? (requested === current.model ? current.effort : ''),
                    });
                    // RPC selections belong to this runtime session (e.g. the slang learner).
                    // Keep persisted AGY and per-chat console settings untouched.
                    choices.set(session, selection);
                    const selected = { provider: CODEX_MODE, model: selection.model, reasoningEffort: selection.effort };
                    client._emitSessionEvent(sessionId, 'model/selection', selected);
                    return client._ok({ sessionId, selected });
                } catch (err) {
                    return client._err('session/model', safeCodexError(err));
                }
            }
            const hasExplicitModel = typeof payload?.model === 'string' && payload.model.trim().length > 0;
            const nextModel = hasExplicitModel ? payload.model.trim() : session.model || client.defaultModel;
            const nextEffort = payload?.reasoningEffort !== undefined ? normalizeEffortValue(payload.reasoningEffort, 'none') : (session.effort ?? client.defaultEffort);
            const prevModel = session.model || '';
            const prevEffort = session.effort || '';
            const prevBoundModel = session.conversationModel || prevModel;
            session.model = nextModel;
            session.effort = nextEffort;
            session.updatedAt = Date.now();
            if (prevModel !== nextModel || prevEffort !== nextEffort) {
                const warmEntry = client._warmPool.get(sessionId);
                if (warmEntry && !warmEntry.busy)
                    client._closeWarmProcess(sessionId);
                if (client._standbyWarmPool.has(sessionId))
                    client._closeStandbyWarmProcess(sessionId);
            }
            if (hasExplicitModel &&
                session.conversationId &&
                prevBoundModel &&
                prevBoundModel !== nextModel &&
                (session.lastBackend === 'client-ls' || !client._hasCustomSpawn)) {
                client.rotateSessionConversation(sessionId, `切换模型 ${prevBoundModel} -> ${nextModel}`);
            }
            client._saveState();
            client._emitSessionEvent(sessionId, 'model/selection', {
                provider,
                model: nextModel,
                reasoningEffort: nextEffort === 'none' ? undefined : nextEffort,
            });
            return client._ok({
                sessionId,
                selected: {
                    provider,
                    model: nextModel,
                    reasoningEffort: nextEffort === 'none' ? null : nextEffort,
                },
            });
        },
        prompt: async (payload = {}) => {
            const sessionId = String(payload?.sessionId || '');
            if (!sessionId)
                return client._err('session/invalid', 'sessionId is required');
            const prompt = queuePrompt(sessionId, payload);
            if (!prompt.promptText)
                return client._err('session/empty-prompt', 'prompt content is empty');
            const promptPreview = typeof payload?.promptPreview === 'string' ? payload.promptPreview.trim() : '';
            const requestId = typeof payload?.requestId === 'string' && payload.requestId ? payload.requestId : randomUUID();
            const lookupContinuation = payload.lookupContinuation === true && slotHeadStartMs.has(payload.priority ?? '');
            const isBg = payload?.priority === 'background' || (Boolean(payload?.silent) && !lookupContinuation);
            const session = client._ensureSessionRecord(sessionId);
            session.queue.push({
                requestId,
                ...prompt,
                promptPreview,
                silent: Boolean(payload?.silent),
                lookupContinuation,
                priority: isBg ? 'background' : slotHeadStartMs.has(payload.priority ?? '') ? payload.priority : 'interactive',
                // Dispatch picks the engine after dequeue, possibly after a hot switch.
                codexImages: payload.codexImages,
                codexMedia: Array.isArray(payload.content)
                    ? payload.content.filter(b => b?.type === 'image' || b?.type === 'image_url') : [],
                enqueuedAt: Date.now(),
                wakeTiming: payload.wakeTiming,
                guidedWake: payload.guidedWake === true,
                quickProvider: payload.quickProvider || 'openai-compat',
                quickModel: payload.guidedWake === true &&
                    !isBg &&
                    !lookupContinuation &&
                    typeof payload.quickModel === 'string' &&
                    /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(payload.quickModel)
                    ? payload.quickModel
                    : '',
                recallSignal: payload.recallSignal instanceof AbortSignal ? payload.recallSignal : null,
                ...(typeof payload.consoleControl === 'function' ? { consoleControl: payload.consoleControl } : {}),
                ...(typeof payload.groupContext === 'function' ? { groupContext: payload.groupContext } : {}),
                rawEnvelope: payload.rawEnvelope === true,
                ...(typeof payload.incomingBiliDmMid === 'string' &&
                    /^\d{1,20}$/.test(payload.incomingBiliDmMid) &&
                    sessionId === `bili-dm:${payload.incomingBiliDmMid}`
                    ? { incomingBiliDmReply: { mid: payload.incomingBiliDmMid, attempted: false } }
                    : {}),
                ...(payload.registerSandbox !== undefined ? { registerSandbox: Boolean(payload.registerSandbox) } : {}),
            });
            session.updatedAt = Date.now();
            client._drainSessionQueue(sessionId);
            return client._ok({
                accepted: true,
                requestId,
                sessionId,
            });
        },
    };
    return { agentPresets, settings, workspace, sessions };
}
