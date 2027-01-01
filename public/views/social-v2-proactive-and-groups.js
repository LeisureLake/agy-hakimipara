// ── 二代社交主动群聊选择、主人主动关怀日程、分段滑块、TTS 声线配置与回复节奏预设控制器 ──
function formatOpRemain(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 0)
        return `${h} 小时 ${m} 分 ${s} 秒`;
    if (m > 0)
        return `${m} 分 ${s} 秒`;
    return `${s} 秒`;
}
function formatOpBjClock(ts) {
    if (!ts)
        return '--';
    const d = new Date(Number(ts) + 8 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
function renderOwnerProactiveLiveCards(st) {
    if (!st)
        return;
    const now = Date.now();
    const badge = document.getElementById('v2OpModeBadge');
    const hint = document.getElementById('v2OpStatusHint');
    const masterSw = document.getElementById('v2OpMasterSwitch');
    const nextCd = document.getElementById('v2OpNextCountdown');
    const nextClk = document.getElementById('v2OpNextClock');
    const nowPeriod = document.getElementById('v2OpNowPeriod');
    const nowClk = document.getElementById('v2OpNowClock');
    const alarmCountEl = document.getElementById('v2OpAlarmCount');
    const nextAlarmHint = document.getElementById('v2OpNextAlarmHint');
    const unans = document.getElementById('v2OpUnanswered');
    const cdHint = document.getElementById('v2OpCooldownHint');
    if (masterSw) {
        masterSw.checked = st.enabled === true;
        masterSw.setAttribute('aria-checked', String(st.enabled === true));
    }
    const modeMap = {
        disabled: ['已关闭', ''],
        sleeping: ['休眠中', 'is-sleep'],
        paused_unanswered: ['读空气已暂停', 'is-paused'],
        slot_sleep: ['休眠时段', 'is-sleep'],
        temp_active: [`临时活跃(${st.effectiveTierLabel || '中档'})`, 'is-mid'],
        active: [
            `${st.effectiveTierLabel || '活跃'}运行中`,
            st.effectiveTierKey === 'high' ? 'is-high' : st.effectiveTierKey === 'low' ? 'is-low' : 'is-mid',
        ],
    };
    const [badgeText, badgeCls] = modeMap[st.statusMode] || ['运行中', ''];
    if (badge) {
        badge.textContent = badgeText;
        badge.className = 'v2-op-badge' + (badgeCls ? ' ' + badgeCls : '');
    }
    const ownerChannelsDesc = [
        st.ownerQQ ? `QQ(${st.ownerQQ}${st.qqOnline ? '·在线' : ''})` : '',
        st.ownerWechatId ? `微信(${st.ownerWechatRaw || st.ownerWechatId}${st.wechatOnline ? '·在线' : ''})` : '',
    ]
        .filter(Boolean)
        .join(' + ') || '未配置';
    const activeTargetLabel = st.activePlatform === 'wechat' ? '微信私聊' : 'QQ 私聊';
    const platHintEl = document.getElementById('v2OpPlatformLiveHint');
    if (platHintEl) {
        platHintEl.textContent = st.configured
            ? `已绑定主人通道：${ownerChannelsDesc} · 当前下一轮投递目标：${activeTargetLabel}（目标端离线时自动回退另一在线端）。`
            : '请先在「基础设置」配置管理员 QQ 或在「微信桥接」配置主人微信 ID。';
    }
    if (hint) {
        if (!st.configured) {
            hint.textContent = '尚未配置管理员 QQ（ownerQQ）或主人微信 ID（wechat.ownerWechatId），请先配置至少一端。';
        }
        else if (!st.enabled) {
            hint.textContent = `总开关已关闭（${ownerChannelsDesc}）。可先调好首选平台、6 时段作息与闹钟参数，打开右上角开关立即生效。`;
        }
        else if (st.statusMode === 'sleeping') {
            hint.textContent = `当前处于休眠模式（当前目标：${activeTargetLabel}），早安催醒闹钟会按设定档位提醒与追催；若你在任意端表达不想睡了，模型会自主取消休眠。`;
        }
        else if (st.statusMode === 'paused_unanswered') {
            hint.textContent = `连续 ${st.unansweredProactiveCount} 条主动消息未获回复，已自动闭嘴防打扰，你在 QQ 或微信私聊任意开口就会立即恢复。`;
        }
        else if (st.statusMode === 'temp_active' && st.tempActiveUntil > now) {
            hint.textContent = `休眠时段开口已解锁临时活跃模式（当前目标：${activeTargetLabel}），剩余 ${formatOpRemain(st.tempActiveUntil - now)}。`;
        }
        else {
            hint.textContent = `主人通道：${ownerChannelsDesc} · 当前目标：${activeTargetLabel} · 到点结合北京时间、猫的记忆与双端近期对话自主决定是否搭话。`;
        }
    }
    const refreshProactiveTimers = () => {
        if (nextCd && nextClk) {
            if (!st.enabled) {
                nextCd.textContent = '未开启';
                nextClk.textContent = '打开右上角开关后自动排期';
            }
            else if (st.statusMode === 'sleeping') {
                nextCd.textContent = st.wakeUpAt > now ? formatOpRemain(st.wakeUpAt - now) : '等待早安唤醒';
                nextClk.textContent = st.wakeUpAt > 0 ? `早安闹钟：北京时间 ${formatOpBjClock(st.wakeUpAt)}` : '休眠中';
            }
            else if (st.statusMode === 'paused_unanswered') {
                nextCd.textContent = '等待回复解锁';
                nextClk.textContent = '你发送任意私聊消息后立即恢复循环';
            }
            else if (st.nextCheckAt > now) {
                nextCd.textContent = formatOpRemain(st.nextCheckAt - now);
                nextClk.textContent = `预计北京时间 ${formatOpBjClock(st.nextCheckAt)}${st.statusMode === 'slot_sleep' ? ' 结束休眠时段' : ' 唤醒思考'}`;
            }
            else {
                nextCd.textContent = '即将检查';
                nextClk.textContent = '等待下一轮排期…';
            }
        }
        if (nowPeriod && nowClk) {
            const slotName = st.currentSlot?.name || '未知时段';
            nowPeriod.textContent = st.isTempActive
                ? `${slotName} · 临时活跃`
                : `${slotName}（${st.effectiveTierLabel || '--'}）`;
            nowClk.textContent = `北京时间 ${formatOpBjClock(now)}`;
        }
        const alarms = Array.isArray(st.eventAlarms) ? st.eventAlarms : [];
        const tabAlarmBadge = document.getElementById('v2OpTabAlarmBadge');
        if (tabAlarmBadge) {
            tabAlarmBadge.textContent = String(alarms.length);
            tabAlarmBadge.hidden = alarms.length === 0;
        }
        if (alarmCountEl && nextAlarmHint) {
            alarmCountEl.textContent = `${alarms.length} 个`;
            if (alarms.length > 0) {
                const sorted = [...alarms].sort((a, b) => (a.nextFireAt || 0) - (b.nextFireAt || 0));
                const soon = sorted[0];
                nextAlarmHint.textContent =
                    soon.nextFireAt > now
                        ? `最近：「${soon.title}」${formatOpRemain(soon.nextFireAt - now)}后`
                        : `最近：「${soon.title}」即将触发`;
            }
            else {
                nextAlarmHint.textContent = '暂无待触发闹钟';
            }
        }
        if (unans && cdHint) {
            const silentTxt = (st.consecutiveSilentCount || 0) > 0 ? ` · 连续沉默 ${st.consecutiveSilentCount} 次` : '';
            unans.textContent = `未回复 ${st.unansweredProactiveCount ?? 0} / ${st.maxUnanswered ?? 2}${silentTxt}`;
            if (st.cooldownUntil > now) {
                cdHint.textContent = `冷却中：剩余 ${formatOpRemain(st.cooldownUntil - now)}`;
            }
            else if (st.lastChatTime > 0) {
                cdHint.textContent = `上次聊天 ${formatOpBjClock(st.lastChatTime)}（已过 ${Math.floor((now - st.lastChatTime) / 60000)} 分钟）`;
            }
            else {
                cdHint.textContent = '已过冷却期，可正常唤醒';
            }
        }
        renderOwnerRhythm(st);
        renderOwnerSignals(st);
        renderOwnerAlarms(st, alarms, now);
    };
    refreshProactiveTimers();
}
function renderOwnerRhythm(st) {
    const circBadge = document.getElementById('v2OpCircadianBadge');
    const circBar = document.getElementById('v2OpCircadianBar');
    const circHint = document.getElementById('v2OpCircadianHint');
    if (circBadge && circBar && circHint) {
        const circ = st.circadian || {};
        const phase = String(circ.phase || 'awake');
        const wakePct = Math.round((Number(circ.wakeProgress ?? 1) || 0) * 100);
        const drowsyPct = Math.round((Number(circ.drowsiness ?? 0) || 0) * 100);
        if (phase === 'waking') {
            circBadge.className = 'mem-clarity-pill is-fuzzy';
            circBadge.textContent = `🌅 ${circ.label || '刚醒迷糊'} · 清醒 ${wakePct}%`;
            circBar.style.width = `${Math.max(8, Math.min(100, wakePct))}%`;
            circHint.textContent = circ.promptHint || '刚起床正慢慢醒神，字句软糯慢半拍';
        }
        else if (phase === 'drowsy') {
            circBadge.className = 'mem-clarity-pill is-fuzzy';
            circBadge.textContent = `🌙 ${circ.label || '睡前犯困'} · 困意 ${drowsyPct}%`;
            circBar.style.width = `${Math.max(8, Math.min(100, 100 - drowsyPct))}%`;
            circHint.textContent = circ.promptHint || '夜深泛起困意，精力回落说话轻软简短';
        }
        else if (phase === 'sleeping') {
            circBadge.className = 'mem-clarity-pill is-trace';
            circBadge.textContent = `💤 ${circ.label || '半梦半醒'}`;
            circBar.style.width = '10%';
            circHint.textContent = circ.promptHint || '正处于休息熟睡状态，被叫醒时迷糊软糯';
        }
        else {
            circBadge.className = 'mem-clarity-pill is-clear';
            circBadge.textContent = `☀️ ${circ.label || '清醒在线'}`;
            circBar.style.width = '100%';
            circHint.textContent = '白昼清醒常态（唤醒度 100%），不附加多余作息提示词';
        }
    }
    const nextEvBadge = document.getElementById('v2OpNextEventBadge');
    const nextEvSum = document.getElementById('v2OpNextEventSummary');
    const recentEvTrail = document.getElementById('v2OpRecentEventTrail');
    if (nextEvBadge && nextEvSum && recentEvTrail) {
        const ev = st.nextCandidateEvent || null;
        const evIcons = {
            due_promise: '⏰',
            special_day: '🎂',
            busy_guard: '🛡️',
            follow_up: '💬',
            circadian_care: '🍵',
            life_share: '📱',
            memory_echo: '🧶',
            long_absence_miss: '💗',
        };
        if (ev && ev.category) {
            const icon = evIcons[ev.category] || '✨';
            nextEvBadge.className = ev.recommendSilence ? 'mem-clarity-pill is-fuzzy' : 'mem-clarity-pill is-vivid';
            nextEvBadge.textContent = `${icon} ${ev.label || ev.category}${ev.recommendSilence ? '（建议静默）' : ''}`;
            nextEvSum.textContent = ev.summary || '结合上下文与时间差自动评估主动切口';
        }
        else {
            nextEvBadge.className = 'mem-clarity-pill is-trace';
            nextEvBadge.textContent = '💬 待配置管理员';
            nextEvSum.textContent = '配置管理员 QQ 后将实时展示下一轮主动关怀事件分类';
        }
        const recentEvs = Array.isArray(st.recentProactiveEvents) ? st.recentProactiveEvents : [];
        if (recentEvs.length > 0) {
            const trailStr = recentEvs
                .slice(-3)
                .map((e) => `${evIcons[e.category] || '·'}${e.label || e.category}`)
                .join(' → ');
            recentEvTrail.textContent = `近期已用切口：${trailStr}（自动降权轮换防套路）`;
        }
        else {
            recentEvTrail.textContent = '近期已用切口：暂无已发送主动记录（自动防复读轮换）';
        }
    }
}
function renderOwnerAlarms(st, alarms, now) {
    const alarmListEl = document.getElementById('v2OpAlarmList');
    const logsEl = document.getElementById('v2OpLogs');
    if (alarmListEl) {
        const setAlarmHtml = (html) => typeof patchHtmlIfChanged === 'function'
            ? patchHtmlIfChanged(alarmListEl, html)
            : (alarmListEl.innerHTML = html);
        if (!alarms.length) {
            const emptyHtml = typeof renderAppleEmptyState === 'function'
                ? renderAppleEmptyState({
                    icon: 'clock',
                    title: '暂无进行中的事件闹钟',
                    hint: '私聊约定提醒或互道晚安后自动创建',
                })
                : '<div class="meta">暂无进行中的事件闹钟</div>';
            setAlarmHtml(emptyHtml);
        }
        else {
            const tierBadge = (t) => t === 'high'
                ? '<span class="v2-op-badge is-high">高档</span>'
                : t === 'mid'
                    ? '<span class="v2-op-badge is-mid">中档</span>'
                    : '<span class="v2-op-badge is-low">低档</span>';
            setAlarmHtml(alarms
                .map((a) => {
                const remainText = a.nextFireAt > now
                    ? `${formatOpRemain(a.nextFireAt - now)} 后（${formatOpBjClock(a.nextFireAt)}）`
                    : '即将触发';
                return (`<div class="v2-op-alarm-row">` +
                    `<div class="v2-op-alarm-main">` +
                    `<div class="v2-op-alarm-top">${tierBadge(a.tier)}<strong>${esc(a.title)}</strong><span class="meta">已催 ${a.nagCount || 0}/${a.maxNagCount || 3} 次 · 每 ${a.repeatMin || 20} 分追催</span></div>` +
                    `<div class="meta">下次提醒：${remainText}</div>` +
                    `</div>` +
                    `<button type="button" class="small" data-op-cancel-alarm="${esc(a.id)}">完成/取消</button>` +
                    `</div>`);
            })
                .join(''));
        }
    }
    if (logsEl) {
        const logs = Array.isArray(st.logs) ? st.logs : [];
        logsEl.textContent = logs.length
            ? logs.map((item) => (typeof item === 'string' ? item : item.text)).join('\n')
            : '暂无大白话运行日志（开启开关或点击上方调试按钮后会实时记录）';
    }
}
function renderOwnerSignals(st) {
    const botNote = document.getElementById('v2OpBotAdjustNote');
    const gateBadge = document.getElementById('v2OpGateBadge');
    const gateSum = document.getElementById('v2OpGateSummary');
    const transHint = document.getElementById('v2OpTransientHint');
    if (gateBadge && gateSum && transHint) {
        const dueCount = Number(st.duePromisesCount) || 0;
        const lg = st.localGate || null;
        if (!st.configured) {
            gateBadge.className = 'mem-clarity-pill is-trace';
            gateBadge.textContent = '待配置';
            gateSum.textContent = '配置管理员账号后，忙碌、道别 8h 静默与低精力均在本地 0 Token 短路拦截';
        }
        else if (lg && lg.allowWake === false) {
            const gateMap = {
                busy_guard: '忙碌免打扰拦截',
                bye_quiet: '道别 8h 静默中',
                low_social_energy: '社交精力休整中',
            };
            gateBadge.className = 'mem-clarity-pill is-fuzzy';
            gateBadge.textContent = gateMap[lg.gate] || '0-Token 静默拦截';
            gateSum.textContent = lg.reason || '本地门卫已短路拦截本轮唤醒（0 LLM Token 消耗）';
        }
        else {
            gateBadge.className = 'mem-clarity-pill is-clear';
            gateBadge.textContent = (dueCount) > 0 ? '到期约定优先放行' : '放行就绪 (0 空转)';
            gateSum.textContent = lg?.reason || '当前无忙碌/道别静默阻断，到达排期时间点才会按需唤醒';
        }
        const tsState = st.transientUserState;
        const tsLabel = tsState?.label ? `${tsState.label}（2h 镜像生效中）` : '暂无';
        transHint.textContent = `瞬时状态镜像：${tsLabel} · 到期约定：${dueCount} 项`;
    }
    const recBadge = document.getElementById('v2OpReceptivityBadge');
    const socBar = document.getElementById('v2OpSocialEnergyBar');
    const recHint = document.getElementById('v2OpReceptivityHint');
    if (recBadge && socBar && recHint) {
        const rec = st.receptivity || {};
        const recPct = Math.round((Number(rec.score ?? 0.58) || 0) * 100);
        const mult = Number(rec.intervalMultiplier ?? 1)
            .toFixed(2)
            .replace(/\.00$/, '.0');
        const socPct = Math.round(Math.max(0, Math.min(1, Number(st.socialEnergy ?? 0.88))) * 100);
        const outboxList = Array.isArray(st.thoughtOutbox) ? st.thoughtOutbox : [];
        const pendingThoughts = outboxList.filter((t) => t && (t.state === 'thought' || t.state === 'attempted')).length;
        recBadge.className = recPct >= 50 ? 'mem-clarity-pill is-vivid' : 'mem-clarity-pill is-fuzzy';
        recBadge.textContent = `买账度 ${recPct}% · 间隔 ×${mult}`;
        socBar.style.width = `${Math.max(8, socPct)}%`;
        recHint.textContent = `社交精力 ${socPct}% · 动态未回上限 ${rec.effectiveMaxUnanswered ?? st.maxUnanswered ?? 2} 条 · 念头队列 ${pendingThoughts} 项`;
    }
    const covWarn = document.getElementById('v2OpCoverageWarn');
    if (covWarn) {
        const cov = st.coverage;
        if (cov && !cov.ok) {
            const parts = [];
            if (cov.missingHours?.length)
                parts.push(`漏配小时：${cov.missingHours.map((h) => `${h}:00`).join('、')}`);
            if (cov.overlapHours?.length)
                parts.push(`重叠小时：${cov.overlapHours.map((h) => `${h}:00`).join('、')}`);
            covWarn.textContent = `⚠️ 24 小时时段未完整无缝覆盖（${parts.join('；')}）`;
            covWarn.hidden = false;
        }
        else {
            covWarn.hidden = true;
        }
    }
    if (botNote) {
        botNote.textContent = st.lastBotSlotAdjustNote
            ? `最近 Bot 自动调整：${st.lastBotSlotAdjustNote}`
            : '开启后，Bot 会在聊天中了解你的作息变化时自动微调对应时段权重。';
    }
}
function hydrateOwnerProactiveForm(sched) {
    if (!sched)
        return;
    if (typeof window !== 'undefined')
        window.__opHydratingForm = true;
    fillOwnerSchedule(sched);
}
for (const id of ['v2RepeatChainThreshold', 'v2RepeatChainMaxChars', 'v2RepeatChainAllowInAtOnly']) {
    document.getElementById(id)?.addEventListener('change', async () => {
        if (typeof window !== 'undefined' && window.__v2HydratingForm)
            return;
        const threshEl = document.getElementById('v2RepeatChainThreshold');
        const maxCharsEl = document.getElementById('v2RepeatChainMaxChars');
        const allowAtOnlyEl = document.getElementById('v2RepeatChainAllowInAtOnly');
        if (!threshEl || !maxCharsEl)
            return;
        let threshold = Number(threshEl.value);
        if (!Number.isFinite(threshold))
            threshold = 3;
        threshold = Math.min(10, Math.max(2, Math.round(threshold)));
        let maxChars = Number(maxCharsEl.value);
        if (!Number.isFinite(maxChars))
            maxChars = 40;
        maxChars = Math.min(400, Math.max(10, Math.round(maxChars)));
        const allowInAtOnly = allowAtOnlyEl?.checked === true;
        threshEl.value = String(threshold);
        maxCharsEl.value = String(maxChars);
        try {
            const r = await api('/api/socialV2/config', 'POST', {
                repeatChain: {
                    enabled: document.getElementById('v2RepeatChainEnabled')?.checked !== false,
                    threshold,
                    maxChars,
                    allowInAtOnly,
                },
                activePreset: '',
            });
            if (r?.ok)
                markV2ManualPresetState();
            showConsoleToast(r?.ok
                ? `✅ 跟风复读参数已保存（${threshold} 条 · 最长 ${maxChars} 字${allowInAtOnly ? ' · 仅@群生效' : ''}）`
                : '❌ 保存失败：' + (r?.error || '未知错误'));
        }
        catch (err) {
            showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
        }
    });
}
function collectFpCardConfig(card) {
    const getVal = (field) => card.querySelector(`[data-fp-field="${field}"]`);
    const minMin = Math.max(1, Math.round(Number(getVal('minMin')?.value) || 30));
    const maxMin = Math.max(minMin, Math.round(Number(getVal('maxMin')?.value) || 90));
    const idleMin = Math.max(1, Math.round(Number(getVal('idleMin')?.value) || 15));
    const probability = Math.min(1, Math.max(0, Number(getVal('probability')?.value ?? 0.3)));
    const maxUnanswered = Math.min(10, Math.max(0, Math.round(Number(getVal('maxUnanswered')?.value ?? 2))));
    return {
        enabled: getVal('enabled')?.checked === true,
        checkIntervalMinMs: minMin * 60000,
        checkIntervalMaxMs: maxMin * 60000,
        idleThresholdMs: idleMin * 60000,
        probability,
        maxUnanswered,
        nightQuiet: getVal('nightQuiet')?.checked !== false,
        remark: String(getVal('remark')?.value || '')
            .trim()
            .slice(0, 120),
    };
}
// 一级 4 标签切换（唤醒与频率 / 功能与工具开关 / 高级行为参数 / 求真与骰娘）
var currentV2MainTab = globalThis.currentV2MainTab || 'wake';
var __v2FeatureHubDeferTimer = 0;
function setV2MainTab(targetTab, { animate = true } = {}) {
    const validTabs = ['wake', 'features', 'advanced', 'addons'];
    const prevTab = currentV2MainTab || 'wake';
    const nextTab = validTabs.includes(targetTab) ? targetTab : 'wake';
    const onV2Page = typeof currentConsolePage === 'string' && currentConsolePage === 'social-v2';
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(validTabs, prevTab, nextTab)
        : { dir: 1, span: 1, changed: prevTab !== nextTab };
    currentV2MainTab = nextTab;
    if (__v2FeatureHubDeferTimer) {
        clearTimeout(__v2FeatureHubDeferTimer);
        __v2FeatureHubDeferTimer = 0;
    }
    const gpPage = document.getElementById('v2GroupProactivePage');
    if (gpPage && !gpPage.hidden)
        closeProactiveGroups(false);
    const opPage = document.getElementById('v2OwnerProactivePage');
    if (opPage && !opPage.hidden)
        closeOwnerProactivePage(false);
    const mcPage = document.getElementById('v2MusicConfigPage');
    if (mcPage && !mcPage.hidden) {
        if (typeof closeMusicConfigPage === 'function')
            closeMusicConfigPage(false);
        else
            mcPage.hidden = true;
    }
    document.querySelectorAll('#v2MainTabs [data-v2-main-tab]').forEach((b) => {
        const active = b.dataset.v2MainTab === nextTab;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
    });
    // Read-Before-Write：在下方切换面板 hidden 之前先行读取标签几何信息启动滑块，消除强制同步重排
    document.getElementById('v2MainTabs')?.__lgSeg?.sync();
    const v2Sec = document.getElementById('section-social-v2');
    const addonsNav = document.getElementById('v2AddonsSubTabs');
    const factSec = document.getElementById('section-v2-factcheck');
    const trpgSec = document.getElementById('section-v2-trpg');
    const tabletopSec = document.getElementById('section-v2-tabletop');
    const qzoneSec = document.getElementById('section-v2-qzone');
    const idiomSec = document.getElementById('section-v2-idiom');
    const prevPanels = [];
    document.querySelectorAll('#section-social-v2 [data-v2-panel]').forEach((p) => {
        if (!p.hidden)
            prevPanels.push(p);
    });
    if (factSec && !factSec.hidden)
        prevPanels.push(factSec);
    if (trpgSec && !trpgSec.hidden)
        prevPanels.push(trpgSec);
    if (tabletopSec && !tabletopSec.hidden)
        prevPanels.push(tabletopSec);
    if (qzoneSec && !qzoneSec.hidden)
        prevPanels.push(qzoneSec);
    if (idiomSec && !idiomSec.hidden)
        prevPanels.push(idiomSec);
    let shownPanel = null;
    const showAddons = onV2Page && nextTab === 'addons';
    const activeAddon = typeof currentV2AddonTab === 'string' && currentV2AddonTab ? currentV2AddonTab : 'section-v2-factcheck';
    const shouldAnim = Boolean(animate && onV2Page && motion.changed && typeof window.transitionSubTabPanels === 'function');
    const applyDom = () => {
        if (v2Sec) {
            v2Sec.dataset.activeV2Tab = nextTab;
            v2Sec.classList.toggle('is-addons-only', nextTab === 'addons');
        }
        document.querySelectorAll('#section-social-v2 [data-v2-panel]').forEach((panel) => {
            const match = panel.dataset.v2Panel === nextTab;
            panel.hidden = !match;
            if (match)
                shownPanel = panel;
        });
        if (addonsNav) {
            addonsNav.hidden = !showAddons;
            if (showAddons) {
                addonsNav.querySelectorAll('[data-v2-addon-tab]').forEach((b) => {
                    const on = b.dataset.v2AddonTab === activeAddon;
                    b.classList.toggle('is-active', on);
                    b.setAttribute('aria-selected', String(on));
                });
                if (!addonsNav.__lgSeg && typeof mountLiquidSegmented === 'function') {
                    mountLiquidSegmented(addonsNav, {
                        itemSelector: '[data-v2-addon-tab]',
                        activeClass: 'is-active',
                        onPick: (btn) => {
                            if (btn?.dataset?.v2AddonTab)
                                setV2AddonTab(btn.dataset.v2AddonTab);
                        },
                    });
                }
                addonsNav.__lgSeg?.sync?.({ immediate: true });
            }
        }
        if (factSec)
            factSec.hidden = !(showAddons && activeAddon === 'section-v2-factcheck');
        if (trpgSec)
            trpgSec.hidden = !(showAddons && activeAddon === 'section-v2-trpg');
        if (tabletopSec)
            tabletopSec.hidden = !(showAddons && activeAddon === 'section-v2-tabletop');
        if (qzoneSec)
            qzoneSec.hidden = !(showAddons && activeAddon === 'section-v2-qzone');
        if (idiomSec)
            idiomSec.hidden = !(showAddons && activeAddon === 'section-v2-idiom');
        if (showAddons && activeAddon === 'section-v2-qzone' && typeof loadQzoneStatus === 'function')
            void loadQzoneStatus({ fillForm: true });
        if (nextTab === 'features') {
            const hubBody = document.getElementById('v2HubBody');
            const hasExistingCards = Boolean(hubBody && hubBody.children && hubBody.children.length > 0);
            if (shouldAnim && hasExistingCards) {
                __v2FeatureHubDeferTimer = setTimeout(() => {
                    __v2FeatureHubDeferTimer = 0;
                    if (currentV2MainTab === 'features')
                        renderV2FeatureHub({ animate: false });
                }, 165);
            }
            else {
                renderV2FeatureHub({ animate: false });
            }
            requestAnimationFrame(() => {
                document.getElementById('v2HubTabs')?.__lgSeg?.sync?.({ immediate: true });
            });
        }
    };
    if (shouldAnim) {
        window.transitionSubTabPanels({
            prevEls: prevPanels,
            nextEls: () => showAddons
                ? [factSec, qzoneSec, trpgSec, tabletopSec, idiomSec].filter((el) => Boolean(el))
                : [shownPanel].filter((el) => Boolean(el)),
            dir: motion.dir,
            span: motion.span,
            hostCard: null,
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
}
var pageSubTabState = globalThis.pageSubTabState || {};
var PAGE_SUBTAB_GROUPS = {
    sessions: {
        navId: 'sessionsJumpNav',
        defaultTab: 'section-sessions',
        tabs: {
            'section-sessions': ['section-whitelist-hub', 'section-sessions'],
            'section-remote-task': ['section-remote-task'],
            'section-join-requests': ['section-join-requests'],
            'section-bot-permissions': ['section-bot-permissions'],
            'section-security': ['section-security'],
            'section-sessions-v2-tools': ['section-sessions-v2-tools'],
            'section-token': ['section-token'],
            'section-generic-channel': ['section-generic-channel'],
        },
    },
    bilibili: {
        navId: 'biliJumpNav',
        defaultTab: 'section-bili-config',
        tabs: {
            'section-bili-config': ['section-bili-auth', 'section-bili-config'],
            'section-bili-roam': ['section-bili-roam'],
            'section-bili-test-dm': ['section-bili-test-dm', 'section-bili-test-video'],
        },
    },
    douyin: {
        navId: 'douyinJumpNav',
        defaultTab: 'section-douyin-now',
        tabs: {
            'section-douyin-now': ['section-douyin-browser', 'section-douyin-now', 'section-douyin-config'],
            'section-douyin-social': ['section-douyin-social'],
            'section-douyin-report': ['section-douyin-report'],
        },
    },
    ncm: {
        navId: 'ncmJumpNav',
        defaultTab: 'section-ncm-stage',
        tabs: {
            'section-ncm-stage': ['section-ncm-stage', 'section-ncm-account', 'section-ncm-room'],
            'section-ncm-config': ['section-ncm-config'],
            'section-ncm-cards': ['section-ncm-cards'],
        },
    },
    memory: {
        navId: 'memoryJumpNav',
        defaultTab: 'section-sqlite-memory',
        tabs: {
            'section-sqlite-memory': ['section-sqlite-memory'],
            'section-shared-memory': ['section-shared-memory'],
            'section-semantic-aux': ['section-semantic-aux'],
        },
    },
    operations: {
        navId: 'opsJumpNav',
        defaultTab: 'section-doctor',
        tabs: {
            'section-doctor': ['section-doctor'],
            'section-test-send': ['section-test-send'],
            'section-maintenance': ['section-maintenance', 'section-media-limits'],
            'section-extensions': ['section-extensions'],
            'section-sidebar-customizer': ['section-sidebar-customizer'],
        },
    },
    access: {
        navId: 'accessJumpNav',
        defaultTab: 'section-remote-task',
        tabs: {
            'section-remote-task': ['section-remote-task'],
            'section-join-requests': ['section-join-requests'],
            'section-bot-permissions': ['section-bot-permissions'],
            'section-security': ['section-security'],
            'section-token': ['section-token'],
            'section-generic-channel': ['section-generic-channel'],
        },
    },
};
// 初次进入（含深链接）和子页切换走同一路径，只读取当前显示的设置。
function hydrateSessionsSettingsTab(activeTab = pageSubTabState.sessions) {
    if (activeTab === 'section-bot-permissions' && typeof loadBotPermissions === 'function') {
        void loadBotPermissions({ ifNeeded: true });
    }
    else if (activeTab === 'section-generic-channel' && typeof loadGenericChannelConfig === 'function') {
        void loadGenericChannelConfig({ ifNeeded: true });
    }
}
function applyPageSubTab(page, targetId, { animate = false } = {}) {
    if (page === 'onboarding') {
        if (targetId && typeof window.setOnboardingSubTab === 'function') {
            window.setOnboardingSubTab(targetId);
        }
        else if (typeof window.syncOnboardingSectionVisibility === 'function') {
            window.syncOnboardingSectionVisibility();
        }
        return;
    }
    const spec = PAGE_SUBTAB_GROUPS[page];
    if (!spec)
        return;
    const allIds = Array.from(new Set(Object.values(spec.tabs).flat()));
    const onPage = typeof currentConsolePage === 'string' && currentConsolePage === page;
    const nav = document.getElementById(spec.navId);
    if (!onPage) {
        if (nav)
            nav.hidden = true;
        for (const id of allIds) {
            const el = document.getElementById(id);
            if (el)
                el.hidden = true;
        }
        if (page === 'sessions') {
            const saveBar = document.getElementById('wlSaveBar');
            if (saveBar)
                saveBar.hidden = true;
        }
        return;
    }
    const prevTab = pageSubTabState[page] || spec.defaultTab;
    const activeTab = targetId && Object.hasOwn(spec.tabs, targetId)
        ? targetId
        : pageSubTabState[page] && Object.hasOwn(spec.tabs, pageSubTabState[page])
            ? pageSubTabState[page]
            : spec.defaultTab;
    const tabKeys = Object.keys(spec.tabs);
    const motion = typeof window.resolveTabDirection === 'function'
        ? window.resolveTabDirection(tabKeys, prevTab, activeTab)
        : { dir: 1, span: 1, changed: prevTab !== activeTab };
    pageSubTabState[page] = activeTab;
    const visibleSet = new Set(spec.tabs[activeTab] || []);
    if (nav) {
        nav.hidden = false;
        nav.querySelectorAll('[data-jump-target]').forEach((b) => {
            const on = b.dataset.jumpTarget === activeTab;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-selected', String(on));
        });
        nav.__lgSeg?.sync?.();
    }
    const prevShownEls = allIds
        .map((id) => document.getElementById(id))
        .filter((el) => Boolean(el && !el.hidden && (!el.dataset?.page || el.dataset.page === page)));
    const shownEls = [];
    const applyDom = () => {
        for (const id of allIds) {
            const el = document.getElementById(id);
            if (!el || (el.dataset?.page && el.dataset.page !== page))
                continue;
            const show = visibleSet.has(id);
            el.hidden = !show;
            if (show)
                shownEls.push(el);
        }
        if (page === 'sessions') {
            const saveBar = document.getElementById('wlSaveBar');
            if (saveBar)
                saveBar.hidden = activeTab !== 'section-sessions';
            if (activeTab === 'section-sessions-v2-tools') {
                const det = document.querySelector('#section-sessions-v2-tools details');
                if (det)
                    det.open = true;
            }
        }
    };
    if (animate && motion.changed && typeof window.transitionSubTabPanels === 'function') {
        window.transitionSubTabPanels({
            prevEls: prevShownEls,
            nextEls: () => shownEls,
            dir: motion.dir,
            span: motion.span,
            animate: true,
            applyVisibility: applyDom,
        });
    }
    else {
        applyDom();
    }
    if (typeof window.syncLiquidBottomDock === 'function') {
        window.syncLiquidBottomDock(typeof currentConsolePage === 'string' ? currentConsolePage : page);
    }
    if (page === 'sessions')
        hydrateSessionsSettingsTab(activeTab);
    if (page === 'memory') {
        if (activeTab === 'section-semantic-aux' && typeof loadSemanticAuxPanel === 'function') {
            void loadSemanticAuxPanel();
        }
        else if (activeTab === 'section-sqlite-memory') {
            requestAnimationFrame(() => {
                document.getElementById('memMainTabs')?.__lgSeg?.sync?.({ immediate: true });
                if (typeof memUiState !== 'undefined' &&
                    memUiState.topTab === 'starmap' &&
                    typeof loadMemStarmapTab === 'function') {
                    const cv = document.getElementById('memStarmapCanvas');
                    if (cv &&
                        typeof memStarmapState !== 'undefined' &&
                        !memStarmapState.nodes.length &&
                        !memStarmapState.reqSeq) {
                        void loadMemStarmapTab();
                    }
                    else if (typeof window.ensureMemStarmapAnimLoop === 'function') {
                        drawMemStarmapFrame();
                        window.ensureMemStarmapAnimLoop();
                    }
                    else if (typeof drawMemStarmapFrame === 'function') {
                        drawMemStarmapFrame();
                    }
                }
            });
        }
    }
}
window.syncActivePageSubTabs = function (page) {
    if (typeof window.syncOnboardingSectionVisibility === 'function') {
        window.syncOnboardingSectionVisibility();
    }
    if (page && page !== 'onboarding') {
        applyPageSubTab(page, pageSubTabState[page] || '', { animate: false });
    }
};
window.revealSectionInSubTabs = function (page, sectionOrTargetId) {
    if (!page || !sectionOrTargetId) {
        window.syncActivePageSubTabs?.(page);
        return;
    }
    if (page === 'onboarding') {
        const validOb = new Set([
            'section-onboarding-status',
            'section-onboarding-step2',
            'section-onboarding-launcher',
            'section-onboarding-wechat-dual',
            'section-onboarding-checklist',
        ]);
        const obTab = validOb.has(sectionOrTargetId) ? sectionOrTargetId : 'section-onboarding-status';
        if (typeof window.setOnboardingSubTab === 'function')
            window.setOnboardingSubTab(obTab, { animate: false });
        return;
    }
    if (page === 'social-v2') {
        if (sectionOrTargetId === 'section-v2-factcheck' ||
            sectionOrTargetId === 'section-v2-trpg' ||
            sectionOrTargetId === 'section-v2-tabletop' ||
            sectionOrTargetId === 'section-v2-qzone' ||
            sectionOrTargetId === 'section-v2-idiom') {
            currentV2AddonTab = sectionOrTargetId;
            setV2MainTab('addons', { animate: false });
        }
        return;
    }
    const spec = PAGE_SUBTAB_GROUPS[page];
    if (!spec)
        return;
    let matchedTab = Object.hasOwn(spec.tabs, sectionOrTargetId) ? sectionOrTargetId : '';
    if (!matchedTab) {
        for (const [tabKey, ids] of Object.entries(spec.tabs)) {
            if (ids.includes(sectionOrTargetId)) {
                matchedTab = tabKey;
                break;
            }
        }
    }
    applyPageSubTab(page, matchedTab || spec.defaultTab, { animate: false });
};
window.applyPageSubTab = applyPageSubTab;
window.setV2MainTab = setV2MainTab;
document.getElementById('v2OpMasterSwitch')?.addEventListener('change', async (ev) => {
    const input = ev.target;
    if (input.__lgSaving)
        return;
    const on = input.checked;
    input.__lgSaving = true;
    const swWrap = input.closest('label.v2-switch');
    swWrap?.classList.add('is-toggle-saving');
    try {
        const r = await api('/api/socialV2/config', 'POST', {
            proactive: { ownerPrivateEnabled: on },
            activePreset: '',
        });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        const srcEl = document.getElementById('v2ProactiveOwnerPrivate');
        if (srcEl)
            srcEl.checked = on;
        const resolvedPreset = typeof r?.config?.activePreset === 'string' ? r.config.activePreset : '';
        if (typeof syncV2PresetCards === 'function')
            syncV2PresetCards(resolvedPreset);
        else
            markV2ManualPresetState();
        await fetchOwnerProactiveStatus({ hydrateForm: false });
        showConsoleToast(on ? '✅ 已开启管理员私聊主动搭话' : '⏸ 已关闭管理员私聊主动搭话');
    }
    catch (err) {
        input.checked = !on;
        window.__lgToggleEngine?.syncInput?.(input);
        showConsoleToast('❌ 开关保存失败：' + (err?.message ?? err));
    }
    finally {
        input.__lgSaving = false;
        swWrap?.classList.remove('is-toggle-saving');
    }
});
