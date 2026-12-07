// ── 刷抖音（专用 Edge/Chrome CDP + 故事板/听对白 + 静默最小化 + 站内受控社交） ──
let dyFormLoaded = false;

function renderDouyinNavBadge(data) {
  const badge = document.getElementById('navDouyinBadge');
  if (!badge) return;
  if (data?.watch?.running) {
    badge.textContent = '刷片中';
  } else if (data?.runtime?.connected) {
    badge.textContent = data?.runtime?.windowState === 'minimized' ? '后台刷' : '已就绪';
  } else {
    badge.textContent = '空闲';
  }
}

function renderDouyinAudioResult(audio) {
  const box = document.getElementById('dyAudioResultBox');
  if (!box) return;
  if (!audio || !audio.filePath) {
    box.hidden = true;
    return;
  }
  const kb = Math.max(1, Math.round((Number(audio.bytes) || 0) / 1024));
  const lines = [
    `<div><b>🔊 最近录制音轨：</b>${esc(audio.durationSec || 8)} 秒 (${esc(kb)} KB) · <code>${esc(audio.filePath)}</code></div>`,
  ];
  if (audio.transcript) {
    lines.push(`<div><b>🎙️ 语音转写：</b>${esc(audio.transcript)}</div>`);
  } else {
    lines.push('<div class="meta">未启用外部转写服务；对话中的 Gemini 可直接通过 <code>read_file</code> 原生听取此音轨对白与背景音。</div>');
  }
  box.innerHTML = lines.join('');
  box.hidden = false;
}

