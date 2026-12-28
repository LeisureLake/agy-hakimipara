import { fallbackChannel } from '../runtime-error-telemetry.js';
import { UNSUPPORTED_CONV_SERVICE_ADDRS, isUnsupportedConvServiceError } from '../client-ls/transcript-and-trajectory.js';
import { extractConversationId, resolveCompatibleClientLsModel, parseAvailableModelsFromError } from './client-models.js';
import { uncertainSubmission, isPermissionFailure } from './client-session-support.js';
function prepareBootstrap({ callClientLsRpc }, { endpoint, title, requestedModel, knownModels, firstTurnText, stateDir, registerSandbox = true, tags = null, fetchImpl, homeDir, turnState = null, onBindCancel = null, submitted = () => { }, confirmed = () => { }, log = () => { }, }) {
    const shouldRegisterSandbox = registerSandbox !== false;
    const effectiveTags = Array.isArray(tags) && tags.length > 0 ? tags : shouldRegisterSandbox ? ['qq-cat'] : ['im-task'];
    const activeEndpoint = endpoint;
    const targetModel = resolveCompatibleClientLsModel(requestedModel, knownModels);
    const diagNotes = [];
    const sendCancelBestEffort = async (ep, targetId) => {
        if (!targetId)
            return;
        if (turnState) {
            if (!(turnState._canceledConvIds instanceof Set))
                turnState._canceledConvIds = new Set();
            if (turnState._canceledConvIds.has(targetId))
                return;
            turnState._canceledConvIds.add(targetId);
        }
        try {
            await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/CancelCascadeInvocation', { cascadeId: targetId }, 5000, fetchImpl);
        }
        catch (cause) {
            fallbackChannel.publish('v5.client-session:fallback:sendCancelBestEffort.callClientLsRpc', cause);
        }
    };
    const tryCreateConv = async (ep, reqBody) => {
        submitted();
        const created = await callClientLsRpc(ep, 'product.v1.ConversationService/CreateConversation', reqBody, 25_000, fetchImpl);
        confirmed();
        const id = extractConversationId(created);
        return { created, id };
    };
    return {
        shouldRegisterSandbox,
        effectiveTags,
        activeEndpoint,
        targetModel,
        diagNotes,
        sendCancelBestEffort,
        tryCreateConv,
        turnState,
        title,
        firstTurnText,
        fetchImpl,
        homeDir,
        requestedModel,
        knownModels,
        log,
        stateDir,
        onBindCancel,
        submitted,
        confirmed,
    };
}
async function startCascade({ buildCascadeConfigForModel, callClientLsRpc, registerSandboxFn, unregisterSandboxFn }, { diagNotes, log, turnState, activeEndpoint, targetModel, requestedModel, fetchImpl, shouldRegisterSandbox, stateDir, onBindCancel, sendCancelBestEffort, submitted, firstTurnText, confirmed, }) {
    if (diagNotes.length > 0) {
        log(`[client-ls] CreateConversation 未就绪 (${diagNotes.join('；')})，切换 StartCascade 底层通道…`);
    }
    if (turnState?.aborted) {
        return {
            convId: '',
            endpoint: activeEndpoint,
            effectiveModel: targetModel || 'flash',
            aborted: true,
        };
    }
    const resolvedCascadeCfg = await buildCascadeConfigForModel(activeEndpoint, requestedModel, {
        fetchImpl,
    });
    if (turnState?.aborted) {
        return {
            convId: '',
            endpoint: activeEndpoint,
            effectiveModel: targetModel || 'flash',
            aborted: true,
        };
    }
    for (const srcEnum of ['CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT', 'CORTEX_TRAJECTORY_SOURCE_IDE']) {
        if (turnState?.aborted) {
            return {
                convId: '',
                endpoint: activeEndpoint,
                effectiveModel: targetModel || 'flash',
                aborted: true,
            };
        }
        let casId = '';
        let sending = false;
        try {
            const started = await callClientLsRpc(activeEndpoint, 'exa.language_server_pb.LanguageServerService/StartCascade', { source: srcEnum }, 15_000, fetchImpl);
            casId = extractConversationId(started);
            if (!casId) {
                const keys = started && typeof started === 'object' ? Object.keys(started).join(',') || '<empty>' : typeof started;
                diagNotes.push(`StartCascade(${srcEnum}) 无 cascadeId (keys=${keys})`);
                continue;
            }
            if (shouldRegisterSandbox)
                registerSandboxFn(stateDir, casId);
            else
                unregisterSandboxFn(stateDir, casId);
            onBindCancel?.(activeEndpoint, casId);
            if (turnState?.aborted) {
                await sendCancelBestEffort(activeEndpoint, casId);
                return {
                    convId: casId,
                    endpoint: activeEndpoint,
                    effectiveModel: targetModel || 'flash',
                    aborted: true,
                };
            }
            submitted();
            sending = true;
            await callClientLsRpc(activeEndpoint, 'exa.language_server_pb.LanguageServerService/SendUserCascadeMessage', {
                cascadeId: casId,
                items: [{ text: firstTurnText }],
                ...(resolvedCascadeCfg?.cascadeConfig ? { cascadeConfig: resolvedCascadeCfg.cascadeConfig } : {}),
            }, 20_000, fetchImpl);
            confirmed();
            const effModel = resolvedCascadeCfg?.resolvedModelId || targetModel || requestedModel || 'flash';
            if (turnState?.aborted) {
                await sendCancelBestEffort(activeEndpoint, casId);
                return { convId: casId, endpoint: activeEndpoint, effectiveModel: effModel, aborted: true };
            }
            log(`[client-ls] StartCascade 会话已建立: id=${casId}, model=${effModel}`);
            return {
                convId: casId,
                endpoint: activeEndpoint,
                effectiveModel: effModel,
                usedStartCascade: true,
            };
        }
        catch (caught) {
            if (isPermissionFailure(caught))
                throw caught;
            const casErr = caught;
            if (turnState?.aborted) {
                if (casId) {
                    await sendCancelBestEffort(activeEndpoint, casId);
                }
                const effModel = resolvedCascadeCfg?.resolvedModelId || targetModel || requestedModel || 'flash';
                return {
                    convId: casId || '',
                    endpoint: activeEndpoint,
                    effectiveModel: effModel,
                    aborted: true,
                };
            }
            if (sending && uncertainSubmission(activeEndpoint, caught))
                throw caught;
            if (casId) {
                try {
                    unregisterSandboxFn(stateDir, casId);
                }
                catch (cause) {
                    fallbackChannel.publish('v5.client-session:fallback:createClientConversationWithFallback.unregisterSandboxFn', cause);
                }
                void callClientLsRpc(activeEndpoint, 'exa.language_server_pb.LanguageServerService/DeleteCascadeTrajectory', { cascadeId: casId }, 3000, fetchImpl).catch((cause) => fallbackChannel.publish('v5.client-session-conversation:fallback:startCascade.callClientLsRpc', cause));
            }
            const casErrStr = String(casErr?.message || casErr);
            const casBrief = casErrStr.length > 360 ? `${casErrStr.slice(0, 120)} ... ${casErrStr.slice(-240)}` : casErrStr;
            diagNotes.push(`StartCascade(${srcEnum}) 失败: ${casBrief}`);
        }
    }
    throw new Error(`客户端内置引擎创建会话失败 (ls=${activeEndpoint.address}, ver=${activeEndpoint.lsVersion || 'unknown'}, src=${activeEndpoint.source || 'unknown'})：${diagNotes.join('；')}`);
}
export function createConversationStarter(deps) {
    const { discoverClientLanguageServer, rememberDiscoveredModels } = deps;
    return async function createClientConversationWithFallback(options) {
        const context = prepareBootstrap(deps, options);
        const { turnState, title, effectiveTags, firstTurnText, tryCreateConv, sendCancelBestEffort, diagNotes, fetchImpl, homeDir, requestedModel, knownModels, } = context;
        let { activeEndpoint, targetModel } = context;
        for (let attempt = 0; attempt < 2 && !UNSUPPORTED_CONV_SERVICE_ADDRS.has(activeEndpoint.address); attempt += 1) {
            if (turnState?.aborted) {
                return {
                    convId: '',
                    endpoint: activeEndpoint,
                    effectiveModel: targetModel || 'flash',
                    aborted: true,
                };
            }
            try {
                const reqBody = {
                    title,
                    ...(targetModel ? { model: targetModel } : {}),
                    tags: effectiveTags,
                    prompt: [{ text: firstTurnText }],
                };
                const { created, id } = await tryCreateConv(activeEndpoint, reqBody);
                if (id) {
                    if (turnState?.aborted) {
                        await sendCancelBestEffort(activeEndpoint, id);
                        return {
                            convId: id,
                            endpoint: activeEndpoint,
                            effectiveModel: targetModel || 'flash',
                            aborted: true,
                        };
                    }
                    return {
                        convId: id,
                        endpoint: activeEndpoint,
                        effectiveModel: targetModel || 'flash',
                        usedStartCascade: false,
                    };
                }
                if (activeEndpoint.source === 'explicit-host')
                    throw Error('CreateConversation 响应缺少会话 ID，提交状态未知，已停止重发');
                const keys = created && typeof created === 'object' ? Object.keys(created).join(',') || '<empty>' : typeof created;
                diagNotes.push(`CreateConversation HTTP 200 但无 ID (keys=${keys})`);
                if (attempt === 0) {
                    const refreshed = await discoverClientLanguageServer({ force: true, fetchImpl, homeDir });
                    if (turnState?.aborted) {
                        return {
                            convId: '',
                            endpoint: activeEndpoint,
                            effectiveModel: targetModel || 'flash',
                            aborted: true,
                        };
                    }
                    if (refreshed && refreshed.address !== activeEndpoint.address) {
                        activeEndpoint = refreshed;
                        continue;
                    }
                }
                break;
            }
            catch (caught) {
                if (isPermissionFailure(caught) || uncertainSubmission(activeEndpoint, caught))
                    throw caught;
                const err = caught;
                if (isUnsupportedConvServiceError(err)) {
                    UNSUPPORTED_CONV_SERVICE_ADDRS.add(activeEndpoint.address);
                    break;
                }
                const msg = String(err?.message || '');
                const discoveredIds = parseAvailableModelsFromError(msg);
                rememberDiscoveredModels(activeEndpoint, discoveredIds);
                const isProtoUnmarshalErr = /unmarshal message|proto:\s*syntax error|invalid escape code|invalid utf-?8/i.test(msg);
                if (!isProtoUnmarshalErr && attempt === 0 && (err?.status === 400 || /unknown model|invalid_argument/i.test(msg))) {
                    let nextCandidate = '';
                    if (discoveredIds.length > 0) {
                        const resolvedFromErr = resolveCompatibleClientLsModel(requestedModel, discoveredIds);
                        nextCandidate =
                            resolvedFromErr && resolvedFromErr !== targetModel ? resolvedFromErr : discoveredIds.find((id) => id !== targetModel) || '';
                    }
                    else {
                        const otherKnown = knownModels.filter((id) => id !== targetModel && !/orchestrator/i.test(id));
                        nextCandidate = otherKnown.length > 0 ? otherKnown[0] : '';
                    }
                    targetModel = nextCandidate;
                    diagNotes.push(`模型 "${requestedModel}" 不被当前客户端支持，自动切换为 "${targetModel || 'default'}"`);
                    continue;
                }
                const msgBrief = msg.length > 360 ? `${msg.slice(0, 120)} ... ${msg.slice(-240)}` : msg;
                diagNotes.push(`CreateConversation 失败 (${err?.status || 'err'}): ${msgBrief}`);
                break;
            }
        }
        return startCascade(deps, { ...context, activeEndpoint, targetModel });
    };
}
