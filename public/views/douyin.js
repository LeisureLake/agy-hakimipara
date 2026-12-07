// ── 刷抖音（专用 Edge/Chrome CDP + 故事板看图 + 限时自主观看 + 每日日报） ──
let dyFormLoaded = false;

function renderDouyinNavBadge(data) {
  const badge = document.getElementById('navDouyinBadge');
  if (!badge) return;
  if (data?.watch?.running) {
    badge.textContent = '刷片中';
  } else if (data?.runtime?.connected) {
    badge.textContent = '已就绪';
  } else {
    badge.textContent = '空闲';
  }
}

function renderDouyinStatus(data, { fillForm = false } = {}) {
  renderDouyinNavBadge(data);
  const cfg = data?.config || {};
  const rt = data?.runtime || {};
  const watch = data?.watch || {};
  const st = rt.state || watch.lastState || null;

  const connBadge = document.getElementById('dyConnBadge');
  if (connBadge) {
    if (rt.connected) {
      connBadge.textContent = `已连接 (${rt.browserName || 'Edge/Chrome'} :${rt.debugPort || 9322})`;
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
    setChk('dySyncSharedMem', cfg.syncToSharedMemory !== false);
    setVal('dyAllowedStartHour', cfg.allowedStartHour ?? 8);
    setVal('dyAllowedEndHour', cfg.allowedEndHour ?? 23);
    setVal('dySessionMinutes', cfg.sessionMinutes ?? 10);
    setVal('dyStepIntervalSec', cfg.stepIntervalSec ?? 18);
    setVal('dyDebugPort', cfg.debugPort ?? 9322);
    setVal('dyBrowserPath', cfg.browserPath || '');
  }
}

async function refreshDouyinAdmin({ fillForm = false } = {}) {
  try {
    const r = await api('/api/douyin/status');
    if (r && r.ok) renderDouyinStatus(r, { fillForm });
  } catch {}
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

document.getElementById('dySearchBtn')?.addEventListener('click', () => {
  const q = document.getElementById('dySearchInput')?.value?.trim() || '';
  if (!q) { showConsoleToast('请输入搜索关键词'); return; }
  void runDouyinAction('search', { query: q });
});

document.getElementById('dySaveCfgBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  const msgEl = document.getElementById('dyConfigMsg');
  try {
    const body = {
      enabled: Boolean(document.getElementById('dyEnabled')?.checked),
      muteOnLaunch: Boolean(document.getElementById('dyMuteOnLaunch')?.checked),
      syncToSharedMemory: Boolean(document.getElementById('dySyncSharedMem')?.checked),
      allowedStartHour: Number(document.getElementById('dyAllowedStartHour')?.value ?? 8),
      allowedEndHour: Number(document.getElementById('dyAllowedEndHour')?.value ?? 23),
      sessionMinutes: Number(document.getElementById('dySessionMinutes')?.value ?? 10),
      stepIntervalSec: Number(document.getElementById('dyStepIntervalSec')?.value ?? 18),
      debugPort: Number(document.getElementById('dyDebugPort')?.value ?? 9322),
      browserPath: document.getElementById('dyBrowserPath')?.value?.trim() || '',
    };
    const r = await api('/api/douyin/config', 'POST', body);
    if (r?.ok) {
      renderDouyinStatus(r, { fillForm: true });
      if (msgEl) { msgEl.textContent = '✅ 已保存'; msgEl.className = 'meta ok'; }
      showConsoleToast('✅ 刷抖音设置已保存');
    } else {
      if (msgEl) { msgEl.textContent = '❌ ' + (r?.error || '保存失败'); msgEl.className = 'meta err'; }
    }
  } finally {
    this.disabled = false;
  }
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