function renderDouyinStatus(data, { fillForm = false } = {}) {
  renderDouyinNavBadge(data);
  const cfg = data?.config || {};
  const rt = data?.runtime || {};
  const watch = data?.watch || {};
  const st = rt.state || watch.lastState || null;
  const ledger = watch.ledger || {};

  const connBadge = document.getElementById('dyConnBadge');
  if (connBadge) {
    if (rt.connected) {
      const winText = rt.windowState === 'minimized' ? ' · 已最小化' : '';
      connBadge.textContent = `已连接 (${rt.browserName || 'Edge/Chrome'} :${rt.debugPort || 9322}${winText})`;
      connBadge.className = 'pill g';
    } else {
      connBadge.textContent = '未启动';
      connBadge.className = 'pill';
    }
  }

  const metaEl = document.getElementById('dyBrowserMeta');
  if (metaEl) {
    const avail = rt.browserAvailable
      ? `本机可用浏览器：${rt.browserName}`
      : '未自动探测到 Edge/Chrome，请在下方手动指定路径';
    const errPart = rt.lastError ? ` · 上次提示：${rt.lastError}` : '';
    metaEl.textContent = `${avail} · 独立资料目录已启用${errPart}`;
  }

  const watchBadge = document.getElementById('dyWatchBadge');
  if (watchBadge) {
    if (watch.running) {
      const min = Math.floor((watch.remainSec || 0) / 60);
      const sec = (watch.remainSec || 0) % 60;
      watchBadge.textContent = `自主观看中 · 剩余 ${min}分${String(sec).padStart(2, '0')}秒`;
      watchBadge.className = 'pill g';
    } else if (watch.stopReason) {
      watchBadge.textContent = '已停止';
      watchBadge.className = 'pill y';
    } else {
      watchBadge.textContent = '空闲';
      watchBadge.className = 'pill';
    }
  }

  const winBadge = document.getElementById('dyWindowBadge');
  if (winBadge) {
    winBadge.textContent = watch.withinBeijingWindow
      ? `当前在允许时段内 (${cfg.allowedStartHour ?? 8}:00~${cfg.allowedEndHour ?? 23}:59)`
      : `当前不在允许时段内 (${cfg.allowedStartHour ?? 8}:00~${cfg.allowedEndHour ?? 23}:59)`;
    winBadge.className = watch.withinBeijingWindow ? 'pill g' : 'pill y';
  }

  const keyBadge = document.getElementById('dyTranscribeKeyStatus');
  if (keyBadge) {
    keyBadge.textContent = cfg.hasTranscribeApiKey ? '已保存 Key' : '未配置 Key';
    keyBadge.className = cfg.hasTranscribeApiKey ? 'pill g' : 'pill';
  }

  const pauseBadge = document.getElementById('dySocialPauseBadge');
  const clearPauseBtn = document.getElementById('dyClearPauseBtn');
  if (pauseBadge) {
    if (ledger.pausedReason) {
      pauseBadge.textContent = '⚠️ 已熔断暂停';
      pauseBadge.className = 'pill y';
    } else {
      pauseBadge.textContent = '账本正常';
      pauseBadge.className = 'pill g';
    }
  }
  if (clearPauseBtn) {
    clearPauseBtn.hidden = !ledger.pausedReason;
  }

  const ledgerBox = document.getElementById('dyLedgerSummary');
  if (ledgerBox) {
    const lines = [
      `<b>今日账本 (${esc(ledger.dateStr || '--')})：</b>`
      + `转发 ${ledger.forwards || 0}/${cfg.dailyForwardLimit ?? 3} · `
      + `续火花 ${ledger.sparks || 0}/${cfg.dailySparkLimit ?? 2} · `
      + `私信回复 ${ledger.replies || 0}/${cfg.dailyReplyLimit ?? 20} · `
      + `公开评论 ${ledger.comments || 0}/${cfg.dailyCommentLimit ?? 5}（累计已评 ${ledger.commentedCount || 0} 条视频）`,
    ];
    if (ledger.pausedReason) {
      lines.push(`<div style="color:#f59e0b">⚠️ 熔断原因：${esc(ledger.pausedReason)}</div>`);
    }
    const recs = Array.isArray(ledger.records) ? ledger.records.slice(0, 5) : [];
    if (recs.length) {
      lines.push('<div class="meta">最近外发：' + recs.map((r) => {
        const who = r.recipient || r.videoId || '';
        return `${esc(r.type)}:${esc(who)}`;
      }).join(' | ') + '</div>');
    }
    ledgerBox.innerHTML = lines.join('');
  }

  const vidEl = document.getElementById('dyCurrentVideoInfo');
  if (vidEl) {
    if (st && (st.url || st.title)) {
      const parts = [
        `<div><b>标题：</b>${esc(st.title || st.pageTitle || '未知标题')}</div>`,
        `<div><b>作者：</b>${esc(st.author || '未知')} · <b>播放：</b>${st.paused ? '已暂停' : '播放中'}${st.muted ? '（静音）' : ''} · ${st.currentTime || 0}s / ${st.duration || 0}s</div>`,
      ];
      if (st.canonicalUrl) parts.push(`<div><b>链接：</b>${esc(st.canonicalUrl)}</div>`);
      if (Array.isArray(st.danmaku) && st.danmaku.length) {
        parts.push(`<div><b>可见弹幕：</b>${esc(st.danmaku.slice(0, 6).join(' / '))}</div>`);
      }
      if (st.captchaDetected) parts.push('<div style="color:#f59e0b">⚠️ 检测到安全验证弹窗，请在专用浏览器手动完成后继续</div>');
      if (st.loginRequired) parts.push('<div style="color:#f59e0b">⚠️ 检测到登录提示，请在专用浏览器手动扫码登录</div>');
      if (watch.lastDecision?.comment) {
        parts.push(`<div><b>猫猫点评：</b>${esc(watch.lastDecision.comment)}</div>`);
      }
      vidEl.innerHTML = parts.join('');
    } else {
      vidEl.textContent = watch.stopReason
        ? `当前未连接视频页（上次停止原因：${watch.stopReason}）`
        : '尚未连接到抖音页面。点击「打开专用抖音浏览器」或「抓 6 格故事板」即可读取实时标题、作者与可见弹幕。';
    }
  }

  const sbWrap = document.getElementById('dyStoryboardWrap');
  const sbImg = document.getElementById('dyStoryboardImg');
  const sbCap = document.getElementById('dyStoryboardCaption');
  if (sbWrap && sbImg) {
    const b64 = watch.lastStoryboardBase64;
    if (b64) {
      sbImg.src = `data:image/jpeg;base64,${b64}`;
      if (sbCap) sbCap.textContent = `最近故事板快照 · 步骤 #${watch.stepsDone || 0}`;
      sbWrap.hidden = false;
    } else {
      sbWrap.hidden = true;
    }
  }

  renderDouyinAudioResult(watch.lastAudio);

  const intBox = document.getElementById('dyInterestsBox');
  if (intBox) {
    const interests = Array.isArray(watch.interests) ? watch.interests : [];
    intBox.innerHTML = interests.length
      ? `<b>兴趣画像：</b>${interests.map((it) => `<span class="mem-tag-chip">${esc(it.topic)} (${it.score})</span>`).join(' ')}`
      : '暂无积累兴趣标签，观看后自动根据停留与点评沉淀。';
  }

  const histBox = document.getElementById('dyHistoryList');
  if (histBox) {
    const hist = Array.isArray(watch.history) ? watch.history : [];
    histBox.innerHTML = hist.length
      ? hist.map((h) => {
        const t = h.ts ? new Date(h.ts).toLocaleTimeString('zh-CN', { hour12: false }) : '';
        const sig = h.signal === 'like' ? '👍' : (h.signal === 'dislike' ? '⏭️' : '👀');
        return `<div style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,0.16)"><div>${sig} <b>${esc(h.title)}</b>${h.author ? ` · ${esc(h.author)}` : ''} <span class="meta">${esc(t)}</span></div>${h.comment ? `<div class="meta">感想：${esc(h.comment)}</div>` : ''}${h.url ? `<div class="meta">${esc(h.url)}</div>` : ''}</div>`;
      }).join('')
      : '<span class="meta">暂无观看记录</span>';
  }

  if (fillForm || !dyFormLoaded) {
    dyFormLoaded = true;
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    const setVal = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined) el.value = String(v); };
    setChk('dyEnabled', cfg.enabled !== false);
    setChk('dyMuteOnLaunch', cfg.muteOnLaunch !== false);
    setChk('dySilentMinimize', cfg.silentMinimize === true);
    setChk('dyAudioEnabled', cfg.audioEnabled !== false);
    setChk('dySyncSharedMem', cfg.syncToSharedMemory !== false);
    setVal('dyAllowedStartHour', cfg.allowedStartHour ?? 8);
    setVal('dyAllowedEndHour', cfg.allowedEndHour ?? 23);
    setVal('dySessionMinutes', cfg.sessionMinutes ?? 10);
    setVal('dyStepIntervalSec', cfg.stepIntervalSec ?? 18);
    setVal('dyDebugPort', cfg.debugPort ?? 9322);
    setVal('dyBrowserPath', cfg.browserPath || '');
    setVal('dyTranscribeBaseUrl', cfg.transcribeBaseUrl || '');
    setVal('dyTranscribeApiKey', '');
    setChk('dyClearTranscribeKey', false);
    setVal('dyTranscribeModel', cfg.transcribeModel || 'whisper-1');

    setVal('dyAllowedFriends', Array.isArray(cfg.allowedFriends) ? cfg.allowedFriends.join(', ') : '');
    setChk('dyAllowForwardVideo', cfg.allowForwardVideo === true);
    setVal('dyDailyForwardLimit', cfg.dailyForwardLimit ?? 3);
    setChk('dyAllowSparkGreeting', cfg.allowSparkGreeting === true);
    setVal('dyDailySparkLimit', cfg.dailySparkLimit ?? 2);
    setChk('dyAllowAutoReply', cfg.allowAutoReply === true);
    setVal('dyDailyReplyLimit', cfg.dailyReplyLimit ?? 20);
    setChk('dyAllowPublicComment', cfg.allowPublicComment === true);
    setVal('dyDailyCommentLimit', cfg.dailyCommentLimit ?? 5);
  }
}

