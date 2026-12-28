/**
 * 长期记忆视图纯格式化、作用域解析与画像归并辅助函数 (public/views/memory-formatters.js)
 *
 * 从 public/views/memory.js 拆分出来，保持全部全局函数名不变以兼容现有调用与 VM 测试。
 */
function resolveAffectionStageUi(rawScore) {
    const s = Math.min(100, Math.max(-20, Math.round((Number(rawScore) || 0) * 10) / 10));
    if (s < 0)
        return AFF_UI_STAGES[0];
    if (s < 20)
        return AFF_UI_STAGES[1];
    if (s < 40)
        return AFF_UI_STAGES[2];
    if (s < 60)
        return AFF_UI_STAGES[3];
    if (s < 80)
        return AFF_UI_STAGES[4];
    return AFF_UI_STAGES[5];
}
function computeAffBarPctUi(rawScore) {
    const s = Math.min(100, Math.max(-20, Number(rawScore) || 0));
    return Math.min(100, Math.max(0, Math.round(((s + 20) / 120) * 1000) / 10));
}
function renderAffectionBadgeHtml(rawScore, locked = false, showScore = true) {
    const s = Math.min(100, Math.max(-20, Math.round((Number(rawScore) || 0) * 10) / 10));
    const st = resolveAffectionStageUi(s);
    const lockStr = locked ? ' 🔒' : '';
    const scoreStr = showScore ? ` ${s}` : '';
    return `<span style="display:inline-flex;align-items:center;gap:3px;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;flex-shrink:0;line-height:1.35;background:${st.color}20;color:${st.color};border:1px solid ${st.color}48">${st.icon} ${esc(st.label)}${esc(scoreStr)}${lockStr}</span>`;
}
// 白名单使用会话键，画像与好感度接口使用 group_id。只接受已知键格式。
function normalizeMemGroupId(value) {
    const s = String(value ?? '')
        .trim()
        .toLowerCase();
    const match = /^(?:(qq|wechat):)?(?:group:)?(\d+)$/.exec(s) || /^(?:(qq|wechat):)?(private)(?::[^:\s]+)?$/.exec(s);
    return match ? (match[1] === 'wechat' ? 'wechat:' : '') + match[2] : '';
}
function isMemWechat(p) {
    const gid = String(p?.groupId || p?.scope || '').trim();
    return gid ? /^wechat:/i.test(gid) : p?.platform === 'wechat';
}
const isMemPrivate = (gid) => normalizeMemGroupId(gid).endsWith('private');
function memAvatarUid(uid, profile) {
    const qq = String(profile?.linkedIdentity?.qq ?? '').trim();
    if (/^\d{5,12}$/.test(qq))
        return qq;
    return isMemWechat(profile) ? '' : String(uid ?? '').trim();
}
function cleanDisplayName(s) {
    return String(s || '')
        .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFFD]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}
