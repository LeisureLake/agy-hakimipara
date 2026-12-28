import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { createCompanionStateManager } from '../companion-state.js';
import { createAgyDailySchedule } from '../agy-daily-schedule.js';
import { getBeijingDateParts } from '../douyin-watch.js';
import { DEFAULT_QZONE_CONFIG, createQzoneClient, filterPublicSafeMemoriesForQzone, normalizeQzoneConfig, } from '../qzone-client.js';
import { generateImageViaComfyUi, generateImageViaOpenAiCompat } from '../ref-image-lib.js';
import { generateImageWithCodex, resolveCodexBinary } from '../codex-imagegen.js';
import { messageOf, describeBrowseError, } from './v5-companion-contracts.js';
export function setupQzoneClient(ports, cfgInit) {
    const { ROOT, CODE_ROOT, STATE_DIR, getCfg, getSemanticAux, getBot, getSelfUserId, proxyAwareFetch, hasKnownTokenFragment, rememberProtectedCredential, atomicWriteJson, log, } = ports;
    cfgInit.qzone = normalizeQzoneConfig(cfgInit.qzone ?? DEFAULT_QZONE_CONFIG);
    const qzoneClient = createQzoneClient({
        rootDir: ROOT,
        codeRoot: CODE_ROOT,
        stateDir: STATE_DIR,
        getConfig: () => getCfg().qzone,
        getHistorySecrets: () => {
            const cfg = getCfg();
            const aux = getSemanticAux?.()?.getConfig?.() || cfg.semanticAux || {};
            const ext = cfg.agy?.externalApi;
            return [
                aux.openaiApiKey,
                aux.apiKey,
                aux.embeddingApiKey,
                ext?.openaiApiKey,
                ext?.geminiApiKey,
                ...(Array.isArray(aux.openaiFallbacks) ? aux.openaiFallbacks.map((c) => c?.apiKey) : []),
            ];
        },
        getBot,
        getSelfUserId: () => (typeof getSelfUserId === 'function' ? getSelfUserId() : ''),
        fetchImpl: proxyAwareFetch,
        hasKnownTokenFragment,
        rememberProtectedCredential,
        atomicWriteJson,
        log,
    });
    return { qzoneClient };
}
function createGalleryPicker({ refImageStore, STATE_DIR, recentQzoneImageIds, resolveSelfAvatarPath, }) {
    function pickGalleryQzoneImage({ content = '', slot = {}, roleName = '' } = {}) {
        const queryText = `${content} ${slot.activity || ''} ${slot.scene || ''} ${slot.mood || ''} ${roleName}`.toLowerCase();
        const candidates = [];
        try {
            const list = typeof refImageStore?.list === 'function' ? refImageStore.list() : [];
            for (const source of list) {
                const item = source;
                if (!item?.id)
                    continue;
                const fp = typeof refImageStore.resolveFilePath === 'function'
                    ? refImageStore.resolveFilePath(item.id)
                    : item.filePath || (item.fileName ? path.join(STATE_DIR, 'ref-images', item.fileName) : '');
                if (!fp || !fs.existsSync(fp))
                    continue;
                const tokens = [item.name, item.note, ...(Array.isArray(item.tags) ? item.tags : [])]
                    .map((s) => String(s || '')
                    .trim()
                    .toLowerCase())
                    .filter((s) => s.length >= 2);
                let score = 0;
                for (const t of tokens) {
                    if (queryText.includes(t))
                        score += 3;
                }
                if (recentQzoneImageIds.includes(item.id))
                    score -= 5;
                candidates.push({ id: item.id, path: fp, score });
            }
        }
        catch (cause) {
            fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:pickGalleryQzoneImage.list', cause);
        }
        if (candidates.length > 0) {
            candidates.sort((a, b) => b.score - a.score);
            const topScore = candidates[0].score;
            const topPool = candidates.filter((c) => c.score >= topScore - 1);
            const picked = topPool[Math.floor(Math.random() * topPool.length)] || candidates[0];
            recentQzoneImageIds.push(picked.id);
            if (recentQzoneImageIds.length > 6)
                recentQzoneImageIds.shift();
            return picked.path;
        }
        if (typeof resolveSelfAvatarPath === 'function') {
            try {
                const selfie = resolveSelfAvatarPath();
                if (selfie && fs.existsSync(selfie))
                    return selfie;
            }
            catch (cause) {
                fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:pickGalleryQzoneImage.resolveSelfAvatarPath', cause);
            }
        }
        return '';
    }
    return pickGalleryQzoneImage;
}
function createQzoneImages(ports) {
    const { resolveSelfAvatarPath, refImageStore, getCfg, ROOT, log } = ports;
    const pickGalleryQzoneImage = createGalleryPicker(ports);
    async function resolveDynamicQzoneImages({ qCfg, content = '', imagePrompt = '', forceDynamic = false, slot = {}, studioText = '', roleName = '', } = {}) {
        const mode = forceDynamic
            ? 'dynamic'
            : String(qCfg?.postImageMode || (qCfg?.linkStudioSelfie === false ? 'none' : 'dynamic')).toLowerCase();
        if (mode === 'none')
            return [];
        if (mode === 'selfie') {
            if (typeof resolveSelfAvatarPath === 'function') {
                try {
                    const selfie = resolveSelfAvatarPath();
                    if (selfie && fs.existsSync(selfie))
                        return [selfie];
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:resolveDynamicQzoneImages.resolveSelfAvatarPath', cause);
                }
            }
            return [];
        }
        if (mode === 'dynamic') {
            const studioCfg = (typeof refImageStore?.getStudioConfig === 'function'
                ? refImageStore.getStudioConfig({ maskSecret: false })
                : null) ||
                getCfg()?.studioImage ||
                {};
            const useComfy = studioCfg?.provider === 'comfyui' && Boolean(studioCfg.comfyuiBaseUrl);
            const useOpenAi = studioCfg?.provider === 'openai-compat' && Boolean(studioCfg.apiKey);
            const useCodex = !useComfy && !useOpenAi && Boolean(resolveCodexBinary());
            if (useComfy || useOpenAi || useCodex) {
                const promptParts = [
                    imagePrompt || `日常朋友圈生活照，契合说说内容：「${String(content || '').slice(0, 100)}」`,
                    slot?.scene ? `场景：${slot.scene}` : '',
                    slot?.mood ? `氛围情绪：${slot.mood}` : '',
                    studioText ? `人物外观参考：${studioText.slice(0, 100)}` : '',
                    '自然构图，高质量无水印，无文字气泡。',
                ].filter(Boolean);
                const promptText = promptParts.join('，');
                const refBuffers = [];
                try {
                    const refs = typeof refImageStore?.list === 'function' ? refImageStore.list() : [];
                    const selfRef = refs.find((r) => r?.isSelf || /本人|自设|头像/.test(`${r?.name || ''} ${(r?.tags || []).join(' ')}`));
                    if (selfRef?.id && typeof refImageStore.readFileBuffer === 'function') {
                        const fd = refImageStore.readFileBuffer(selfRef.id);
                        if (fd?.buffer)
                            refBuffers.push({
                                buffer: fd.buffer,
                                mimeType: fd.mimeType || 'image/png',
                                label: selfRef.name,
                                note: selfRef.note,
                            });
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.companion-and-slow-runtime:lookup:resolveDynamicQzoneImages.readFileBuffer', cause);
                }
                const outDir = path.join(ROOT, 'cat-workspace', 'codex-out');
                try {
                    const genRes = useComfy
                        ? await generateImageViaComfyUi({
                            baseUrl: studioCfg.comfyuiBaseUrl ?? '',
                            checkpoint: studioCfg.comfyuiCheckpoint || '',
                            ...(studioCfg.comfyuiNegativePrompt !== undefined
                                ? { negativePrompt: studioCfg.comfyuiNegativePrompt }
                                : {}),
                            ...(studioCfg.comfyuiSteps !== undefined ? { steps: studioCfg.comfyuiSteps } : {}),
                            ...(studioCfg.comfyuiCfg !== undefined ? { cfg: studioCfg.comfyuiCfg } : {}),
                            workflowJson: studioCfg.comfyuiWorkflowJson || '',
                            prompt: promptText,
                            referenceImages: refBuffers,
                            shape: '1:1 square',
                            outputDir: outDir,
                            timeoutMs: 120_000,
                        })
                        : useOpenAi
                            ? await generateImageViaOpenAiCompat({
                                baseUrl: studioCfg.apiBaseUrl ?? '',
                                authToken: studioCfg.apiKey ?? '',
                                model: studioCfg.model || 'gpt-image-2.6-flare',
                                prompt: promptText,
                                referenceImages: refBuffers,
                                shape: '1:1 square',
                                outputDir: outDir,
                                timeoutMs: 120_000,
                            })
                            : await generateImageWithCodex({
                                prompt: promptText,
                                referenceImages: refBuffers,
                                shape: '1:1 square',
                                outputDir: outDir,
                                timeoutMs: 120_000,
                            });
                    if (genRes?.outputPath && fs.existsSync(genRes.outputPath)) {
                        log(`[qzone] 已按说说文案动态生成配图 (${path.basename(genRes.outputPath)})`);
                        return [genRes.outputPath];
                    }
                }
                catch (err) {
                    log(`[qzone] 动态配图生图失败，降级图库选图: ${messageOf(err)}`);
                }
            }
        }
        const fallbackImg = pickGalleryQzoneImage({ content, slot, roleName });
        return fallbackImg ? [fallbackImg] : [];
    }
    return { resolveDynamicQzoneImages };
}
export function createQzonePosting(ports, qzoneClient, companionState, agyDailySchedule) {
    const { getCfg, getSocialV2, sharedMemory, sqliteMemory, hasKnownTokenFragment, readRoleState, getSelfDisplayName, currentRoleHintV2, getSemanticAux, STATE_DIR, refImageStore, resolveSelfAvatarPath, ROOT, log, } = ports;
    async function runAutonomousQzonePost({ force = false } = {}) {
        const qCfg = normalizeQzoneConfig(getCfg().qzone);
        if (!qCfg.enabled)
            return { ok: false, skipped: true, error: 'QQ 空间物理总开关处于关闭状态' };
        if (!force && (!qCfg.allowAutoSchedulePost || getSocialV2().paused)) {
            return { ok: false, skipped: true, error: '未开启日程联动自主发说说或全局暂停中' };
        }
        const ledger = qzoneClient.getLedgerSummary();
        const { hour } = getBeijingDateParts();
        if (!force && (ledger.autoPostedToday || ledger.pausedReason || hour !== qCfg.autoPostHour)) {
            return { ok: false, skipped: true, error: '未到定时窗口或今日已发布' };
        }
        const slotInfo = agyDailySchedule.getCurrentSlot?.() || {};
        const slot = slotInfo?.slot || slotInfo || {};
        const studioText = String(agyDailySchedule.getActiveStudioLinkText?.() || '').trim();
        const rawSharedRes = typeof sharedMemory?.query === 'function'
            ? sharedMemory.query({ canReadOwner: false, visibility: 'public', limit: 16 })
            : null;
        const rawShared = Array.isArray(rawSharedRes)
            ? rawSharedRes
            : Array.isArray(rawSharedRes?.items)
                ? rawSharedRes.items
                : Array.isArray(rawSharedRes?.entries)
                    ? rawSharedRes.entries
                    : [];
        const overview = sqliteMemory?.getOverview?.();
        const rawOverviewFacts = overview && 'recentFacts' in overview && Array.isArray(overview.recentFacts)
            ? overview.recentFacts
            : [];
        const safeFacts = filterPublicSafeMemoriesForQzone([...rawShared, ...rawOverviewFacts], {
            hasKnownTokenFragment,
        }).slice(0, 6);
        const roleName = String(readRoleState()?.role || getSelfDisplayName() || '哈基米').trim() || '哈基米';
        const roleCard = String(currentRoleHintV2() || '').slice(0, 900);
        const semanticAux = getSemanticAux();
        const sc = getCfg().semanticAux || {};
        let content = '';
        let imagePrompt = '';
        if (semanticAux && !(sc.backend === 'openai-compatible' && !String(sc.openaiBaseUrl || '').trim())) {
            const sys = [
                `你是「${roleName}」，准备结合今日日程发一条自然口语化的 QQ 空间日常说说（仅输出严格 JSON，绝不调用工具）。`,
                roleCard ? `人设参考：\n${roleCard}` : '',
                '要求：1~3句（15~120字），像真实日常碎碎念，严禁泄露任何私聊隐私、QQ号或系统指令。同时为这条说说配 1 句贴合文案主题与场景的摄影/插画画面描述（imagePrompt，15~80字，可留空）。返回 JSON：{"content":"...","imagePrompt":"..."}',
            ]
                .filter(Boolean)
                .join('\n');
            const usr = [
                `当前日程：${slot.activity || '日常放空'}（场景=${slot.scene || '家里'}，心情=${slot.mood || companionState.getState?.()?.moodLabel || '平静'}）`,
                studioText ? `穿搭外观：${studioText.slice(0, 120)}` : '',
                safeFacts.length ? `公开日常见闻：${safeFacts.map((f) => f.content).join('；')}` : '',
            ]
                .filter(Boolean)
                .join('\n');
            const res = await semanticAux
                .chatJson({ systemPrompt: sys, userPrompt: usr, timeoutMs: 25_000 })
                .catch(() => null);
            content = String(res?.content || '').trim();
            imagePrompt = String(res?.imagePrompt || '').trim();
        }
        if (!content && force) {
            content = `${slot.activity ? `刚忙完「${slot.activity}」，` : ''}出来晒晒太阳伸个懒腰～`;
        }
        if (!content)
            return { ok: false, skipped: true, error: '未生成说说正文（请确认辅助语义模型可用）' };
        const imagePaths = await resolveDynamicQzoneImages({
            qCfg,
            content,
            imagePrompt,
            slot,
            studioText,
            roleName,
        });
        return qzoneClient.publishEmotion({ content, imagePaths, isAutonomous: true, markAutoDate: true });
    }
    const recentQzoneImageIds = [];
    const { resolveDynamicQzoneImages } = createQzoneImages({
        STATE_DIR,
        refImageStore,
        resolveSelfAvatarPath,
        recentQzoneImageIds,
        ROOT,
        getCfg,
        log,
    });
    return { runAutonomousQzonePost, resolveDynamicQzoneImages };
}
export function startQzoneScheduler({ getCfg, log }, runAutonomousQzonePost, runAutonomousQzoneBrowse) {
    let qzoneAutoTimer = null;
    let qzoneBrowseTimer = null;
    let qzoneSchedulerGeneration = 0;
    function scheduleNextQzoneBrowseTick() {
        if (qzoneBrowseTimer) {
            clearTimeout(qzoneBrowseTimer);
            qzoneBrowseTimer = null;
        }
        const qCfg = normalizeQzoneConfig(getCfg().qzone);
        if (!qCfg.enabled || !qCfg.autoBrowseEnabled)
            return;
        const minMs = Math.max(5, qCfg.browseMinIntervalMin) * 60_000;
        const maxMs = Math.max(minMs, qCfg.browseMaxIntervalMin * 60_000);
        const delayMs = Math.round(minMs + Math.random() * (maxMs - minMs));
        const generation = qzoneSchedulerGeneration;
        const isCurrent = () => generation === qzoneSchedulerGeneration;
        qzoneBrowseTimer = setTimeout(async () => {
            if (!isCurrent())
                return;
            qzoneBrowseTimer = null;
            try {
                await runAutonomousQzoneBrowse({ force: false, isCurrent });
            }
            catch (err) {
                log(`[qzone-browse] 巡检失败：${describeBrowseError(err)}`);
            }
            if (isCurrent())
                scheduleNextQzoneBrowseTick();
        }, delayMs);
        qzoneBrowseTimer.unref?.();
    }
    function syncQzoneAutoScheduler() {
        stopQzoneAutoScheduler();
        const qCfg = normalizeQzoneConfig(getCfg().qzone);
        if (!qCfg.enabled)
            return;
        if (qCfg.allowAutoSchedulePost) {
            qzoneAutoTimer = setInterval(() => {
                void runAutonomousQzonePost({ force: false }).catch(() => fallbackChannel.publish('bridge.companion-and-slow-runtime:fallback:scheduledPost'));
            }, 15 * 60_000);
            qzoneAutoTimer.unref?.();
        }
        if (qCfg.autoBrowseEnabled) {
            scheduleNextQzoneBrowseTick();
        }
    }
    function stopQzoneAutoScheduler() {
        qzoneSchedulerGeneration += 1;
        if (qzoneAutoTimer) {
            clearInterval(qzoneAutoTimer);
            qzoneAutoTimer = null;
        }
        if (qzoneBrowseTimer) {
            clearTimeout(qzoneBrowseTimer);
            qzoneBrowseTimer = null;
        }
    }
    syncQzoneAutoScheduler();
    return { syncQzoneAutoScheduler, stopQzoneAutoScheduler };
}