async function refreshDouyinAdmin({ fillForm = false } = {}) {
  try {
    const r = await api('/api/douyin/status');
    if (r && r.ok) renderDouyinStatus(r, { fillForm });
  } catch {}
}

async function saveDouyinConfig(triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  const msgEl = document.getElementById('dyConfigMsg');
  try {
    const body = {
      enabled: Boolean(document.getElementById('dyEnabled')?.checked),
      muteOnLaunch: Boolean(document.getElementById('dyMuteOnLaunch')?.checked),
      silentMinimize: Boolean(document.getElementById('dySilentMinimize')?.checked),
      audioEnabled: Boolean(document.getElementById('dyAudioEnabled')?.checked),
      syncToSharedMemory: Boolean(document.getElementById('dySyncSharedMem')?.checked),
      allowedStartHour: Number(document.getElementById('dyAllowedStartHour')?.value ?? 8),
      allowedEndHour: Number(document.getElementById('dyAllowedEndHour')?.value ?? 23),
      sessionMinutes: Number(document.getElementById('dySessionMinutes')?.value ?? 10),
      stepIntervalSec: Number(document.getElementById('dyStepIntervalSec')?.value ?? 18),
      debugPort: Number(document.getElementById('dyDebugPort')?.value ?? 9322),
      browserPath: document.getElementById('dyBrowserPath')?.value?.trim() || '',
      transcribeBaseUrl: document.getElementById('dyTranscribeBaseUrl')?.value?.trim() || '',
      transcribeApiKey: (document.getElementById('dyTranscribeApiKey')?.value?.trim() || ''),
      clearTranscribeApiKey: Boolean(document.getElementById('dyClearTranscribeKey')?.checked),
      transcribeModel: document.getElementById('dyTranscribeModel')?.value?.trim() || 'whisper-1',
      allowedFriends: document.getElementById('dyAllowedFriends')?.value || '',
      allowForwardVideo: Boolean(document.getElementById('dyAllowForwardVideo')?.checked),
      dailyForwardLimit: Number(document.getElementById('dyDailyForwardLimit')?.value ?? 3),
      allowSparkGreeting: Boolean(document.getElementById('dyAllowSparkGreeting')?.checked),
      dailySparkLimit: Number(document.getElementById('dyDailySparkLimit')?.value ?? 2),
      allowAutoReply: Boolean(document.getElementById('dyAllowAutoReply')?.checked),
      dailyReplyLimit: Number(document.getElementById('dyDailyReplyLimit')?.value ?? 20),
      allowPublicComment: Boolean(document.getElementById('dyAllowPublicComment')?.checked),
      dailyCommentLimit: Number(document.getElementById('dyDailyCommentLimit')?.value ?? 5),
    };
    const r = await api('/api/douyin/config', 'POST', body);
    if (r?.ok) {
      renderDouyinStatus(r, { fillForm: true });
      if (msgEl) { msgEl.textContent = '✅ 已保存'; msgEl.className = 'meta ok'; }
      showConsoleToast('✅ 刷抖音设置已保存');
    } else {
      if (msgEl) { msgEl.textContent = '❌ ' + (r?.error || '保存失败'); msgEl.className = 'meta err'; }
      showConsoleToast('❌ ' + (r?.error || '保存失败'));
    }
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function runDouyinAction(action, extra = {}) {
  const r = await api('/api/douyin/action', 'POST', { action, ...extra });
  if (r && r.ok) {
    if (action === 'observe' && r.result?.storyboardBase64) {
      const sbWrap = document.getElementById('dyStoryboardWrap');
      const sbImg = document.getElementById('dyStoryboardImg');
      const sbCap = document.getElementById('dyStoryboardCaption');
      if (sbWrap && sbImg) {
        sbImg.src = `data:${r.result.mimeType || 'image/jpeg'};base64,${r.result.storyboardBase64}`;
        if (sbCap) sbCap.textContent = `刚刚抓取 ${r.result.frameCount || 1} 格${r.result.fallbackScreenshot ? '（页面截图兜底）' : '（视频故事板）'}`;
        sbWrap.hidden = false;
      }
    }
    if (action === 'listen' && r.result) {
      renderDouyinAudioResult(r.result);
      showConsoleToast(r.result.transcript ? '🔊 音轨采集并转写完成' : '🔊 音轨已录制落盘，可供 Gemini 原生收听');
    }
    if (action === 'minimize') showConsoleToast('🔽 已静默最小化专用浏览器窗口');
    if (action === 'restore') showConsoleToast('🔼 已还原专用浏览器窗口');
    if (action === 'contacts') {
      const hint = document.getElementById('dyContactsHint');
      const contacts = Array.isArray(r.result?.contacts) ? r.result.contacts : [];
      if (hint) {
        hint.innerHTML = contacts.length
          ? '<b>可见联系人（点击添加到白名单）：</b>' + contacts.map((name) => `<button type="button" class="small" style="margin:2px 4px 2px 0" data-dy-add-friend="${esc(name)}">+ ${esc(name)}</button>`).join('')
          : '未在当前页面读到私信联系人，请先在专用浏览器中登录并打开私信列表。';
        hint.querySelectorAll('[data-dy-add-friend]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const input = document.getElementById('dyAllowedFriends');
            if (!input) return;
            const cur = String(input.value || '').split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);
            const name = btn.dataset.dyAddFriend || '';
            if (name && !cur.includes(name) && cur.length < 10) {
              cur.push(name);
              input.value = cur.join(', ');
            }
          });
        });
      }
    }
    if (action === 'search' && r.result?.results) {
      const box = document.getElementById('dySearchResults');
      if (box) {
        const list = r.result.results;
        box.innerHTML = list.length
          ? list.slice(0, 6).map((item) => `<div style="margin-top:4px"><button type="button" class="small" data-dy-open-idx="${item.index}">打开</button> ${esc(item.title)}</div>`).join('')
          : '未找到可见视频结果，请确认专用浏览器已完成抖音登录/验证。';
        box.querySelectorAll('[data-dy-open-idx]').forEach((btn) => {
          btn.addEventListener('click', () => void runDouyinAction('open_video', { index: Number(btn.dataset.dyOpenIdx) }));
        });
      }
    }
    await refreshDouyinAdmin({ fillForm: false });
    return r;
  }
  showConsoleToast('❌ 操作失败：' + (r?.error || '未知错误'));
  await refreshDouyinAdmin({ fillForm: false });
  return null;
}