function cleanRealNick(s) {
    const c = cleanDisplayName(s);
    return c === '私聊' ? '' : c;
}
function memDisplayTitle(p) {
    return (cleanDisplayName(p?.remark) ||
        cleanRealNick(p?.nickname) ||
        cleanRealNick(p?.qqNickname) ||
        String(p?.userId || '').trim());
}
function memScopeKey(p) {
    const gid = normalizeMemGroupId(p?.groupId) || String(p?.groupId || '');
    if (gid === 'wechat:private')
        return `wechat:private:${p.userId}`;
    if (gid === 'private')
        return `private:${p.userId}`;
    if (gid.toLowerCase().startsWith('wechat:'))
        return `wechat:group:${gid.slice('wechat:'.length)}`;
    return `group:${gid}`;
}
function memScopeLabel(p, names = typeof memUiState !== 'undefined' ? memUiState.overview?.groupNames : undefined) {
    if (p?._mergedScopeLabel)
        return p._mergedScopeLabel;
    return formatMemScopeOption(normalizeMemGroupId(p?.groupId), names, p?.groupName || p?.name);
}
function memScopeSummary(rows, names) {
    const scopes = [...new Map(rows.map((p) => [normalizeMemGroupId(p.groupId), p])).values()];
    if (scopes.length < 2)
        return '';
    const privates = scopes.filter((p) => isMemPrivate(p.groupId));
    const groups = scopes.filter((p) => !isMemPrivate(p.groupId));
    const labels = privates.map((p) => memScopeLabel(p, names));
    if (groups.length === 1)
        labels.push(memScopeLabel(groups[0], names));
    if (groups.length > 1) {
        const wc = groups.filter(isMemWechat).length;
        if (wc < groups.length)
            labels.push(`${groups.length - wc} 个 QQ 群`);
        if (wc)
            labels.push(`${wc} 个微信群`);
    }
    return labels.join(' + ');
}
function formatMemTime(ms) {
    const n = Number(ms) || 0;
    if (!n)
        return '未知';
    try {
        return new Date(n).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        });
    }
    catch {
        return '未知';
    }
}
function profileKey(p) {
    return `${String(p?.groupId || '')}:${String(p?.userId || '')}`;
}
function mergeProfilesByUser(rows, preferPrivate = false) {
    const groupsMap = new Map();
    for (const p of rows) {
        const rawUid = String(p?.userId || '').trim();
        const isWc = isMemWechat(p);
        const lnk = p?.linkedIdentity;
        const uidKey = lnk?.qq && lnk.wechat
            ? `link:${lnk.qq}:${lnk.wechat}`
            : rawUid
                ? `${isWc ? 'wc' : 'qq'}:${rawUid}`
                : profileKey(p);
        if (!groupsMap.has(uidKey))
            groupsMap.set(uidKey, []);
        groupsMap.get(uidKey).push(p);
    }
    const merged = [];
    for (const arr of groupsMap.values()) {
        if (arr.length === 1) {
            merged.push(arr[0]);
            continue;
        }
        const primary = [...arr].sort((a, b) => {
            const aPriv = isMemPrivate(a.groupId) ? 1 : 0;
            const bPriv = isMemPrivate(b.groupId) ? 1 : 0;
            if (aPriv !== bPriv)
                return preferPrivate ? bPriv - aPriv : aPriv - bPriv;
            const aHasSum = String(a.summary || '').trim() ? 1 : 0;
            const bHasSum = String(b.summary || '').trim() ? 1 : 0;
            if (aHasSum !== bHasSum)
                return bHasSum - aHasSum;
            return (Number(b.msgCount) || 0) - (Number(a.msgCount) || 0);
        })[0];
        const samePlatformArr = arr.filter((x) => isMemWechat(x) === isMemWechat(primary));
        const privItem = samePlatformArr.find((x) => isMemPrivate(x.groupId)) || null;
        const pickFirst = (fn) => samePlatformArr.map(fn).find(Boolean) || '';
        merged.push({
            ...primary,
            nickname: cleanRealNick(primary.nickname) ||
                pickFirst((x) => cleanRealNick(x.nickname)) ||
                pickFirst((x) => cleanRealNick(x.qqNickname)) ||
                primary.userId,
            qqNickname: pickFirst((x) => cleanRealNick(x.qqNickname)) || primary.qqNickname || '',
            remark: pickFirst((x) => cleanDisplayName(x.remark)) || '',
            summary: String(primary.summary || '').trim(),
            relation: String(primary.relation || '').trim(),
            tags: Array.isArray(primary.tags) ? [...primary.tags] : [],
            aliases: Array.isArray(primary.aliases) ? [...primary.aliases] : [],
            jokes: Array.isArray(primary.jokes) ? [...primary.jokes] : [],
            archivedJokes: Array.isArray(primary.archivedJokes) ? [...primary.archivedJokes] : [],
            dmNickname: cleanRealNick(privItem?.dmNickname) || pickFirst((x) => cleanRealNick(x.dmNickname)),
            dmRelation: String(privItem?.dmRelation || '').trim() || pickFirst((x) => String(x.dmRelation || '').trim()),
            dmSummary: String(privItem?.dmSummary || '').trim() || pickFirst((x) => String(x.dmSummary || '').trim()),
            isFriend: samePlatformArr.some((x) => x.isFriend),
            hasDm: samePlatformArr.some((x) => x.hasDm),
            factCount: arr.reduce((mx, x) => Math.max(mx, Number(x.factCount) || 0), 0),
            msgCount: arr.reduce((sum, x) => sum + (Number(x.msgCount) || 0), 0),
            interactionCount: arr.reduce((sum, x) => sum + (Number(x.interactionCount) || 0), 0),
            affinity: Number(primary.affinity) || 0,
            affinityLocked: Boolean(primary.affinityLocked),
            lastSeenAt: arr.reduce((mx, x) => Math.max(mx, Number(x.lastSeenAt) || 0), 0),
            updatedAt: arr.reduce((mx, x) => Math.max(mx, Number(x.updatedAt) || 0), 0),
            _mergedScopeLabel: memScopeSummary(arr),
            _scopes: arr.map((x) => ({
                groupId: x.groupId,
                groupName: x.groupName || '',
                isFriend: Boolean(x.isFriend),
                platform: isMemWechat(x) ? 'wechat' : 'qq',
            })),
        });
    }
    return merged;
}
function buildMemStarmapBgStars(w, h) {
    const count = Math.min(78, Math.max(44, Math.round((w * h) / 6400)));
    const stars = [];
    let seed = 0x51f15e;
    const nextRand = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 0xffffffff;
    };
    const paletteDark = ['248, 250, 252', '186, 230, 253', '233, 213, 255', '253, 230, 138', '199, 210, 254'];
    const paletteLight = ['37, 99, 235', '124, 58, 237', '2, 132, 199', '217, 119, 6', '219, 39, 119'];
    for (let i = 0; i < count; i += 1) {
        const tierRoll = nextRand();
        const depth = tierRoll < 0.54 ? 0.05 : tierRoll < 0.86 ? 0.13 : 0.24;
        const bright = tierRoll >= 0.955;
        const pIdx = Math.floor(nextRand() * paletteDark.length);
        const rgbDark = paletteDark[pIdx] || paletteDark[0];
        const rgbLight = paletteLight[pIdx] || paletteLight[0];
        const driftSpeed = (2.1 + nextRand() * 3.2) * (0.32 + depth * 1.8);
        const driftAng = -0.34 + (nextRand() - 0.5) * 0.22;
        stars.push({
            x: nextRand() * w,
            y: nextRand() * h,
            r: bright ? 1.42 + nextRand() * 0.78 : 0.72 + nextRand() * (depth > 0.12 ? 0.92 : 0.62),
            a: bright ? 0.74 + nextRand() * 0.2 : 0.24 + nextRand() * 0.44,
            depth,
            bright,
            rgb: rgbDark,
            rgbLight,
            vx: Math.cos(driftAng) * driftSpeed,
            vy: Math.sin(driftAng) * driftSpeed,
            swayAmp: 0.75 + nextRand() * 1.5,
            phase: nextRand() * Math.PI * 2,
            speed: 0.42 + nextRand() * 0.72,
        });
    }
    memStarmapState.bgStars = stars;
    memStarmapState.nebulae = [
        {
            rx: 0.22,
            ry: 0.26,
            rad: 0.48,
            freq: 0.21,
            phase: 0.4,
            c0: 'rgba(56, 189, 248, 0.15)',
            c1: 'rgba(30, 64, 175, 0.05)',
            l0: 'rgba(56, 189, 248, 0.20)',
            l1: 'rgba(99, 102, 241, 0.06)',
        },
        {
            rx: 0.78,
            ry: 0.34,
            rad: 0.52,
            freq: 0.17,
            phase: 2.3,
            c0: 'rgba(139, 92, 246, 0.18)',
            c1: 'rgba(88, 28, 135, 0.05)',
            l0: 'rgba(168, 85, 247, 0.17)',
            l1: 'rgba(139, 92, 246, 0.05)',
        },
        {
            rx: 0.48,
            ry: 0.8,
            rad: 0.44,
            freq: 0.25,
            phase: 4.2,
            c0: 'rgba(236, 72, 153, 0.10)',
            c1: 'rgba(245, 158, 11, 0.03)',
            l0: 'rgba(244, 114, 182, 0.14)',
            l1: 'rgba(251, 191, 36, 0.04)',
        },
    ];
}
function isMemStarmapAmbientEligible() {
    if (typeof window === 'undefined' || typeof window.AnimationEvent !== 'function')
        return false;
    if (typeof document !== 'undefined') {
        if (document.hidden)
            return false;
        if (document.documentElement?.classList?.contains('spring-reduced-motion'))
            return false;
    }
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return false;
    }
    if (typeof currentConsolePage === 'string' && currentConsolePage !== 'memory')
        return false;
    if (memUiState.topTab !== 'starmap')
        return false;
    const cv = document.getElementById('memStarmapCanvas');
    if (!cv || cv.offsetParent === null)
        return false;
    return true;
}
const MEM_STARMAP_METEOR_MAX = 8;
const MEM_STARMAP_METEOR_TONES_DARK = [
    '186, 230, 253',
    '233, 213, 255',
    '253, 230, 138',
    '167, 243, 208',
    '251, 207, 232',
];
const MEM_STARMAP_METEOR_TONES_LIGHT = [
    '37, 99, 235',
    '124, 58, 237',
    '217, 119, 6',
    '13, 148, 136',
    '219, 39, 119',
];
function createMemStarmapMeteor(w, h, bornAt, opts = {}) {
    const tierRoll = Number.isFinite(opts.tierRoll) ? opts.tierRoll : Math.random();
    const tier = tierRoll < 0.34 ? 'far' : tierRoll < 0.8 ? 'mid' : 'bright';
    const baseAng = Number.isFinite(opts.baseAng) ? opts.baseAng : 0.34 + Math.random() * 0.38;
    const ang = baseAng + (Math.random() - 0.5) * 0.06;
    const speed = tier === 'bright'
        ? 360 + Math.random() * 165
        : tier === 'mid'
            ? 290 + Math.random() * 145
            : 215 + Math.random() * 110;
    const lifeMs = tier === 'bright'
        ? 960 + Math.random() * 440
        : tier === 'mid'
            ? 840 + Math.random() * 380
            : 720 + Math.random() * 320;
    const tailLen = tier === 'bright'
        ? 122 + Math.random() * 66
        : tier === 'mid'
            ? 80 + Math.random() * 52
            : 48 + Math.random() * 34;
    const tIdx = Number.isInteger(opts.toneIdx)
        ? opts.toneIdx % MEM_STARMAP_METEOR_TONES_DARK.length
        : Math.floor(Math.random() * MEM_STARMAP_METEOR_TONES_DARK.length);
    const x0 = Number.isFinite(opts.x0) ? opts.x0 : w * (-0.06 + Math.random() * 0.9);
    const y0 = Number.isFinite(opts.y0) ? opts.y0 : h * (-0.05 + Math.random() * 0.68);
    return {
        tier,
        bolide: tier === 'bright',
        depth: tier === 'bright' ? 0.19 : tier === 'mid' ? 0.11 : 0.045,
        widthScale: tier === 'bright' ? 1.32 : tier === 'mid' ? 1.0 : 0.72,
        alphaScale: tier === 'bright' ? 1.08 : tier === 'mid' ? 0.94 : 0.64,
        headR: tier === 'bright' ? 2.15 : tier === 'mid' ? 1.65 : 1.15,
        x0,
        y0,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        tailLen,
        bornAt,
        lifeMs,
        rgbDark: MEM_STARMAP_METEOR_TONES_DARK[tIdx],
        rgbLight: MEM_STARMAP_METEOR_TONES_LIGHT[tIdx],
    };
}
function stepMemStarmapMeteors(nowMs, w, h) {
    const map = memStarmapState;
    if (!Array.isArray(map.meteors))
        map.meteors = [];
    map.meteors = map.meteors.filter((m) => nowMs - m.bornAt <= m.lifeMs);
    if (!map.nextMeteorAt) {
        const seedAng = 0.42 + Math.random() * 0.24;
        const seedTone = Math.floor(Math.random() * MEM_STARMAP_METEOR_TONES_DARK.length);
        const primary = createMemStarmapMeteor(w, h, nowMs - 140, {
            baseAng: seedAng,
            toneIdx: seedTone,
            tierRoll: 0.58,
        });
        const companion = createMemStarmapMeteor(w, h, nowMs + 150, {
            baseAng: seedAng,
            toneIdx: (seedTone + 1) % MEM_STARMAP_METEOR_TONES_DARK.length,
            tierRoll: 0.86,
            x0: primary.x0 + w * (0.08 + Math.random() * 0.14),
            y0: primary.y0 + h * (-0.04 + Math.random() * 0.12),
        });
        map.meteors.push(primary, companion);
        map.nextMeteorAt = nowMs + 480 + Math.random() * 540;
        return;
    }
    const avail = MEM_STARMAP_METEOR_MAX - map.meteors.length;
    if (nowMs >= map.nextMeteorAt && avail > 0) {
        const burstRoll = Math.random();
        const wantCount = Math.min(avail, burstRoll < 0.14 ? 3 : burstRoll < 0.5 ? 2 : 1);
        const waveAng = 0.34 + Math.random() * 0.38;
        const baseTone = Math.floor(Math.random() * MEM_STARMAP_METEOR_TONES_DARK.length);
        const lead = createMemStarmapMeteor(w, h, nowMs, {
            baseAng: waveAng,
            toneIdx: baseTone,
        });
        map.meteors.push(lead);
        for (let i = 1; i < wantCount; i += 1) {
            const delayMs = i * (115 + Math.random() * 125);
            const offsetSign = i % 2 === 1 ? 1 : -1;
            map.meteors.push(createMemStarmapMeteor(w, h, nowMs + delayMs, {
                baseAng: waveAng,
                toneIdx: baseTone + (i % 2),
                x0: lead.x0 + offsetSign * w * (0.05 + Math.random() * 0.11),
                y0: lead.y0 + h * (-0.05 + Math.random() * 0.13),
            }));
        }
        map.nextMeteorAt = nowMs + 520 + Math.random() * 820;
    }
}
function mountMemberView(pane, view, innerHtml) {
    const { prof, titleName, platformLabel, showOrigNick, origNick, uidDisplay, scopeLabel, isPrivProf, relations, archivedFacts, recalls, audits, } = view;
    const curRenderKey = `${prof.groupId}|${prof.userId}|${memUiState.innerTab}`;
    const isSameRenderedView = pane.dataset.renderedKey === curRenderKey;
    const savedListScrolls = new Map();
    if (isSameRenderedView) {
        for (const lid of [
            'memPubFactList',
            'memJokesList',
            'memDmFactList',
            'memRelList',
            'memArchivedFactsList',
            'memArchivedJokesList',
        ]) {
            const lEl = document.getElementById(lid);
            if (lEl && lEl.scrollTop > 0)
                savedListScrolls.set(lid, lEl.scrollTop);
        }
    }
    const prevWinX = isSameRenderedView && typeof window !== 'undefined'
        ? Number(window.scrollX ?? window.pageXOffset) || 0
        : 0;
    const prevWinY = isSameRenderedView && typeof window !== 'undefined'
        ? Number(window.scrollY ?? window.pageYOffset) || 0
        : 0;
    pane.dataset.renderedKey = curRenderKey;
    pane.innerHTML = `
    <div class="mem-detail-header">
      <div class="mem-detail-ident">
        ${renderMemAvatarHtml(prof.userId, titleName, true, prof)}
        <div style="min-width:0">
          <div class="mem-detail-title-row">
            <h3>${esc(titleName)}</h3>
            ${prof.remark ? `<span class="mem-remark-badge">${platformLabel} 备注</span>` : ''}
            ${prof.isFriend ? `<span class="mem-friend-badge">${platformLabel} 好友</span>` : ''}
            <span class="mem-detail-uid">${showOrigNick ? `${platformLabel} 昵称: ${esc(origNick)} · ` : ''}${esc(uidDisplay)} · ${esc(scopeLabel)}</span>
          </div>
          <div class="meta">累计 ${prof.msgCount || 0} 消息 · 互动 ${prof.interactionCount || 0} 次 · ${renderAffectionBadgeHtml(prof.affinity, Boolean(prof.affinityLocked), true)} · 最近活跃 ${formatMemTime(prof.lastSeenAt)}</div>
        </div>
      </div>
      <div class="row" style="gap:6px">
        <button type="button" class="small primary" id="memConsolidateBtn" title="${isPrivProf ? '结合私聊对话上下文深度提炼私聊关系、专属摘要与私聊事实（按住 Shift 点击可强制重写手写关系/摘要）' : `结合当前群聊（${esc(scopeLabel)}）发言与互动上下文深度提炼外号、公开画像、事实与关系网（按住 Shift 点击可强制重写手写关系/摘要；私聊记忆请点下方「整理私聊画像」）`}">${isPrivProf ? '⚡ 整理私聊画像' : '⚡ 整理群聊画像'}</button>
        <button type="button" class="small danger" id="memDeleteProfileBtn">🗑 删除档案</button>
      </div>
    </div>
    <div class="mem-sub-tabs" role="tablist">
      <button type="button" class="mem-sub-tab${memUiState.innerTab === 'profile' ? ' is-active' : ''}" data-mem-inner="profile">记忆档案</button>
      <button type="button" class="mem-sub-tab${memUiState.innerTab === 'archive' ? ' is-active' : ''}" data-mem-inner="archive" data-base-arch-count="${relations.length + archivedFacts.length}">关系与归档 (${relations.length + archivedFacts.length + (memUiState.draftArchivedJokes || []).length})</button>
      <button type="button" class="mem-sub-tab${memUiState.innerTab === 'traces' ? ' is-active' : ''}" data-mem-inner="traces">召回与审计 (${recalls.length + audits.length})</button>
      <button type="button" class="mem-sub-tab${memUiState.innerTab === 'preview' ? ' is-active' : ''}" data-mem-inner="preview">注入预览</button>
    </div>
    ${innerHtml}`;
    bindAvatarFallbacks(pane);
    if (typeof upgradeLgGlassSliders === 'function')
        upgradeLgGlassSliders(pane);
    if (typeof window.scanAuroraSelects === 'function')
        window.scanAuroraSelects(pane);
    if (typeof window.__lgMonochromeIcons?.normalizeSubtree === 'function')
        window.__lgMonochromeIcons.normalizeSubtree(pane);
    if (isSameRenderedView) {
        for (const [lid, top] of savedListScrolls.entries()) {
            const lEl = document.getElementById(lid);
            if (lEl)
                lEl.scrollTop = top;
        }
        if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
            const curY = Number(window.scrollY ?? window.pageYOffset) || 0;
            if (Math.abs(curY - prevWinY) > 1) {
                try {
                    window.scrollTo(prevWinX, prevWinY);
                }
                catch {
                    globalThis.noteFallback?.('memory:fallback:renderMemDetailPane.scrollTo');
                }
            }
        }
    }
    pane.querySelectorAll('[data-mem-inner]').forEach((btn) => {
        btn.addEventListener('click', () => {
            memUiState.innerTab = btn.dataset.memInner;
            memUiState.animateNextDetail = true;
            memUiState.animateSubOnly = true;
            renderMemDetailPane(prof, false);
        });
    });
    if (memUiState.animateNextDetail) {
        const subOnly = Boolean(memUiState.animateSubOnly);
        memUiState.animateNextDetail = false;
        memUiState.animateSubOnly = false;
        animateMemPane(pane, subOnly);
    }
}
function renderChipEditor(editorId, arr, placeholder, onChange) {
    const editor = memNode(editorId);
    if (!editor)
        return;
    const chips = arr
        .map((val, idx) => `<span class="mem-tag-chip">${esc(val)}<button type="button" data-chip-rm="${idx}" aria-label="移除 ${esc(val)}">×</button></span>`)
        .join('');
    editor.innerHTML = `${chips}<input type="text" class="mem-tag-input" placeholder="${esc(placeholder)}" maxlength="24">`;
    editor.querySelectorAll('[data-chip-rm]').forEach((btn) => {
        btn.addEventListener('click', () => {
            arr.splice(Number(btn.dataset.chipRm), 1);
            renderChipEditor(editorId, arr, placeholder, onChange);
            onChange?.();
        });
    });
    const inp = editor.querySelector('.mem-tag-input');
    inp?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            const v = inp.value.trim().slice(0, 24);
            if (v && !arr.includes(v) && arr.length < 8) {
                arr.push(v);
                renderChipEditor(editorId, arr, placeholder, onChange);
                editor.querySelector('.mem-tag-input')?.focus();
                onChange?.();
            }
            else {
                inp.value = '';
            }
        }
    });
}
const MEM_DRAFT_INPUT_IDS = [
    'memEditNickname',
    'memEditRelation',
    'memEditSummary',
    'memEditDmNickname',
    'memEditDmRelation',
    'memEditDmSummary',
    'memNewJokeInput',
    'memQuickGroupFactInput',
    'memDmFactInput',
];
async function fetchSelectedMemberDetail(p, { preserveDrafts = false } = {}) {
    if (!p || profileKey(p) !== memUiState.selectedKey)
        return;
    const key = profileKey(p);
    memUiState.pendingDetailKey = key;
    const seq = ++memUiState.detailReqSeq;
    const current = () => seq === memUiState.detailReqSeq && key === memUiState.selectedKey;
    try {
        const qs = new URLSearchParams({ groupId: p.groupId, userId: p.userId });
        const r = await api(('/api/memory-v2/member-detail?' + qs.toString()));
        if (!current())
            return;
        if (r?.ok)
            memUiState.memberDetail = r;
    }
    catch {
        globalThis.noteFallback?.('memory-audit-wiki:lookup:fetchSelectedMemberDetail.URLSearchParams');
    }
    if (current()) {
        memUiState.pendingDetailKey = '';
        const draftValues = {};
        if (memUiState.innerTab === 'profile') {
            for (const id of MEM_DRAFT_INPUT_IDS) {
                const el = memNode(id);
                // Automatic first load may finish after the user has started editing.
                if (el && typeof el.value === 'string' && (preserveDrafts || el.value !== el.defaultValue)) {
                    draftValues[id] = el.value;
                }
            }
        }
        renderMemDetailPane(p, false, preserveDrafts);
        if (memUiState.innerTab === 'profile') {
            for (const [id, val] of Object.entries(draftValues)) {
                const el = memNode(id);
                if (el)
                    el.value = val;
            }
        }
    }
}
let memPreviewReqSeq = 0;
let memRawEventsReqSeq = 0;
function parseMemLgAliasesText(rawText) {
    return String(rawText || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
        const [qq = '', wx = '', ...rest] = line.split(/[，,]/);
        return {
            qqUserId: qq.trim(),
            wxUserId: wx.trim(),
            note: rest.join(',').trim(),
        };
    })
        .filter((a) => a.qqUserId || a.wxUserId);
}
function formatMemLgAliasesText(list) {
    if (!Array.isArray(list) || !list.length)
        return '';
    return list.map((a) => [a.qqUserId || '', a.wxUserId || '', a.note || ''].join(',')).join('\n');
}
const MEM_CATS = [
    '喜好',
    '生活',
    '事件',
    '性格',
    '技术',
    '身份',
    '称呼',
    '关系',
    '共识',
    '群规',
    '梗',
    '其他',
];
const AFF_UI_STAGES = [
    {
        key: 'dislike',
        label: '不喜',
        icon: '💢',
        color: '#ef4444',
        range: '-20~-1',
        hint: '冷淡克制、保持明显距离感，不迎合讨好',
    },
    {
        key: 'normal',
        label: '正常',
        icon: '🙂',
        color: '#64748b',
        range: '0~19',
        hint: '普通群友社交距离，自然随性接话',
    },
    {
        key: 'familiar',
        label: '熟悉',
        icon: '😊',
        color: '#0ea5e9',
        range: '20~39',
        hint: '混熟的朋友，放松接梗与日常吐槽',
    },
    {
        key: 'close',
        label: '亲近',
        icon: '💚',
        color: '#10b981',
        range: '40~59',
        hint: '亲近好友，热络主动、偏心帮腔与开玩笑',
    },
    {
        key: 'intimate',
        label: '亲密',
        icon: '💜',
        color: '#8b5cf6',
        range: '60~79',
        hint: '亲密信赖挚友，主动关心、损友互怼或撒娇',
    },
    {
        key: 'yearning',
        label: '思慕',
        icon: '💗',
        color: '#ec4899',
        range: '80~100',
        hint: '满心偏爱与思慕，温柔护短、偶有拌嘴也很快心软',
    },
];
function renderPrivateMemoryFields(prof) {
    return `        <div class="mem-card-head" style="flex-wrap:wrap;gap:8px">
          <strong>🔒 私聊专属记忆 <span class="mem-sec-badge">仅私聊可见 · 绝不泄露至群聊</span></strong>
          <button type="button" class="small primary" id="memConsolidateDmBtn" title="仅基于私聊聊天记录深度提炼私聊关系、专属摘要与私聊事实（按住 Shift 点击可强制重写手写私聊关系/摘要）">⚡ 整理私聊画像</button>
        </div>
        <div class="mem-field-grid">
          <div class="mem-field">
            <label for="memEditDmNickname">私聊称呼</label>
            <input type="text" id="memEditDmNickname" value="${esc(prof.dmNickname || '')}" placeholder="私下里的独特称呼（可选）">
          </div>
          <div class="mem-field">
            <label for="memEditDmRelation">私聊关系定位</label>
            <input type="text" id="memEditDmRelation" value="${esc(prof.dmRelation || '')}" placeholder="如：深夜树洞朋友 / 专属搭子">
          </div>
        </div>
        <div class="mem-field">
          <label for="memEditDmSummary">私聊专属摘要</label>
          <textarea id="memEditDmSummary" rows="2" placeholder="仅在私聊对话中才会读取的个人背景或偏好…">${esc(prof.dmSummary || '')}</textarea>
        </div>`;
}
function positionStarNodes(rawNodes, plan) {
    const { groupHubs, hubAnchorByGid, cx, cy, memberCountByGid, ownerMemberIdByFactId, factTotalByOwner } = plan;
    const orbitRadiusByGid = new Map(groupHubs.map((g) => [String(g.groupId || ''), g.orbitRadius || 115]));
    const memberSlotByGid = new Map();
    const memberInitPos = new Map();
    const outerSlotByGid = new Map();
    const ownerFactSlot = new Map();
    const initializedById = new Map();
    for (const nd of rawNodes) {
        if (nd.type !== 'group')
            continue;
        const homeGid = resolveNodeHomeGroupId(nd);
        const anc = hubAnchorByGid.get(homeGid) || { x: cx, y: cy, id: nd.id };
        initializedById.set(nd.id, {
            ...nd,
            anchorX: anc.x,
            anchorY: anc.y,
            homeHubId: '',
            x: anc.x,
            y: anc.y,
            vx: 0,
            vy: 0,
        });
    }
    for (const nd of rawNodes) {
        if (nd.type !== 'member')
            continue;
        const homeGid = resolveNodeHomeGroupId(nd);
        const anc = hubAnchorByGid.get(homeGid) || { x: cx, y: cy, id: '' };
        const k = memberSlotByGid.get(homeGid) || 0;
        memberSlotByGid.set(homeGid, k + 1);
        const total = Math.max(1, memberCountByGid.get(homeGid) || 1);
        const baseR = orbitRadiusByGid.get(homeGid) || 115;
        const r = baseR + (k % 2 === 0 ? 4 : -4);
        const ang = -Math.PI * 0.5 + (k * Math.PI * 2) / total;
        const mx = anc.x + Math.cos(ang) * r;
        const my = anc.y + Math.sin(ang) * r;
        memberInitPos.set(nd.id, { x: mx, y: my, ang, hx: anc.x, hy: anc.y });
        initializedById.set(nd.id, {
            ...nd,
            anchorX: anc.x,
            anchorY: anc.y,
            homeHubId: anc.id,
            x: mx,
            y: my,
            vx: 0,
            vy: 0,
        });
    }
    for (let idx = 0; idx < rawNodes.length; idx += 1) {
        const nd = rawNodes[idx];
        if (nd.type === 'group' || nd.type === 'member')
            continue;
        const homeGid = resolveNodeHomeGroupId(nd);
        const anc = hubAnchorByGid.get(homeGid) || { x: cx, y: cy, id: '' };
        const ownerId = ownerMemberIdByFactId.get(nd.id) || '';
        const ownerPos = ownerId ? memberInitPos.get(ownerId) : null;
        let nx;
        let ny;
        if (ownerPos) {
            const slot = ownerFactSlot.get(ownerId) || 0;
            ownerFactSlot.set(ownerId, slot + 1);
            const totalForOwner = factTotalByOwner.get(ownerId) || 1;
            const fanAng = ownerPos.ang + (slot - (totalForOwner - 1) * 0.5) * 0.28;
            const distFromMember = 58 + (slot % 3) * 18;
            nx = ownerPos.x + Math.cos(fanAng) * distFromMember;
            ny = ownerPos.y + Math.sin(fanAng) * distFromMember;
        }
        else {
            const k = outerSlotByGid.get(homeGid) || 0;
            outerSlotByGid.set(homeGid, k + 1);
            const baseR = (orbitRadiusByGid.get(homeGid) || 115) + 72 + (idx % 2) * 20;
            const ang = -Math.PI * 0.5 + k * (Math.PI * (3 - Math.sqrt(5)));
            nx = anc.x + Math.cos(ang) * baseR;
            ny = anc.y + Math.sin(ang) * baseR;
        }
        initializedById.set(nd.id, {
            ...nd,
            ownerNodeId: ownerId,
            anchorX: anc.x,
            anchorY: anc.y,
            homeHubId: anc.id,
            x: nx,
            y: ny,
            vx: 0,
            vy: 0,
        });
    }
    memStarmapState.nodes = rawNodes.map((nd) => initializedById.get(nd.id));
}
function populateStarFilters(r, tv) {
    const gSel = document.getElementById('memStarmapGroupFilter');
    if (gSel) {
        const { groups, names } = collectMemScopes(r);
        const privContacts = Array.isArray(r.privateContacts) ? r.privateContacts : [];
        const validVals = new Set(['']);
        const pubOpts = [...groups]
            .filter((g) => !isMemPrivate(g))
            .map((g) => {
            validVals.add(g);
            return `<option value="${esc(g)}">🐾 ${esc(formatMemScopeOption(g, names))}</option>`;
        })
            .join('');
        const privOpts = privContacts
            .map((c) => {
            const scope = c.scope || `${c.platform === 'wechat' ? 'wechat:' : ''}private:${c.uid}`;
            const val = `scope:${scope}`;
            validVals.add(val);
            const prefix = c.isOwner ? '👑 ' : '🔒 ';
            return `<option value="${esc(val)}">${prefix}${esc(c.label)} (${esc(c.uid)})</option>`;
        })
            .join('');
        const nextSelHtml = '<option value="">🌐 全部公开猫窝</option>' +
            (pubOpts ? `<optgroup label="🐾 公开群聊猫窝">${pubOpts}</optgroup>` : '') +
            (privOpts ? `<optgroup label="🔒 单好友私聊猫窝（严格物理隔离）">${privOpts}</optgroup>` : '');
        if (gSel.innerHTML !== nextSelHtml) {
            gSel.innerHTML = nextSelHtml;
        }
        gSel.value = validVals.has(tv) ? tv : '';
    }
}
