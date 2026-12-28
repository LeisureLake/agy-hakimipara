import { SENSITIVE_RE } from '../sensitive.js';
import { buildSlangContext, createSlangEntry, mergeEvidence, normalizeSlangScope, SLANG_STATUS } from '../slang-learner.js';
import { HIGH_RISK_SLANG_RE } from '../slang-packs.js';
import {} from '../v5/inspect-contracts.js';
export async function getSocialV2SlangQuery({ ctx, req, url, sendJson }) {
    const rawKey = String(url.searchParams.get('key') ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    const q = String(url.searchParams.get('q') ?? '')
        .trim()
        .toLowerCase();
    const rawLimit = Number(url.searchParams.get('limit'));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.round(rawLimit)) : 200;
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('slangQuery')) {
        sendJson({ ok: false, error: '工具未启用：qq_slang_query' }, 403);
        return true;
    }
    const rawList = ctx.confirmedSlangListV2(key, { query: q, limit });
    const list = rawList.filter((e) => {
        if (!q)
            return true;
        const c = String(e?.content ?? '').toLowerCase();
        return (c.includes(q) ||
            (c.length >= 2 && q.includes(c)) ||
            String(e?.meaning ?? '')
                .toLowerCase()
                .includes(q) ||
            String(e?.usage ?? '')
                .toLowerCase()
                .includes(q) ||
            String(e?.example ?? '')
                .toLowerCase()
                .includes(q));
    });
    sendJson({
        ok: true,
        key,
        total: list.length,
        entries: list,
        block: buildSlangContext(list, Math.max(1, list.length), key, { disableRotation: true }),
    });
    return true;
}
function validateSlangProposal({ ctx, req, sendJson }, body) {
    const rawKey = String(body.key ?? '').trim();
    const key = typeof ctx.canonicalV2Key === 'function' ? ctx.canonicalV2Key(rawKey) || rawKey : rawKey;
    const content = ctx.redactKnownTokensOnly(String(body.content ?? '')).trim();
    const context = ctx.redactKnownTokensOnly(String(body.context ?? '')).trim();
    const meaning = ctx
        .redactKnownTokensOnly(String(body.meaning ?? ''))
        .trim()
        .slice(0, 260);
    const usage = ctx
        .redactKnownTokensOnly(String(body.usage ?? ''))
        .trim()
        .slice(0, 140);
    const example = ctx
        .redactKnownTokensOnly(String(body.example ?? ''))
        .trim()
        .slice(0, 160);
    if (!key) {
        sendJson({ ok: false, error: 'key 不能为空' }, 400);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.agentTokenOk(key, req.headers['x-agent-token'])) {
        sendJson({ ok: false, error: 'agent token 无效' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2SessionAllowed(key)) {
        sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
        return true;
    }
    if (req.headers['x-agent-token'] && !ctx.v2ToolEnabled('slangSubmit')) {
        sendJson({ ok: false, error: '工具未启用：qq_slang_submit' }, 403);
        return true;
    }
    if (ctx.cfg.slang?.enabled === false) {
        sendJson({ ok: false, error: '黑话学习已关闭（slang.enabled=false）' }, 403);
        return true;
    }
    if (!content) {
        sendJson({ ok: false, error: 'content 不能为空' }, 400);
        return true;
    }
    if (content.length > 50) {
        sendJson({ ok: false, error: '黑话词条过长（最多 50 字）' }, 400);
        return true;
    }
    if (!ctx.allowSlangSubmit(key)) {
        sendJson({ ok: false, error: '黑话提交过于频繁，请稍后再试' }, 429);
        return true;
    }
    const scope = ctx.canonicalV2Key(key);
    if (!scope) {
        sendJson({ ok: false, error: 'key 格式无效' }, 400);
        return true;
    }
    const combinedText = `${content}\n${meaning}\n${usage}\n${example}`;
    const canAutoConfirmDirect = Boolean(ctx.cfg.slang?.autoConfirm === true && meaning && !SENSITIVE_RE.test(combinedText) && !HIGH_RISK_SLANG_RE.test(`${content}\n${meaning}`));
    return { content, scope, context, key, meaning, usage, example, canAutoConfirmDirect };
}
export async function postSocialV2SlangSubmit(call) {
    const { ctx, readBody, sendJson } = call;
    const prepared = validateSlangProposal(call, await readBody());
    if (prepared === true)
        return true;
    const { content, scope, context, key, meaning, usage, example, canAutoConfirmDirect } = prepared;
    const existing = ctx.slangEntries.find((e) => e.content === content && normalizeSlangScope(e.scope) === scope);
    if (existing) {
        if (existing.status === SLANG_STATUS.CONFIRMED) {
            sendJson({
                ok: true,
                duplicate: true,
                status: 'confirmed',
                entry: ctx.publicSlangEntry(existing),
            });
            return true;
        }
        if (existing.status === SLANG_STATUS.REJECTED) {
            sendJson({ ok: false, error: '该词已被管理员拒绝，如需重新收录请联系管理员' }, 403);
            return true;
        }
        // candidate：累计出现次数并追加语境证据
        existing.count = (Number(existing.count) || 0) + 1;
        if (context) {
            existing.evidence = mergeEvidence(existing.evidence, [{ key, sender: 'AI提交', text: context.slice(0, 200), time: Date.now() }]);
        }
        if (meaning && !existing.meaning)
            existing.meaning = meaning;
        if (usage && !existing.usage)
            existing.usage = usage;
        if (example && !existing.example)
            existing.example = example;
        if (canAutoConfirmDirect) {
            existing.meaning = meaning;
            existing.status = SLANG_STATUS.CONFIRMED;
        }
        existing.updatedAt = new Date().toISOString();
        ctx.saveSlangStore();
        if (existing.status === SLANG_STATUS.CONFIRMED) {
            ctx.log(`[reserved2] AI 提交黑话「${content}」(${key}) 已自动免审转正入库`);
            sendJson({
                ok: true,
                duplicate: true,
                autoConfirmed: true,
                status: 'confirmed',
                entry: ctx.publicSlangEntry(existing),
            });
            return true;
        }
        {
            const thresholds = Array.isArray(ctx.cfg.slang?.inferenceThresholds)
                ? ctx.cfg.slang.inferenceThresholds.map(Number).filter(Boolean)
                : [2, 4, 8];
            const hitThreshold = ctx.cfg.slang?.autoConfirm === true || thresholds.includes(existing.count);
            if (hitThreshold && existing.count > (Number(existing.lastInferenceCount) || 0)) {
                ctx.maybeQueueSlangResearch([existing]);
            }
        }
        ctx.log(`[reserved2] AI 再次提交黑话候选「${content}」(${key})，累计 ${existing.count} 次`);
        sendJson({
            ok: true,
            duplicate: true,
            status: 'candidate',
            entry: ctx.publicSlangEntry(existing),
        });
        return true;
    }
    const entry = createSlangEntry({
        content,
        meaning,
        usage,
        example,
        source: 'ai',
        status: canAutoConfirmDirect ? SLANG_STATUS.CONFIRMED : SLANG_STATUS.CANDIDATE,
        // 归属到提交它的那个会话：黑话的含义/语境来自该群聊天记录，不该注入别的会话。
        scope,
        evidence: context ? [{ key, sender: 'AI提交', text: context.slice(0, 200), time: Date.now() }] : [],
    });
    ctx.slangEntries.push(entry);
    ctx.saveSlangStore();
    if (entry.status !== SLANG_STATUS.CONFIRMED) {
        ctx.maybeQueueSlangResearch([entry]);
    }
    ctx.log(`[reserved2] AI 提交黑话${entry.status === SLANG_STATUS.CONFIRMED ? '并免审自动转正' : '候选'}「${content}」(${key})`);
    ctx.appendActivity(`${key} [reserved2] AI 提交黑话${entry.status === SLANG_STATUS.CONFIRMED ? '（免审入库）' : '候选'}：${content}${context ? '（附语境）' : ''}`);
    sendJson({
        ok: true,
        autoConfirmed: entry.status === SLANG_STATUS.CONFIRMED,
        status: entry.status,
        entry: ctx.publicSlangEntry(entry),
    });
    return true;
}