document.getElementById('dyOpenBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/douyin/open', 'POST', { pauseOnOpen: true });
    if (r?.ok) {
      showConsoleToast('🌐 已打开专用抖音浏览器（入口视频默认暂停，请手动扫码登录或验证）');
      await refreshDouyinAdmin({ fillForm: false });
    } else {
      showConsoleToast('❌ ' + (r?.error || '打开失败'));
    }
  } catch (err) {
    showConsoleToast('❌ ' + (err?.message ?? err));
  } finally {
    this.disabled = false;
  }
});

document.getElementById('dyRefreshBtn')?.addEventListener('click', () => void refreshDouyinAdmin({ fillForm: false }));

document.getElementById('dyCloseBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    await api('/api/douyin/close', 'POST', {});
    showConsoleToast('⏹ 已关闭专用抖音浏览器');
    await refreshDouyinAdmin({ fillForm: false });
  } finally {
    this.disabled = false;
  }
});

document.getElementById('dyPrevBtn')?.addEventListener('click', () => void runDouyinAction('previous'));
document.getElementById('dyPlayBtn')?.addEventListener('click', () => void runDouyinAction('play'));
document.getElementById('dyPauseBtn')?.addEventListener('click', () => void runDouyinAction('pause'));
document.getElementById('dyNextBtn')?.addEventListener('click', () => void runDouyinAction('next'));
document.getElementById('dyObserveBtn')?.addEventListener('click', () => void runDouyinAction('observe', { seconds: 3, frames: 6 }));
document.getElementById('dyListenBtn')?.addEventListener('click', () => void runDouyinAction('listen', { seconds: 8 }));
document.getElementById('dyMinimizeBtn')?.addEventListener('click', () => void runDouyinAction('minimize'));
document.getElementById('dyRestoreBtn')?.addEventListener('click', () => void runDouyinAction('restore'));

