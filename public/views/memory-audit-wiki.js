function memberAffectionHtml({ prof, affectionLogs }) {
    const affScoreVal = Math.min(100, Math.max(-20, Math.round((Number(prof.affinity) || 0) * 10) / 10));
    const affTrustVal = Math.min(100, Math.max(0, Math.round((Number(prof.trust) || 0) * 10) / 10));
    const affIntimacyVal = Math.min(100, Math.max(0, Math.round((Number(prof.intimacy) || 0) * 10) / 10));
    const affStageObj = resolveAffectionStageUi(affScoreVal);
    const affComp = prof.compositeProfile && prof.compositeProfile.label ? prof.compositeProfile : null;
    const affBarPct = computeAffBarPctUi(affScoreVal);
    const affImprint = prof.activeImprint && prof.activeImprint.label ? prof.activeImprint : null;
    const affMilestones = Array.isArray(prof.milestones) ? prof.milestones : [];
    const affLogRowsHtml = affectionLogs.length
        ? affectionLogs
            .slice(0, 6)
            .map((lg) => {
            const sign = lg.appliedDelta > 0 ? '+' : '';
            const dampBadge = lg.damped && lg.damperNote
                ? `<span class="mem-cat-pill apple-badge-emerald">🛡️ ${esc(lg.damperNote)}</span> `
                : '';
            return (`<div style="font-size:12px;padding:4px 0;border-bottom:0.5px solid rgba(148,163,184,0.18)">` +
                `<b>${lg.beforeScore} → ${lg.afterScore}</b> (${sign}${lg.appliedDelta}${lg.damped ? `，原始 ${lg.rawDelta > 0 ? '+' : ''}${lg.rawDelta}` : ''}) · ` +
                `${dampBadge}${esc(lg.reason || lg.source)} <span class="meta">· ${formatMemTime(lg.createdAt)}</span></div>`);
        })
            .join('')
        : '<div class="meta">暂无好感度变动记录</div>';
    const affMilestoneHtml = affMilestones.length
        ? `<details style="margin-top:6px"><summary class="meta" style="cursor:pointer">🏁 关系里程碑 (${affMilestones.length})</summary><div style="margin-top:4px;display:flex;flex-direction:column;gap:3px">${affMilestones
            .slice()
            .reverse()
            .map((m) => `<div style="font-size:12px">• <b>${esc(m.text || '')}</b> <span class="meta">[${esc(m.stage || '')}] · ${formatMemTime(m.createdAt)}</span></div>`)
            .join('')}</div></details>`
        : '';
    return `
      <div class="mem-sub-section" style="border:1px solid ${affStageObj.color}38;background:linear-gradient(135deg,${affStageObj.color}0d,transparent)">
        <div class="mem-card-head" style="flex-wrap:wrap;gap:8px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong>💗 三维好感度与关系态度</strong>
            <span id="memDetailAffBadge">${renderAffectionBadgeHtml(affScoreVal, Boolean(prof.affinityLocked), true)}</span>
            ${affComp ? `<span class="mem-cat-pill apple-badge-violet" title="${esc(affComp.hint || '')}">${affComp.icon || '✨'} ${esc(affComp.label)}</span>` : ''}
            ${prof.isOwnerMerged ? '<span class="mem-cat-pill apple-badge-amber" title="管理员私聊与所有群聊好感度已自动合并同步">👑 私聊/群聊合并</span>' : prof.isAffectionMerged ? '<span class="mem-cat-pill apple-badge-blue" title="该成员私聊与各群好感度已按账号合并互通">🔗 跨群/私聊互通</span>' : ''}
            ${Number(prof.streakDays) >= 2 ? `<span class="mem-cat-pill apple-badge-orange">🔥 连续 ${Number(prof.streakDays)} 天</span>` : ''}
            <span class="meta" id="memDetailAffHint">${esc(affComp?.hint || affStageObj.hint)}</span>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <label class="meta" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-weight:600">
              <input type="checkbox" id="memEditAffLocked" ${prof.affinityLocked ? 'checked' : ''}> 🔒 锁定好感（防 AI 改分）
            </label>
            <button type="button" class="small" id="memEvalAffBtn" title="由 AI 结合近期聊天上下文动态评估好感度加减">✨ AI 评估</button>
            <button type="button" class="small primary" id="memSaveAffQuickBtn">💾 保存好感</button>
          </div>
        </div>
        <div class="row" style="gap:10px;align-items:center;margin-top:8px;flex-wrap:wrap">
          <span class="meta" style="min-width:28px">-20</span>
          <input type="range" class="lg-slider" id="memEditAffSlider" min="-20" max="100" step="0.5" value="${affScoreVal}" style="flex:1;min-width:160px">
          <span class="meta" style="min-width:28px">100</span>
          <input type="number" id="memEditAffInput" min="-20" max="100" step="0.5" value="${affScoreVal}" style="width:76px">
          <label class="meta" style="display:inline-flex;align-items:center;gap:4px">🛡️ 信任 <input type="number" id="memEditTrustInput" min="0" max="100" step="0.5" value="${affTrustVal}" style="width:64px"></label>
          <label class="meta" style="display:inline-flex;align-items:center;gap:4px">💞 亲密 <input type="number" id="memEditIntimacyInput" min="0" max="100" step="0.5" value="${affIntimacyVal}" style="width:64px"></label>
          <input type="text" id="memEditAffNote" value="${esc(prof.affinityNote || '')}" placeholder="锁定/改分备注（可选）" style="width:160px">
        </div>
        <div style="height:6px;border-radius:999px;background:rgba(148,163,184,0.2);overflow:hidden;margin-top:6px">
          <div id="memDetailAffBarFill" style="height:100%;width:${affBarPct}%;background:${affStageObj.color};transition:width .25s ease,background .25s ease"></div>
        </div>
        ${affImprint ? `<div class="row" style="gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap"><span class="mem-cat-pill apple-badge-pink">🫧 情绪烙印：${esc(affImprint.label)}（强度 ${Math.round((Number(affImprint.strength) || 0) * 100)}%）</span><button type="button" class="small" id="memClearImprintBtn">🧹 清除烙印</button></div>` : ''}
        ${affMilestoneHtml}
        <details style="margin-top:8px">
          <summary class="meta" style="cursor:pointer">查看最近好感度变动与阻尼记录 (${affectionLogs.length})</summary>
          <div style="margin-top:6px">${affLogRowsHtml}</div>
        </details>
      </div>`;
}
function memberProfileHtml(view) {
    const { prof, det, detMatches, relations, publicFacts, dmFacts } = view;
    const affectionControlHtml = memberAffectionHtml(view);
    const bs = det && detMatches && det?.behaviorStats && Number(det.behaviorStats.sampleCount) > 0
        ? det.behaviorStats
        : null;
    const slotHtml = bs
        ? ['凌晨', '上午', '下午', '晚间', '深夜']
            .map((sl) => {
            const pct = Number(bs.slotPercents?.[sl]) || 0;
            return `<div class="mem-slot-seg"><div class="mem-slot-track"><span class="mem-slot-fill" style="width:${Math.max(pct > 0 ? 10 : 0, pct)}%"></span></div><span>${sl}</span></div>`;
        })
            .join('')
        : '';
    const behaviorHtml = bs
        ? `
      <div class="mem-behavior-strip" aria-label="成员行为画像概览">
        <div class="mem-behavior-card">
          <span class="mem-behavior-label">🕒 活跃时段节律</span>
          <span class="mem-behavior-val">${bs.peakSlot ? `${esc(bs.peakSlot)}活跃型` : '样本积累中'}${bs.peakHour !== null && bs.peakHour !== undefined ? ` · ${String(bs.peakHour).padStart(2, '0')}:00 峰值` : ''}</span>
          <div class="mem-slot-bars">${slotHtml}</div>
        </div>
        <div class="mem-behavior-card">
          <span class="mem-behavior-label">💬 发言与媒体习惯</span>
          <span class="mem-behavior-val">${esc(bs.styleLabel || '自然交流')}</span>
          <span class="meta">均长 ${bs.avgLength || 0} 字 · 图影表情占比 ${bs.mediaRatio || 0}% · 近期 ${bs.activeDays || 1} 天有发言</span>
        </div>
        <div class="mem-behavior-card">
          <span class="mem-behavior-label">🤝 社交与提及热度</span>
          <span class="mem-behavior-val">群友提及 ${bs.mentionedByOthersCount || 0} 次 · 呼唤猫猫 ${bs.atBotCount || 0} 次</span>
          <span class="meta">近 ${bs.sampleCount} 条样本统计 · 关系边 ${relations.length} 条</span>
        </div>
      </div>`
        : '';
    const pubFactRows = publicFacts.length
        ? publicFacts.map((f) => renderFactRowHtml(f)).join('')
        : '<div class="meta">暂无公开事实条目，可点击右上角「⚡ 整理画像」自动提炼或在下方添加。</div>';
    const dmFactRows = dmFacts.length
        ? dmFacts.map((f) => renderFactRowHtml(f)).join('')
        : '<div class="meta">暂无私聊专属事实，仅私聊场景会写入与召回。</div>';
    const jokeRows = renderJokeRowsHtml(memUiState.draftJokes);
    return `
      ${affectionControlHtml}
      ${behaviorHtml}
      <div class="mem-sub-section mem-public-section">
        <div class="mem-card-head">
          <strong>👥 群聊公开记忆 <span id="memPubSecBadge" class="mem-sec-badge" data-fact-count="${publicFacts.length}">${publicFacts.length} 条事实 · ${memUiState.draftJokes.length} 个梗</span></strong>
        </div>
        <div class="mem-field-grid">
          <div class="mem-field">
            <label for="memEditNickname">公开昵称</label>
            <input type="text" id="memEditNickname" value="${esc(cleanRealNick(prof.nickname) || cleanRealNick(prof.qqNickname))}" placeholder="输入公开昵称">
          </div>
          <div class="mem-field">
            <label for="memEditRelation">与哈基米的关系</label>
            <input type="text" id="memEditRelation" value="${esc(prof.relation || '')}" placeholder="如：熟识群友 / 经常斗嘴损友">
          </div>
        </div>
        <div class="mem-field-grid">
          <div class="mem-field">
            <label>公开称呼 / 别名（回车添加）</label>
            <div class="mem-tag-editor" id="memAliasEditor"></div>
          </div>
          <div class="mem-field">
            <label>兴趣标签（回车添加）</label>
            <div class="mem-tag-editor" id="memTagEditor"></div>
          </div>
        </div>
        <div class="mem-field">
          <label for="memEditSummary">一句话公开画像摘要</label>
          <textarea id="memEditSummary" rows="2" placeholder="如：群里常聊后端与游戏的朋友，习惯晚上写代码…">${esc(prof.summary || '')}</textarea>
        </div>
        <div>
          <strong style="font-size:12.5px">📌 客观事实与偏好（点「元信息」可编辑分类/属性键/日期或归档）</strong>
          <div class="mem-fact-compose" style="margin:8px 0">
            <select id="memPubFactCat" style="max-width:95px">${MEM_CATS.slice(0, 8)
        .map((c) => `<option value="${c}">${c}</option>`)
        .join('')}</select>
            <input type="text" id="memQuickGroupFactInput" placeholder="为 TA 添加公开事实条目…" style="flex:1;min-width:180px">
            <button type="button" class="small primary" id="memQuickGroupFactBtn">➕ 添加</button>
          </div>
          <div id="memPubFactList" class="mem-fact-list" style="max-height:240px">${pubFactRows}</div>
        </div>
        <div>
          <strong style="font-size:12.5px">🤣 共同梗 / 笑点</strong>
          <div class="mem-fact-compose" style="margin:8px 0">
            <input type="text" id="memNewJokeInput" placeholder="输入一起玩过的梗或黑话…" style="flex:1;min-width:180px">
            <button type="button" class="small" id="memAddJokeBtn">➕ 添加梗</button>
          </div>
          <div id="memJokesList" class="mem-fact-list" style="max-height:140px">${jokeRows}</div>
        </div>
      </div>

      <div class="mem-sub-section mem-dm-section">
${renderPrivateMemoryFields(prof)}
        <div class="mem-fact-compose">
          <input type="text" id="memDmFactInput" placeholder="添加私聊专属事实条目 (visibility=dm)…" style="flex:1;min-width:200px">
          <button type="button" class="small primary" id="memAddDmFactBtn">🔒 添加私聊事实</button>
        </div>
        <div id="memDmFactList" class="mem-fact-list" style="max-height:180px">${dmFactRows}</div>
      </div>

      <div class="row" style="justify-content:flex-end;gap:10px">
        <button type="button" class="primary" id="memSaveProfileBtn">💾 保存画像全部修改</button>
      </div>`;
}
function memberTabHtml(view) {
    const { relations, archivedFacts, recalls, audits, events } = view;
    if (memUiState.innerTab === 'profile')
        return memberProfileHtml(view);
    if (memUiState.innerTab === 'archive') {
        const relRows = relations.length
            ? relations
                .map((r) => `<div class="mem-joke-row" data-rel-id="${r.id}"><div style="min-width:0"><b>${esc(r.relation)}</b> → ${esc(r.target_name || r.target_uid)} ${r.target_uid ? `<span class="meta">(${esc(r.target_uid)})</span>` : ''}${r.note ? `<div class="meta">${esc(r.note)}</div>` : ''}</div><button type="button" class="small is-subtle-danger" data-rel-del="${r.id}" style="white-space:nowrap;flex-shrink:0">删除</button></div>`)
                .join('')
            : '<div class="meta">暂无人物关系图谱记录，可在上方添加 TA 与其他群友的关系。</div>';
        const archRows = archivedFacts.length
            ? archivedFacts.map((f) => renderArchivedFactRowHtml(f)).join('')
            : '<div class="meta">暂无已归档历史条目。</div>';
        return `
      <div class="mem-sub-section">
        <strong id="memRelSecTitle">🕸️ 人物关系图谱（${relations.length} 条）</strong>
        <div class="mem-fact-compose">
          <input type="text" id="memRelType" placeholder="关系（如：室友/师徒/队友）" style="max-width:150px">
          <input type="text" id="memRelTargetName" placeholder="对方昵称" style="max-width:130px">
          <input type="text" id="memRelTargetUid" placeholder="对方 QQ(可选)" style="max-width:130px">
          <input type="text" id="memRelNote" placeholder="补充说明(可选)" style="flex:1;min-width:140px">
          <button type="button" class="small primary" id="memRelAddBtn">➕ 添加关系</button>
        </div>
        <div id="memRelList" class="mem-fact-list" style="max-height:200px">${relRows}</div>
      </div>
      <div class="mem-sub-section">
        <strong id="memArchFactSecTitle">📦 记忆历史与归档（${archivedFacts.length} 条）</strong>
        <div id="memArchivedFactsList" class="mem-fact-list" style="max-height:240px">${archRows}</div>
      </div>
      <div class="mem-sub-section">
        <strong id="memArchJokeSecTitle">🤣 已归档共同梗（${(memUiState.draftArchivedJokes || []).length} 个）</strong>
        <div id="memArchivedJokesList" class="mem-fact-list" style="max-height:180px">${renderArchivedJokeRowsHtml(memUiState.draftArchivedJokes || [])}</div>
      </div>`;
    }
    else if (memUiState.innerTab === 'traces') {
        const recallRows = recalls.length
            ? recalls
                .map((rc) => `<div class="mem-event-row"><div style="flex:1;min-width:0"><div><b>命中 ${rc.hit_count} 条</b> · 触发词：${esc(rc.query || '（无关键词）')}</div><div class="meta">${formatMemTime(rc.created_at)} · ${esc(rc.scope)}</div><div class="meta" style="margin-top:4px;white-space:pre-wrap">${esc(rc.preview)}</div></div></div>`)
                .join('')
            : '<div class="mem-empty-hint">暂无召回轨迹，对话触发一次记忆注入后自动记录。</div>';
        const auditRows = audits.length
            ? audits
                .map((au) => `<div class="mem-event-row"><div style="flex:1;min-width:0"><div><span class="mem-cat-pill">${esc(au.action)}</span> <b>${esc(au.target_type)}</b> · ${esc(au.detail)}</div><div class="meta">${formatMemTime(au.created_at)} · ${esc(au.scope)}</div></div></div>`)
                .join('')
            : '<div class="mem-empty-hint">暂无变更审计日志。</div>';
        const rawRows = events.length
            ? events
                .map((ev) => `<div class="mem-event-row${ev.isSelf ? ' is-self' : ''}"><div style="flex:1;min-width:0"><div>${esc(ev.text)}</div><div class="meta">${formatMemTime(ev.createdAt)} · ${esc(ev.scope)}</div></div></div>`)
                .join('')
            : '<div class="mem-empty-hint">暂无近期 L0 原始消息记录。</div>';
        const activeBox = memUiState.tracesSubTab === 'audit'
            ? auditRows
            : memUiState.tracesSubTab === 'raw'
                ? rawRows
                : recallRows;
        return `
      <div class="mem-sub-section">
        <div class="mem-card-head">
          <div class="mem-sub-tabs">
            <button type="button" class="mem-sub-tab${memUiState.tracesSubTab === 'recall' ? ' is-active' : ''}" data-trace-sub="recall">召回轨迹 (${recalls.length})</button>
            <button type="button" class="mem-sub-tab${memUiState.tracesSubTab === 'audit' ? ' is-active' : ''}" data-trace-sub="audit">变更审计 (${audits.length})</button>
            <button type="button" class="mem-sub-tab${memUiState.tracesSubTab === 'raw' ? ' is-active' : ''}" data-trace-sub="raw">近期发言 (${events.length})</button>
          </div>
          <button type="button" class="small" id="memRefreshDetailBtn">↻ 刷新记录</button>
        </div>
        <div class="mem-event-timeline" style="max-height:380px">${activeBox}</div>
      </div>`;
    }
    else {
        return `
      <div class="mem-sub-section">
        <div class="mem-card-head">
          <div>
            <strong>🧪 群聊 / 私聊注入隔离对比预览</strong>
            <div class="meta">左侧验证群聊发言时绝对屏蔽私聊记忆；右侧验证私聊时同时融合公开与私聊专属记忆。</div>
          </div>
          <div class="mem-sub-tabs">
            <button type="button" class="mem-sub-tab${memUiState.previewMode === 'both' ? ' is-active' : ''}" data-prev-mode="both">双栏对比</button>
            <button type="button" class="mem-sub-tab${memUiState.previewMode === 'group' ? ' is-active' : ''}" data-prev-mode="group">仅群聊</button>
            <button type="button" class="mem-sub-tab${memUiState.previewMode === 'dm' ? ' is-active' : ''}" data-prev-mode="dm">仅私聊</button>
          </div>
        </div>
        <div class="mem-fact-compose">
          <input type="text" id="memPreviewQuery" placeholder="输入测试话题词（如：咖啡、游戏、加班…）" style="flex:1;min-width:220px">
          <button type="button" class="small primary" id="memPreviewRunBtn">⚡ 运行召回预览</button>
        </div>
        <div id="memPreviewResultBox"><div class="mem-empty-hint">点击「运行召回预览」查看注入结果…</div></div>
      </div>`;
    }
}
function renderFactRowHtml(f, { allowArchive = true } = {}) {
    const catOpts = MEM_CATS.map((c) => `<option value="${esc(c)}"${(f.category || '其他') === c ? ' selected' : ''}>${esc(c)}</option>`).join('');
    const impOpts = [5, 4, 3, 2, 1]
        .map((n) => `<option value="${n}"${Number(f.importance) === n ? ' selected' : ''}>★${n}</option>`)
        .join('');
    const isEpisodic = String(f.kind || '').toLowerCase() === 'episodic';
    const isNoInject = Boolean(f.noInject || f.no_inject);
    const reviewOnly = (f.kind === 'habit' && f.category === '候选习惯') ||
        String(f.fact_key || '').startsWith('habit-candidate.');
    const kindPill = `<span class="mem-kind-pill${isEpisodic ? ' is-episodic' : ''}">${isEpisodic ? '短期事件' : '长期特征'}</span>`;
    const canApprove = reviewOnly && !f.topic_blocked && f.visibility === 'dm' && /提到「[\p{L}\p{N}]{2,16}」/u.test(f.content);
    const sentAt = Number(f.topic_sent_at);
    const canEcho = reviewOnly && !f.topic_blocked && f.visibility === 'dm' && /短句末尾使用「[咯喽啦哒]」/.test(f.content);
    const echoAt = Number(f.topic_echo_at);
    const topicHistory = f.topic_approved && sentAt > 0
        ? [
            '上次提起 ' + formatMemTime(sentAt),
            echoAt > sentAt ? '本人再次提到 ' + formatMemTime(echoAt) : '尚无同词回应',
            Date.now() < sentAt + 2 * 3600_000
                ? '两小时内暂缓重复'
                : echoAt > sentAt && Date.now() - echoAt < 7 * 86400_000
                    ? '七天内优先考虑'
                    : '常规排序',
        ].join(' · ')
        : '';
    const noInjectPill = reviewOnly
        ? `<span class="mem-kind-pill">${f.topic_blocked ? '用户已纠正' : f.ending_approved ? '已允许句尾联想' : f.topic_approved ? '已允许本私聊话题' : '仅审阅'}</span>`
        : isNoInject
            ? '<span class="mem-kind-pill apple-badge-indigo" title="永久保留、永不自动清理，且绝不自动注入对话上下文（0 Token）">📌 永久不注入</span>'
            : '';
    const factCardHtml = () => (`<div class="mem-fact-item" data-fact-id="${f.id}">
    <div class="mem-fact-main">
      <div style="flex:1;min-width:0">
        <div><span class="mem-cat-pill">${esc(f.category || '其他')}</span>${kindPill}${noInjectPill}${f.visibility === 'dm' ? '<span class="mem-remark-badge">私聊</span> ' : ''}${esc(f.content)}</div>
        ${f.quote ? `<details class="meta"><summary>查看来源原话</summary>${esc(f.quote)}</details>` : ''}
        ${topicHistory ? `<div class="meta">${esc(topicHistory)}</div>` : ''}
        <div class="meta">★${f.importance || 3} · 印证 ×${f.hits || 1}${f.fact_key ? ` · 键:${esc(f.fact_key)}` : ''}${f.event_date ? ` · 日期:${esc(f.event_date)}` : ''} · 更新 ${formatMemTime(f.updated_at)}</div>
      </div>
      <div class="row" style="gap:4px;flex-shrink:0">
        ${reviewOnly
        ? ''
        : `
        <button type="button" class="small" data-fact-noinject="${f.id}" data-noinject="${isNoInject ? '1' : '0'}" title="${isNoInject ? '恢复允许按相关度自动注入上下文' : '设为永久记忆卡：永不清理且绝不自动注入（0 Token）'}">${isNoInject ? '📤 恢复注入' : '📌 不注入'}</button>
        <button type="button" class="small" data-fact-meta-toggle="${f.id}">元信息</button>`}
        ${canApprove ? `<button type="button" class="small" data-topic-id="${f.id}" data-enabled="${f.topic_approved ? '0' : '1'}" title="仅主人私聊主动搭话可使用主题词，不发送原话，不改变唤醒频率">${f.topic_approved ? '撤销话题' : '允许主动话题'}</button>` : ''}
        ${canEcho ? `<button type="button" class="small" data-habit-id="${f.id}" data-review="${f.ending_approved ? 'revoke_ending' : 'allow_ending'}">${f.ending_approved ? '撤销句尾联想' : '允许句尾联想'}</button>` : ''}
        ${topicHistory ? `<button type="button" class="small" data-habit-id="${f.id}" data-review="reset_feedback" title="保留话题授权，清除这项反馈及临时排序">清除反馈</button>` : ''}
        ${allowArchive ? `<button type="button" class="small is-subtle-danger" data-fact-archive="${f.id}">归档</button>` : ''}
      </div>
    </div>
    ${reviewOnly
        ? ''
        : `
    <div class="mem-fact-meta-box" data-fact-meta-box="${f.id}" hidden>
      <select data-fedit-cat="${f.id}" aria-label="分类">${catOpts}</select>
      <select data-fedit-kind="${f.id}" aria-label="时效类型">
        <option value="fact"${!isEpisodic ? ' selected' : ''}>长期特征</option>
        <option value="episodic"${isEpisodic ? ' selected' : ''}>短期事件</option>
      </select>
      <select data-fedit-imp="${f.id}" aria-label="重要度">${impOpts}</select>
      <input type="text" data-fedit-key="${f.id}" value="${esc(f.fact_key || '')}" placeholder="属性键 (如 情感.状态)">
      <input type="text" data-fedit-date="${f.id}" value="${esc(f.event_date || '')}" placeholder="发生日期 (YYYY-MM-DD)">
      <input type="text" data-fedit-content="${f.id}" value="${esc(f.content)}" style="grid-column:span 2">
      <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;cursor:pointer;grid-column:span 2"><input type="checkbox" data-fedit-noinject="${f.id}"${isNoInject ? ' checked' : ''} style="width:auto"> 📌 永久不注入（仅按需检索可见，0 自动注入且永不清理）</label>
      <button type="button" class="small primary" data-fact-save="${f.id}">保存条目</button>
    </div>`}
  </div>`);
    return factCardHtml();
}
let memRecallsReqSeq = 0;
function renderArchivedFactRowHtml(f) {
    const supId = Number(f?.superseded_by) || 0;
    const supBadge = supId > 0
        ? `<span class="mem-supersede-badge" title="同属性键新替旧自动归档">♻️ 已被 #${supId} 取代</span>`
        : '';
    const keyMeta = f?.fact_key ? ` · 键:${esc(f.fact_key)}` : '';
    const undoBtn = supId > 0
        ? `<button type="button" class="small primary" data-fact-undo-supersede="${f.id}" title="恢复此旧记忆，并自动归档取代它的新记忆 #${supId}">⏪ 撤销取代</button>`
        : '';
    return `<div class="mem-fact-item" data-fact-id="${f.id}"><div class="mem-fact-main"><div style="flex:1;min-width:0"><div><span class="mem-cat-pill">${esc(f.category || '其他')}</span>${supBadge}${esc(f.content)}</div><div class="meta">#${f.id} 已归档${keyMeta} · 更新于 ${formatMemTime(f.updated_at)}</div></div><div class="row" style="gap:4px;flex-shrink:0">${undoBtn}<button type="button" class="small" data-fact-restore="${f.id}">↺ 恢复</button><button type="button" class="small is-subtle-danger" data-mem-del-fact="${f.id}">彻底删除</button></div></div></div>`;
}
function renderJokeRowsHtml(jokes = []) {
    return Array.isArray(jokes) && jokes.length
        ? jokes
            .map((j, idx) => `<div class="mem-joke-row"><span style="flex:1;min-width:0">${esc(j)}</span><button type="button" class="small is-subtle-danger" data-joke-archive="${idx}" data-joke-rm="${idx}" style="white-space:nowrap;flex-shrink:0" title="归档后可在「关系与归档」中恢复或彻底删除">归档</button></div>`)
            .join('')
        : '<div class="meta">暂无共同梗记录</div>';
}
function renderArchivedJokeRowsHtml(archivedJokes = []) {
    return Array.isArray(archivedJokes) && archivedJokes.length
        ? archivedJokes
            .map((j, idx) => `<div class="mem-joke-row"><span style="flex:1;min-width:0">${esc(j)}</span><div class="row" style="gap:4px;flex-shrink:0"><button type="button" class="small" data-arch-joke-restore="${idx}">↺ 恢复</button><button type="button" class="small is-subtle-danger" data-arch-joke-del="${idx}">彻底删除</button></div></div>`)
            .join('')
        : '<div class="meta">暂无已归档共同梗。</div>';
}
async function persistDraftJokesAndRefresh(prof, nextJokes, toastText, nextArchivedJokes) {
    const cleanJokes = Array.isArray(nextJokes)
        ? nextJokes.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
    const hasArchivedPatch = Array.isArray(nextArchivedJokes);
    const cleanArchived = hasArchivedPatch
        ? nextArchivedJokes.map((x) => String(x || '').trim()).filter(Boolean)
        : undefined;
    const payload = {
        groupId: prof.groupId,
        userId: prof.userId,
        autoSave: true,
        jokes: cleanJokes,
    };
    if (hasArchivedPatch)
        payload.archivedJokes = cleanArchived;
    const r = await api('/api/memory-v2/profile', 'POST', payload);
    if (!r?.ok) {
        showConsoleToast(r?.error || '⚠️ 共同梗保存失败');
        return false;
    }
    memUiState.draftJokes = [...cleanJokes];
    prof.jokes = [...cleanJokes];
    if (hasArchivedPatch) {
        memUiState.draftArchivedJokes = [...cleanArchived];
        prof.archivedJokes = [...cleanArchived];
    }
    if (memUiState.memberDetail?.profile &&
        String(memUiState.memberDetail.profile.groupId) === String(prof.groupId) &&
        String(memUiState.memberDetail.profile.userId) === String(prof.userId)) {
        memUiState.memberDetail.profile.jokes = [...cleanJokes];
        if (hasArchivedPatch)
            memUiState.memberDetail.profile.archivedJokes = [...cleanArchived];
    }
    if (Array.isArray(memUiState.overview?.profiles)) {
        const targetProf = memUiState.overview.profiles.find((item) => String(item.groupId) === String(prof.groupId) && String(item.userId) === String(prof.userId));
        if (targetProf) {
            targetProf.jokes = [...cleanJokes];
            if (hasArchivedPatch)
                targetProf.archivedJokes = [...cleanArchived];
        }
    }
    const listEl = document.getElementById('memJokesList');
    const archListEl = document.getElementById('memArchivedJokesList');
    withPreservedScroll([listEl, archListEl], () => {
        if (listEl)
            listEl.innerHTML = renderJokeRowsHtml(cleanJokes);
        if (archListEl && hasArchivedPatch)
            archListEl.innerHTML = renderArchivedJokeRowsHtml(cleanArchived);
    });
    const archSecTitle = document.getElementById('memArchJokeSecTitle');
    if (archSecTitle && hasArchivedPatch)
        archSecTitle.textContent = `🤣 已归档共同梗（${cleanArchived.length} 个）`;
    const archTabBtn = document.querySelector('#memDetailPane [data-mem-inner="archive"]');
    if (archTabBtn) {
        const baseCnt = Number(archTabBtn.dataset.baseArchCount) || 0;
        const archJokeCnt = Array.isArray(memUiState.draftArchivedJokes)
            ? memUiState.draftArchivedJokes.length
            : 0;
        archTabBtn.textContent = `关系与归档 (${baseCnt + archJokeCnt})`;
    }
    const badgeEl = document.getElementById('memPubSecBadge');
    if (badgeEl) {
        const factCnt = Number(badgeEl.dataset.factCount) || 0;
        badgeEl.textContent = `${factCnt} 条事实 · ${cleanJokes.length} 个梗`;
    }
    if (toastText)
        showConsoleToast(toastText);
    return true;
}
function renderMemFactsList() {
    const factList = document.getElementById('memV2FactList');
    const archList = document.getElementById('memGroupArchivedList');
    const archCnt = document.getElementById('memGroupArchCnt');
    if (!factList)
        return;
    const det = memUiState.groupDetail;
    const canonScope = (s) => String(s || '').replace(/^qq:(?=(?:group|private):)/i, '');
    let facts = Array.isArray(det?.facts) && !memUiState.factsQuery
        ? det.facts
        : (Array.isArray(memUiState.overview?.facts) ? memUiState.overview.facts : []).filter((f) => f &&
            f.visibility !== 'dm' &&
            !canonScope(f.scope).startsWith('private:') &&
            !canonScope(f.scope).includes(':private:') &&
            (!memUiState.selectedGroupScope ||
                canonScope(f.scope) === canonScope(memUiState.selectedGroupScope)));
    if (memUiState.factsCat) {
        facts = facts.filter((f) => (f.category || '其他') === memUiState.factsCat);
    }
    const scope = memUiState.selectedGroupScope;
    const onGroupFactAction = (info) => {
        if (scope !== memUiState.selectedGroupScope)
            return;
        const detNow = memUiState.groupDetail;
        const fid = Number(info?.id) || 0;
        if (detNow && fid > 0 && info?.action) {
            const curFacts = Array.isArray(detNow.facts) ? detNow.facts : [];
            const curArch = Array.isArray(detNow.archivedFacts) ? detNow.archivedFacts : [];
            if (info.action === 'archive') {
                const hit = curFacts.find((x) => Number(x.id) === fid);
                detNow.facts = curFacts.filter((x) => Number(x.id) !== fid);
                if (hit)
                    detNow.archivedFacts = [
                        { ...hit, archived: 1, updated_at: Date.now() },
                        ...curArch.filter((x) => Number(x.id) !== fid),
                    ];
                renderMemFactsList();
                void refreshSqliteMemoryOverview({ skipDetailRender: true });
                return;
            }
            if (info.action === 'restore') {
                const hit = curArch.find((x) => Number(x.id) === fid);
                detNow.archivedFacts = curArch.filter((x) => Number(x.id) !== fid);
                if (hit)
                    detNow.facts = [
                        { ...hit, archived: 0, superseded_by: 0, updated_at: Date.now() },
                        ...curFacts.filter((x) => Number(x.id) !== fid),
                    ];
                renderMemFactsList();
                void refreshSqliteMemoryOverview({ skipDetailRender: true });
                return;
            }
            if (info.action === 'delete') {
                detNow.facts = curFacts.filter((x) => Number(x.id) !== fid);
                detNow.archivedFacts = curArch.filter((x) => Number(x.id) !== fid);
                renderMemFactsList();
                void refreshSqliteMemoryOverview({ skipDetailRender: true });
                return;
            }
        }
        void loadMemGroupTab();
        void refreshSqliteMemoryOverview({ skipDetailRender: true });
    };
    withPreservedScroll([factList, archList], () => {
        factList.innerHTML = facts.length
            ? facts.map((f) => renderFactRowHtml(f)).join('')
            : '<div class="mem-empty-hint">该作用域暂无匹配事实条目，可在上方写入或取消筛选查看。</div>';
        bindFactRowActions(factList, onGroupFactAction);
        if (typeof window.scanAuroraSelects === 'function')
            window.scanAuroraSelects(factList);
        if (archList) {
            const arch = Array.isArray(det?.archivedFacts) ? det.archivedFacts : [];
            if (archCnt)
                archCnt.textContent = `${arch.length} 条`;
            archList.innerHTML = arch.length
                ? arch.map((f) => renderArchivedFactRowHtml(f)).join('')
                : '<div class="meta">该作用域暂无历史归档记录。</div>';
            bindFactRowActions(archList, onGroupFactAction);
        }
    });
}
document.querySelectorAll('[data-mem-top]').forEach((btn) => {
    btn.addEventListener('click', () => setMemTopTab(btn.dataset.memTop));
});
document.getElementById('memSearchInput')?.addEventListener('input', (ev) => {
    memUiState.search = ev.target.value || '';
    if (__memSearchDebounceTimer)
        clearTimeout(__memSearchDebounceTimer);
    __memSearchDebounceTimer = setTimeout(() => {
        __memSearchDebounceTimer = 0;
        renderMemMemberList();
    }, 100);
});
document.querySelectorAll('[data-mem-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
        memUiState.filter = btn.dataset.memFilter;
        document
            .querySelectorAll('[data-mem-filter]')
            .forEach((b) => b.classList.toggle('is-active', b === btn));
        renderMemMemberList();
    });
});
document.getElementById('memGroupFilter')?.addEventListener('change', (ev) => {
    memUiState.groupId = ev.target.value || '';
    renderMemMemberList();
});
document.getElementById('memSortOrder')?.addEventListener('change', (ev) => {
    memUiState.sort = ev.target.value || 'affinity';
    renderMemMemberList();
});
const SELF_FACT_CAT_LABELS = {
    like: '喜欢',
    dislike: '讨厌',
    habit: '习惯',
    origin: '身世设定',
};
function renderMemV20WordGraph(wg) {
    const pill = document.getElementById('memV20WgStatsPill');
    const expBox = document.getElementById('memV20WgExpandedBox');
    const edgesEl = document.getElementById('memV20WgEdgesList');
    if (!edgesEl)
        return;
    if (!wg || !wg.scope) {
        if (pill) {
            pill.textContent = '待选会话';
            pill.className = 'pill';
        }
        if (expBox)
            expBox.textContent = '';
        edgesEl.innerHTML =
            '<span class="meta">在上方输入具体会话作用域（如 group:123456 或 private:10001），点击「构建词图」或「实测联想」。</span>';
        return;
    }
    if (!wg.hasGraph) {
        if (pill) {
            pill.textContent = '暂无词图';
            pill.className = 'pill';
        }
        if (expBox)
            expBox.textContent = '';
        edgesEl.innerHTML = `<span class="meta">会话 ${esc(wg.scope)} 尚未生成关联词图（累计 ≥6 条非自身聊天后，夜间 Sleep 自动构建，也可点「构建词图」立即生成）。</span>`;
        return;
    }
    if (pill) {
        pill.textContent = `${wg.wordCount || 0} 词 · ${wg.edgeCount || 0} 关联边`;
        pill.className = 'pill g';
    }
    if (expBox) {
        const q = document.getElementById('memV20WgQueryInput')?.value?.trim() || '';
        if (q) {
            const exp = Array.isArray(wg.expanded) ? wg.expanded : [];
            expBox.innerHTML = exp.length
                ? `二跳联想命中：${exp.map((x) => `<span class="pill b" style="margin-right:4px">${esc(x.word)} (${Number(x.weight).toFixed(2)})</span>`).join('')}`
                : '该句子未触发额外二跳关联词（无高置信共现邻边）。';
        }
        else {
            expBox.textContent = '';
        }
    }
    const topEdges = Array.isArray(wg.topEdges) ? wg.topEdges : [];
    edgesEl.innerHTML = topEdges.length
        ? topEdges
            .map((e) => `<span class="v20-wg-chip" title="共现 ${e.co} 次 · 跨 ${e.dayCount || 1} 天 · 权重 ${Number(e.weight).toFixed(3)}"><b>${esc(e.a)}</b> ↔ <b>${esc(e.b)}</b> <span class="meta">${Number(e.weight).toFixed(2)}</span></span>`)
            .join('')
        : '<span class="meta">语料规模较小，暂未发现过槛的跨天高凝聚度共现词对。</span>';
}
let memV20ReqSeq = 0;
async function loadMemV20Tab() {
    if (!document.getElementById('memPaneV20'))
        return;
    const seq = ++memV20ReqSeq;
    const scope = document.getElementById('memV20ScopeInput')?.value?.trim() || '';
    const wgInput = document.getElementById('memV20WgScopeInput');
    if (wgInput && !wgInput.value.trim()) {
        const fallbackSc = scope ||
            (memUiState?.selectedGroupScope && memUiState.selectedGroupScope !== 'global'
                ? memUiState.selectedGroupScope
                : '') ||
            (Array.isArray(memUiState?.overview?.groups) && memUiState.overview.groups[0]
                ? `group:${String(memUiState.overview.groups[0]).replace(/\D/g, '')}`
                : '');
        if (fallbackSc)
            wgInput.value = fallbackSc;
    }
    const wgScope = wgInput?.value?.trim() || scope;
    const wgQuery = document.getElementById('memV20WgQueryInput')?.value?.trim() || '';
    try {
        const qs = new URLSearchParams();
        if (scope)
            qs.set('scope', scope);
        if (wgScope)
            qs.set('wgScope', wgScope);
        if (wgQuery)
            qs.set('wgQuery', wgQuery);
        const r = await api(('/api/memory-v2/v20-hub?' + qs.toString()));
        if (seq !== memV20ReqSeq || !r?.ok)
            return;
        const banner = document.getElementById('memV20CalendarBanner');
        if (banner) {
            const festTip = r.upcomingFestival?.label ? ` ｜ 近期节令：${r.upcomingFestival.label}` : '';
            banner.textContent = `今日东八区：${r.todaySolar || '--'}（${r.todayLunar || '农历就绪'}）${festTip} ｜ 平时 0 字不占上下文`;
        }
        const days = Array.isArray(r.specialDays) ? r.specialDays : [];
        const promises = Array.isArray(r.promises) ? r.promises : [];
        const selfFacts = Array.isArray(r.selfFacts) ? r.selfFacts : [];
        const openPromCnt = promises.filter((p) => p.status === 'open').length;
        const tabCnt = document.getElementById('memTabV20Cnt');
        if (tabCnt && !scope)
            tabCnt.textContent = String(days.length + openPromCnt + selfFacts.length);
        const daysPill = document.getElementById('memV20DaysCountPill');
        if (daysPill)
            daysPill.textContent = `${days.length} 项`;
        const daysList = document.getElementById('memV20DaysList');
        const promPill = document.getElementById('memV20PromisesCountPill');
        if (promPill) {
            promPill.textContent = `${openPromCnt} 项待办`;
            promPill.className = openPromCnt > 0 ? 'pill y' : 'pill g';
        }
        const promList = document.getElementById('memV20PromisesList');
        const sfPill = document.getElementById('memV20SelfFactsCountPill');
        if (sfPill)
            sfPill.textContent = `${selfFacts.length} 条`;
        const sfList = document.getElementById('memV20SelfFactsList');
        withPreservedScroll([daysList, promList, sfList], () => {
            if (daysList) {
                daysList.innerHTML = days.length
                    ? days
                        .map((d) => {
                        const urgentCls = d.daysUntil === 0 ? 'pill g' : d.daysUntil <= 3 ? 'pill y' : 'pill';
                        const cdBadge = d.daysUntil === 0 ? '就在今天' : `${d.daysUntil} 天后`;
                        return (`<div class="v20-row-item">` +
                            `<div style="flex:1;min-width:180px">` +
                            `<div><span class="${urgentCls}" style="margin-right:6px">${esc(cdBadge)}</span><strong>${esc(d.title)}</strong> <span class="meta">(${esc(d.dateLabel)})</span></div>` +
                            `<div class="meta">${esc(d.countdownText)} · <code>${esc(d.scope || 'global')}</code></div>` +
                            `</div>` +
                            `<button type="button" class="small is-subtle-danger" data-v20-day-del="${Number(d.id)}">移除</button>` +
                            `</div>`);
                    })
                        .join('')
                    : '<span class="meta">暂无已登记生日或纪念日。聊天自然提及或上方手动登记后自动追踪公历/农历倒计时。</span>';
            }
            if (promList) {
                const renderedAt = Date.now();
                promList.innerHTML = promises.length
                    ? promises
                        .map((p) => {
                        const dueAt = Number(p.due_at);
                        const isOpen = p.status === 'open';
                        const actorTag = p.actor === 'bot'
                            ? '<span class="pill b">猫猫答应</span>'
                            : '<span class="pill">对方约好</span>';
                        const stTag = isOpen
                            ? dueAt > 0 && dueAt <= renderedAt
                                ? '<span class="pill y">已到点待兑现</span>'
                                : '<span class="pill g">进行中</span>'
                            : p.status === 'done'
                                ? '<span class="pill">已核销</span>'
                                : '<span class="pill">已取消</span>';
                        const dueTxt = dueAt > 0
                            ? ` · 约定时间 ${new Date(dueAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}`
                            : '';
                        const btns = isOpen
                            ? `<div class="row" style="gap:4px"><button type="button" class="small primary" data-v20-promise-act="complete" data-v20-promise-id="${Number(p.id)}">核销</button><button type="button" class="small is-subtle-danger" data-v20-promise-act="cancel" data-v20-promise-id="${Number(p.id)}">取消</button></div>`
                            : '';
                        return (`<div class="v20-row-item">` +
                            `<div style="flex:1;min-width:180px">` +
                            `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">${actorTag}${stTag}<span>${esc(p.content)}</span></div>` +
                            `<div class="meta"><code>${esc(p.scope || 'global')}</code>${esc(dueTxt)}</div>` +
                            `</div>${btns}</div>`);
                    })
                        .join('')
                    : '<span class="meta">暂无约定记录。日常聊到「明早叫我」「回头给你发」会自动登记。</span>';
            }
            if (sfList) {
                sfList.innerHTML = selfFacts.length
                    ? selfFacts
                        .map((sf) => {
                        const catLbl = SELF_FACT_CAT_LABELS[sf.category] || sf.category || '设定';
                        const wasBadge = sf.was_value
                            ? ` <span class="pill y">曾说：${esc(sf.was_value)}</span>`
                            : '';
                        return (`<div class="v20-row-item">` +
                            `<div style="flex:1;min-width:180px">` +
                            `<div><span class="pill b" style="margin-right:6px">${esc(catLbl)}</span><strong>${esc(sf.statement || sf.value)}</strong>${wasBadge}</div>` +
                            `<div class="meta">印证 ×${Number(sf.hits) || 1} · <code>${esc(sf.scope || 'global')}</code></div>` +
                            `</div>` +
                            `<button type="button" class="small is-subtle-danger" data-v20-selffact-del="${Number(sf.id)}">移除</button>` +
                            `</div>`);
                    })
                        .join('')
                    : '<span class="meta">暂无猫猫口头自述补充设定。猫猫在聊天中自称喜欢/讨厌/习惯的事会自动记录防吃书。</span>';
            }
        });
        renderMemV20WordGraph(r.wordGraph);
    }
    catch {
        globalThis.noteFallback?.('memory-audit-wiki:lookup:loadMemV20Tab.URLSearchParams');
    }
}
document.getElementById('memV20RefreshBtn')?.addEventListener('click', () => void loadMemV20Tab());
document.getElementById('memV20ScopeInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void loadMemV20Tab();
    }
});
document.getElementById('memV20WgTestBtn')?.addEventListener('click', () => void loadMemV20Tab());
document.getElementById('memV20WgQueryInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
        ev.preventDefault();
        void loadMemV20Tab();
    }
});
document.getElementById('memV20WgRebuildBtn')?.addEventListener('click', async function () {
    const scope = document.getElementById('memV20WgScopeInput')?.value?.trim() ||
        document.getElementById('memV20ScopeInput')?.value?.trim() ||
        '';
    if (!scope) {
        showConsoleToast('请先填写会话作用域（如 group:123456）');
        return;
    }
    this.disabled = true;
    try {
        const wgQuery = document.getElementById('memV20WgQueryInput')?.value?.trim() || '';
        const r = await api('/api/memory-v2/word-graph-rebuild', 'POST', { scope, wgQuery });
        if (r?.ok) {
            renderMemV20WordGraph(r.wordGraph);
            showConsoleToast(`已完成 ${scope} 跨天关联词图构建（${r.wordGraph?.edgeCount || 0} 条关联边）`);
        }
        else {
            showConsoleToast(r?.error || '构建词图失败');
        }
    }
    finally {
        this.disabled = false;
    }
});
document.getElementById('memPaneV20')?.addEventListener('click', async (ev) => {
    const dayDel = ev.target.closest('[data-v20-day-del]');
    if (dayDel) {
        dayDel.disabled = true;
        await api('/api/memory-v2/special-day', 'POST', {
            action: 'delete',
            id: Number(dayDel.dataset.v20DayDel),
        });
        showConsoleToast('已移除该重要日子');
        void loadMemV20Tab();
        void refreshSqliteMemoryOverview();
        return;
    }
    const promBtn = ev.target.closest('[data-v20-promise-act]');
    if (promBtn) {
        promBtn.disabled = true;
        const action = promBtn.dataset.v20PromiseAct;
        await api('/api/memory-v2/promise', 'POST', { action, id: Number(promBtn.dataset.v20PromiseId) });
        showConsoleToast(action === 'complete' ? '已标记约定兑现核销' : '已取消该约定');
        void loadMemV20Tab();
        void refreshSqliteMemoryOverview();
        return;
    }
    const sfDel = ev.target.closest('[data-v20-selffact-del]');
    if (sfDel) {
        sfDel.disabled = true;
        await api('/api/memory-v2/self-fact-delete', 'POST', { id: Number(sfDel.dataset.v20SelffactDel) });
        showConsoleToast('已移除该条猫猫自述设定');
        void loadMemV20Tab();
        void refreshSqliteMemoryOverview();
    }
});
document.getElementById('memV2FlushBtn')?.addEventListener('click', async () => {
    const btn = document.getElementById('memV2FlushBtn');
    if (btn)
        btn.disabled = true;
    try {
        const r = await api('/api/memory-v2/flush', 'POST', {});
        if (r?.ok) {
            const deepCnt = Number(r.deepConsolidated) || 0;
            const pendingCnt = Number(r.deepPendingProfiles) || 0;
            const deepNote = r.deepChecked === false
                ? '（语义模型未就绪，本次仅执行基础规则整理）'
                : deepCnt > 0
                    ? `（AI 深度画像 ${deepCnt} 位${pendingCnt > 0 ? `，另有 ${pendingCnt} 位待继续消化` : ''}）`
                    : pendingCnt > 0
                        ? `（本轮未新增 AI 深度画像，仍有 ${pendingCnt} 位待继续消化）`
                        : '';
            showConsoleToast(`⚡ 消化积压完成：更新画像 ${r.sleep?.updatedProfiles || 0} 位${deepNote}，新发现冲突 ${r.newConflicts || 0} 条`);
            void refreshSqliteMemoryOverview();
        }
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
});
document.getElementById('memIdentityLinksDetails')?.addEventListener('toggle', (ev) => {
    if (ev.currentTarget?.open)
        void loadMemIdentityLinksPanel();
});
if (document.getElementById('memIdentityLinksDetails')?.open) {
    void loadMemIdentityLinksPanel();
}