document.getElementById('dySearchBtn')?.addEventListener('click', () => {
  const q = document.getElementById('dySearchInput')?.value?.trim() || '';
  if (!q) { showConsoleToast('请输入搜索关键词'); return; }
  void runDouyinAction('search', { query: q });
});

document.getElementById('dySaveCfgBtn')?.addEventListener('click', function () {
  void saveDouyinConfig(this);
});
document.getElementById('dySaveSocialBtn')?.addEventListener('click', function () {
  void saveDouyinConfig(this);
});
document.getElementById('dyLoadContactsBtn')?.addEventListener('click', () => void runDouyinAction('contacts'));
document.getElementById('dyClearPauseBtn')?.addEventListener('click', async () => {
  await runDouyinAction('clear_pause');
  showConsoleToast('🔓 已解除站内外发熔断暂停');
});
document.getElementById('dyTestForwardBtn')?.addEventListener('click', () => {
  const recipientName = document.getElementById('dyTestFriendInput')?.value?.trim() || '';
  if (!recipientName) { showConsoleToast('请先填写白名单好友昵称'); return; }
  void runDouyinAction('forward', { recipientName });
});
document.getElementById('dyTestSparkBtn')?.addEventListener('click', () => {
  const recipientName = document.getElementById('dyTestFriendInput')?.value?.trim() || '';
  const text = document.getElementById('dyTestSparkText')?.value?.trim() || '';
  if (!recipientName) { showConsoleToast('请先填写白名单好友昵称'); return; }
  void runDouyinAction('spark', { recipientName, text });
});
document.getElementById('dyTestCommentBtn')?.addEventListener('click', () => {
  const text = document.getElementById('dyTestCommentInput')?.value?.trim() || '';
  if (!text) { showConsoleToast('请先填写公开评论内容'); return; }
  void runDouyinAction('comment', { text });
});

document.getElementById('dyStartWatchBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/douyin/watch/start', 'POST', {});
    if (r?.ok) {
      showConsoleToast('▶ 已开始有限自主刷抖音');
      await refreshDouyinAdmin({ fillForm: false });
    } else {
      showConsoleToast('❌ ' + (r?.error || '启动失败'));
    }
  } catch (err) {
    showConsoleToast('❌ ' + (err?.message ?? err));
  } finally {
    this.disabled = false;
  }
});

document.getElementById('dyStopWatchBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    await api('/api/douyin/watch/stop', 'POST', {});
    showConsoleToast('⏹ 已停止自主刷抖音');
    await refreshDouyinAdmin({ fillForm: false });
  } finally {
    this.disabled = false;
  }
});

document.getElementById('dyReportBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  try {
    const r = await api('/api/douyin/report/generate', 'POST', {});
    const box = document.getElementById('dyReportBox');
    if (r?.ok && r.report && box) {
      box.textContent = r.report.markdown || '';
      box.hidden = false;
      showConsoleToast(`📝 已生成今日观看日报（共 ${r.report.count || 0} 条记录）`);
    }
  } finally {
    this.disabled = false;
  }
});
