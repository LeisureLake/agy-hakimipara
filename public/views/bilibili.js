// ── Bilibili 扫码连接与配置交互控制器 ──────────────────────────────────────
function renderBiliNavBadge(biliSummary) {
  const navBadge = document.getElementById('navBiliBadge');
  if (!navBadge) return;
  if (biliSummary && biliSummary.loggedIn) {
    navBadge.textContent = biliSummary.enabled ? '监听中' : '已连接';
  } else {
    navBadge.textContent = '扫码';
  }
}

function stopBiliQrPollLoop() {
  if (biliQrPollTimer) {
    clearInterval(biliQrPollTimer);
    biliQrPollTimer = null;
  }
}

let biliShareCandidatesCache = [];

function splitBiliRoamTargetInput(raw = '') {
  return String(raw || '')
    .split(/[,，;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeBiliRoamTokenClient(rawTok = '') {
  const cleaned = String(rawTok || '').replace(/\s*[：:]\s*/g, ':').trim();
  let m;
  if ((m = /^(?:group|g|群|qq群):(\d{1,20})$/i.exec(cleaned))) return `group:${m[1]}`;
  if ((m = /^(?:private|p|qq|私聊|好友):(\d{1,20})$/i.exec(cleaned))) return `private:${m[1]}`;
  if (/^(?:bili-dm|bili|dm|b站私信|私信)$/i.exec(cleaned)) return 'bili-dm';
  if ((m = /^(?:bili-dm|bili|dm|b站私信):(\d{1,20})$/i.exec(cleaned))) return `bili-dm:${m[1]}`;
  return cleaned;
}

function labelForBiliShareTarget(target) {
  if (target === 'bili-dm') return '📺 B站主人私信 (bili-dm)';
  if (target.startsWith('bili-dm:')) return `📺 B站私信 (${target.slice(8)})`;
  const hit = biliShareCandidatesCache.find((c) => c.key === target);
  if (hit) return hit.label;
  return target;
}

function renderBiliTargetPicker(candidates = []) {
  biliShareCandidatesCache = Array.isArray(candidates) ? candidates : [];
  const picker = document.getElementById('biliRoamTargetPicker');
  if (!picker) return;
  const prevVal = picker.value;
  const opts = ['<option value="">-- 从白名单选择 QQ 群 / 私聊 / B 站私信 --</option>'];
  for (const item of biliShareCandidatesCache) {
    opts.push(`<option value="${esc(item.key)}">${esc(item.label || item.key)}</option>`);
  }
  opts.push('<option value="bili-dm">📺 B站主人私信 (bili-dm)</option>');
  picker.innerHTML = opts.join('');
  if (prevVal && [...picker.options].some((o) => o.value === prevVal)) {
    picker.value = prevVal;
  }
}

function renderBiliTargetChips() {
  const input = document.getElementById('biliRoamShareTarget');
  const box = document.getElementById('biliRoamTargetChips');
  if (!input || !box) return;
  const tokens = splitBiliRoamTargetInput(input.value);
  if (!tokens.length) {
    box.innerHTML = '<span class="meta">当前未指定 QQ 目标（留空将默认尝试发往主人 B 站私信）</span>';
    return;
  }
  const seen = new Set();
  const chips = [];
  for (const tok of tokens) {
    const norm = normalizeBiliRoamTokenClient(tok);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const isKnown = norm === 'bili-dm'
      || /^bili-dm:\d{1,20}$/.test(norm)
      || /^(?:group|private):\d{1,20}$/.test(norm);
    const inWhitelist = !biliShareCandidatesCache.length
      || !/^(?:group|private):\d{1,20}$/.test(norm)
      || biliShareCandidatesCache.some((c) => c.key === norm);
    const toneClass = !isKnown ? 'pill r' : (!inWhitelist ? 'pill y' : 'pill g');
    const suffix = !isKnown ? ' (格式无效)' : (!inWhitelist ? ' (不在QQ白名单)' : '');
    chips.push(
      `<span class="${toneClass}" style="display:inline-flex;align-items:center;gap:5px;padding:3px 9px;font-size:12px">` +
      `<span>${esc(labelForBiliShareTarget(norm))}${esc(suffix)}</span>` +
      `<button type="button" data-bili-rm-target="${esc(tok)}" aria-label="移除目标" style="background:none;border:none;color:inherit;cursor:pointer;padding:0 2px;font-weight:700;line-height:1">×</button>` +
      `</span>`
    );
  }
  box.innerHTML = chips.join('');
  box.querySelectorAll('[data-bili-rm-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rmNorm = normalizeBiliRoamTokenClient(btn.dataset.biliRmTarget || '');
      const kept = splitBiliRoamTargetInput(input.value)
        .map(normalizeBiliRoamTokenClient)
        .filter((x) => x && x !== rmNorm);
      input.value = [...new Set(kept)].join(', ');
      renderBiliTargetChips();
    });
  });
}

function renderBiliStatusCard(data) {
  if (Array.isArray(data?.qqShareTargets)) {
    renderBiliTargetPicker(data.qqShareTargets);
    renderBiliTargetChips();
  }
  const st = data?.status || {};
  const cfg = data?.config || {};
  const poller = data?.poller || {};
  renderBiliNavBadge({ loggedIn: Boolean(st.loggedIn), enabled: Boolean(cfg.enabled) });

  const card = document.getElementById('biliAccountCard');
  const nameEl = document.getElementById('biliAccountName');
  const badgeEl = document.getElementById('biliAccountBadge');
  const relBadgeEl = document.getElementById('biliRelationBadge');
  const metaEl = document.getElementById('biliAccountMeta');
  const avatarImg = document.getElementById('biliAvatarImg');
  const avatarFallback = document.getElementById('biliAvatarFallback');
  const logoutBtn = document.getElementById('biliLogoutBtn');
  const qrStartBtn = document.getElementById('biliQrStartBtn');
  const diagEl = document.getElementById('biliPollerDiag');

  if (!card || !nameEl) return;

  if (st.loggedIn && st.account) {
    card.classList.remove('is-offline');
    const acc = st.account;
    nameEl.textContent = `${acc.uname || 'B站用户'} (UID: ${acc.mid})`;
    badgeEl.textContent = `Lv.${acc.level || 0} · 已连接`;
    badgeEl.className = 'pill g';
    qrStartBtn.textContent = '📱 切换账号扫码';
    logoutBtn.hidden = false;

    const firstChar = Array.from(String(acc.uname || 'B'))[0] || 'B';
    avatarFallback.textContent = firstChar;
    if (acc.face) {
      avatarImg.onerror = () => { avatarImg.hidden = true; };
      if (avatarImg.src !== acc.face) avatarImg.src = acc.face;
      avatarImg.hidden = false;
    } else {
      avatarImg.hidden = true;
    }

    if (st.relation && st.relation.ok) {
      relBadgeEl.hidden = false;
      relBadgeEl.textContent = st.relation.mutual ? '✓ 与主人已互关' : st.relation.label;
      relBadgeEl.className = st.relation.mutual ? 'pill g' : 'pill y';
    } else {
      relBadgeEl.hidden = true;
    }

    const quotaUsed = st.quota ? `${st.quota.commentsUsed}/${st.quota.commentsLimit}` : '0/10';
    const ffmpegInfo = st.capabilities?.ffmpegAvailable ? ' ｜ 🎞️ FFmpeg 九宫格抽帧：已就绪' : ' ｜ 🏞️ 画面解析：封面省流模式';
    const banInfo = st.ban?.active ? ` ｜ ⚠️ 风控退避保护中（剩余 ${st.ban.minutesLeft} 分钟）` : ' ｜ 风控健康度：正常';
    metaEl.textContent = `今日公开评论配额：${quotaUsed}${acc.money !== undefined ? ` ｜ 硬币：${acc.money}` : ''}${ffmpegInfo}${banInfo}`;
  } else {
    card.classList.add('is-offline');
    nameEl.textContent = st.onlineError ? 'B站登录态已过期' : '尚未连接 B 站账号';
    badgeEl.textContent = st.onlineError ? '需重登' : '未登录';
    badgeEl.className = st.onlineError ? 'pill r' : 'pill';
    relBadgeEl.hidden = true;
    avatarImg.hidden = true;
    avatarFallback.textContent = '📺';
    qrStartBtn.textContent = '📱 生成扫码二维码';
    logoutBtn.hidden = !st.credentials?.present;
    metaEl.textContent = st.onlineError || '点击右侧「生成扫码二维码」，用手机哔哩哔哩 App 扫一扫即可连接（凭据仅存本机 state/，绝不外传）。';
  }

  if (diagEl) {
    const parts = [];
    parts.push(`后台监听：${cfg.enabled ? (poller.running ? '运行中' : '待启动') : '已关闭'}`);
    parts.push(`自主逛片：${cfg.roamEnabled ? `已开启 (${cfg.roamWindow}, 今日 ${st.capabilities?.roamUsedToday || 0}/${cfg.roamDailyMax} 次${cfg.roamCommentEnabled ? ' · 含主动留评' : ''})` : '已关闭'}`);
    if (poller.lastPollAt) {
      parts.push(`最近巡检：${new Date(poller.lastPollAt).toLocaleTimeString('zh-CN', { hour12: false })}`);
    }
    if (poller.lastError) {
      parts.push(`最近提示：${poller.lastError}`);
    }
    diagEl.textContent = parts.join(' · ');
  }
}

function fillBiliConfigForm(cfg = {}) {
  document.getElementById('biliOwnerMid').value = cfg.ownerMid || '';
  document.getElementById('biliOwnerName').value = cfg.ownerName || '主人';
  document.getElementById('biliAllowMids').value = Array.isArray(cfg.allowMids) ? cfg.allowMids.join(', ') : '';
  document.getElementById('biliEnabled').checked = Boolean(cfg.enabled);
  document.getElementById('biliListenDm').checked = cfg.listenDm !== false;
  document.getElementById('biliListenMentions').checked = Boolean(cfg.listenMentions);
  document.getElementById('biliAllowSendDm').checked = cfg.allowSendDm !== false;
  document.getElementById('biliAllowPublicComment').checked = Boolean(cfg.allowPublicComment);
  document.getElementById('biliPollSec').value = String(cfg.pollIntervalSec || 25);
  document.getElementById('biliDailyCommentLimit').value = String(cfg.dailyCommentLimit ?? 10);
  document.getElementById('biliRoamEnabled').checked = Boolean(cfg.roamEnabled);
  document.getElementById('biliRoamWindow').value = cfg.roamWindow || '20:00-23:30';
  document.getElementById('biliRoamDailyMax').value = String(cfg.roamDailyMax ?? 1);
  const targets = Array.isArray(cfg.roamShareTargets) && cfg.roamShareTargets.length
    ? cfg.roamShareTargets.join(', ')
    : (cfg.roamShareTarget || '');
  document.getElementById('biliRoamShareTarget').value = targets;
  const coverChk = document.getElementById('biliRoamShareCover');
  if (coverChk) coverChk.checked = cfg.roamShareCover !== false;
  const roamCommentChk = document.getElementById('biliRoamCommentEnabled');
  if (roamCommentChk) roamCommentChk.checked = Boolean(cfg.roamCommentEnabled);
  document.getElementById('biliRoamKeywords').value = Array.isArray(cfg.roamKeywords) ? cfg.roamKeywords.join(', ') : '哈基米, 猫咪, 鬼畜';
  document.getElementById('biliRoamBlacklist').value = Array.isArray(cfg.roamBlacklist) ? cfg.roamBlacklist.join(', ') : '带货, 擦边, 标题党, 纯搬运';
  renderBiliTargetChips();
  biliFormLoaded = true;
}

async function refreshBiliAdmin({ verify = false, fillForm = false } = {}) {
  try {
    const r = await api(`/api/bili/admin/status${verify ? '?verify=1' : ''}`);
    if (r && r.ok) {
      renderBiliStatusCard(r);
      if (fillForm && r.config) fillBiliConfigForm(r.config);
    }
    return r;
  } catch (err) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

async function startBiliQrFlow() {
  const stage = document.getElementById('biliQrStage');
  const img = document.getElementById('biliQrImg');
  const title = document.getElementById('biliQrStatusTitle');
  const hint = document.getElementById('biliQrStatusHint');
  const startBtn = document.getElementById('biliQrStartBtn');
  const refreshBtn = document.getElementById('biliQrRefreshBtn');
  const metaEl = document.getElementById('biliAccountMeta');
  stopBiliQrPollLoop();
  const prevLabel = startBtn ? startBtn.textContent : '📱 生成扫码二维码';
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.textContent = '⏳ 正在生成…';
  }
  if (refreshBtn) refreshBtn.disabled = true;
  try {
    const r = await api('/api/bili/admin/qr/start', 'POST', {});
    if (!r || !r.ok || !r.image) {
      const errMsg = r?.error || '生成二维码失败';
      if (metaEl) metaEl.textContent = '❌ ' + errMsg;
      showConsoleToast('❌ ' + errMsg);
      return;
    }
    biliActiveQrId = r.id;
    img.src = r.image;
    title.textContent = '请使用手机哔哩哔哩 App 扫描二维码';
    hint.textContent = '打开 B 站 App →「我的」右上角扫一扫 → 在手机上点击确认登录（有效期 3 分钟）';
    stage.hidden = false;
    if (typeof animateSubPanel === 'function') animateSubPanel(stage);
    stage.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    biliQrPollTimer = setInterval(async () => {
      if (document.hidden || currentConsolePage !== 'bilibili' || !biliActiveQrId) return;
      try {
        const p = await api('/api/bili/admin/qr/poll', 'POST', { id: biliActiveQrId });
        if (!p.ok) {
          title.textContent = '扫码状态异常';
          hint.textContent = p.error || '请点击重新生成';
          stopBiliQrPollLoop();
          return;
        }
        if (p.status === 'scanned') {
          title.textContent = '📱 已扫码！请在手机上点击「确认登录」';
          hint.textContent = '等待手机端确认授权中…';
        } else if (p.status === 'expired') {
          title.textContent = '⌛ 二维码已过期';
          hint.textContent = '请点击下方「重新生成」获取新二维码';
          stopBiliQrPollLoop();
        } else if (p.status === 'success') {
          stopBiliQrPollLoop();
          biliActiveQrId = '';
          stage.hidden = true;
          showConsoleToast(`🎉 B站扫码成功：${p.account?.uname || ''} (UID:${p.account?.mid || ''})`);
          await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
        } else if (p.status === 'error' || p.status === 'cancelled') {
          title.textContent = '扫码已结束';
          hint.textContent = p.error || '请点击重新生成';
          stopBiliQrPollLoop();
        }
      } catch {}
    }, 2200);
  } catch (err) {
    const errMsg = '二维码生成失败：' + (err?.message ?? err);
    if (metaEl) metaEl.textContent = '❌ ' + errMsg;
    showConsoleToast('❌ ' + errMsg);
  } finally {
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.textContent = prevLabel;
    }
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

document.getElementById('biliQrStartBtn')?.addEventListener('click', startBiliQrFlow);
document.getElementById('biliQrRefreshBtn')?.addEventListener('click', startBiliQrFlow);
document.getElementById('biliQrCancelBtn')?.addEventListener('click', async () => {
  stopBiliQrPollLoop();
  const id = biliActiveQrId;
  biliActiveQrId = '';
  document.getElementById('biliQrStage').hidden = true;
  if (id) {
    try { await api('/api/bili/admin/qr/cancel', 'POST', { id }); } catch {}
  }
});
document.getElementById('biliVerifyBtn')?.addEventListener('click', async () => {
  const r = await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
  if (r?.ok && r.status?.loggedIn) {
    showConsoleToast(`✅ B站在线校验正常：${r.status.account?.uname} (UID:${r.status.account?.mid})`);
  } else {
    showConsoleToast(r?.status?.onlineError || '当前尚未登录 B 站账号');
  }
});
document.getElementById('biliLogoutBtn')?.addEventListener('click', async () => {
  const ok = await uiConfirm('确定要退出当前连接的 B 站账号并清除本机保存的登录凭据吗？');
  if (!ok) return;
  stopBiliQrPollLoop();
  document.getElementById('biliQrStage').hidden = true;
  await api('/api/bili/admin/logout', 'POST', {});
  await refreshBiliAdmin({ verify: false, fillForm: false });
  showConsoleToast('已退出 B 站账号');
});
document.getElementById('biliSaveCookieBtn')?.addEventListener('click', async () => {
  const msgEl = document.getElementById('biliCookieMsg');
  const rawCookie = document.getElementById('biliRawCookie').value.trim();
  const sessdata = document.getElementById('biliSessdata').value.trim();
  const bili_jct = document.getElementById('biliJct').value.trim();
  msgEl.textContent = '正在向 B 站校验凭据…';
  msgEl.className = 'meta';
  try {
    const r = await api('/api/bili/admin/cookie', 'POST', { rawCookie, sessdata, bili_jct });
    if (r.ok && r.account) {
      document.getElementById('biliRawCookie').value = '';
      document.getElementById('biliSessdata').value = '';
      document.getElementById('biliJct').value = '';
      msgEl.textContent = `✅ 已验证并登录：${r.account.uname} (UID: ${r.account.mid})`;
      msgEl.className = 'meta ok';
      await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
    } else {
      msgEl.textContent = '❌ ' + (r.error || 'Cookie 验证失败');
      msgEl.className = 'meta err';
    }
  } catch (err) {
    msgEl.textContent = '❌ ' + (err?.message ?? err);
    msgEl.className = 'meta err';
  }
});
document.getElementById('biliRoamTargetAddBtn')?.addEventListener('click', () => {
  const picker = document.getElementById('biliRoamTargetPicker');
  const input = document.getElementById('biliRoamShareTarget');
  if (!picker || !input) return;
  const val = String(picker.value || '').trim();
  if (!val) {
    showConsoleToast('请先在下拉框选择一个白名单 QQ 群 / 私聊或 B 站私信');
    return;
  }
  const cur = splitBiliRoamTargetInput(input.value).map(normalizeBiliRoamTokenClient).filter(Boolean);
  if (!cur.includes(val)) cur.push(val);
  input.value = [...new Set(cur)].join(', ');
  picker.value = '';
  renderBiliTargetChips();
});
document.getElementById('biliRoamShareTarget')?.addEventListener('input', () => {
  renderBiliTargetChips();
});
async function saveBiliConfig(msgEl) {
  if (msgEl) {
    msgEl.textContent = '保存中…';
    msgEl.className = 'meta';
  }
  try {
    const rawShareStr = document.getElementById('biliRoamShareTarget').value.trim();
    const rawShareList = splitBiliRoamTargetInput(rawShareStr);
    const payload = {
      ownerMid: document.getElementById('biliOwnerMid').value.trim(),
      ownerName: document.getElementById('biliOwnerName').value.trim() || '主人',
      allowMids: document.getElementById('biliAllowMids').value.trim(),
      enabled: document.getElementById('biliEnabled').checked,
      listenDm: document.getElementById('biliListenDm').checked,
      listenMentions: document.getElementById('biliListenMentions').checked,
      allowSendDm: document.getElementById('biliAllowSendDm').checked,
      allowPublicComment: document.getElementById('biliAllowPublicComment').checked,
      pollIntervalSec: Number(document.getElementById('biliPollSec').value) || 25,
      dailyCommentLimit: Number(document.getElementById('biliDailyCommentLimit').value ?? 10),
      roamEnabled: document.getElementById('biliRoamEnabled').checked,
      roamWindow: document.getElementById('biliRoamWindow').value.trim() || '20:00-23:30',
      roamDailyMax: Number(document.getElementById('biliRoamDailyMax').value ?? 1),
      roamShareTarget: rawShareStr,
      roamShareTargets: rawShareList,
      roamShareCover: Boolean(document.getElementById('biliRoamShareCover')?.checked ?? true),
      roamCommentEnabled: Boolean(document.getElementById('biliRoamCommentEnabled')?.checked),
      roamKeywords: document.getElementById('biliRoamKeywords').value.trim(),
      roamBlacklist: document.getElementById('biliRoamBlacklist').value.trim(),
    };
    const r = await api('/api/bili/admin/config', 'POST', { config: payload });
    if (r.ok) {
      renderBiliStatusCard(r);
      fillBiliConfigForm(r.config);
      if (msgEl) {
        msgEl.textContent = r.warn ? `✅ 已保存 · ⚠️ ${r.warn}` : '✅ 已保存并立即生效';
        msgEl.className = r.warn ? 'meta warn' : 'meta ok';
      }
      showConsoleToast(r.warn ? '已保存配置（请注意警告提示）' : '已保存 B 站接入配置');
    } else {
      if (msgEl) {
        msgEl.textContent = '❌ ' + (r.error || '保存失败');
        msgEl.className = 'meta err';
      }
    }
  } catch (err) {
    if (msgEl) {
      msgEl.textContent = '❌ ' + (err?.message ?? err);
      msgEl.className = 'meta err';
    }
  }
}
document.getElementById('biliSaveConfigBtn')?.addEventListener('click', () => {
  void saveBiliConfig(document.getElementById('biliSaveConfigMsg'));
});
document.getElementById('biliSaveRoamBtn')?.addEventListener('click', () => {
  void saveBiliConfig(document.getElementById('biliSaveRoamMsg'));
});
document.getElementById('biliRoamCommentEnabled')?.addEventListener('change', function () {
  const pubChk = document.getElementById('biliAllowPublicComment');
  if (this.checked && pubChk && !pubChk.checked) {
    showConsoleToast('⚠️ 请同步勾选上方「允许发表公开 B 站评论/回复」总开关并保存，否则主动留评不会实际触发');
  }
});
document.getElementById('biliTestDmBtn')?.addEventListener('click', async () => {
  const msgEl = document.getElementById('biliTestDmMsg');
  const toMid = document.getElementById('biliTestDmMid').value.trim() || document.getElementById('biliOwnerMid').value.trim();
  const text = document.getElementById('biliTestDmText').value.trim();
  msgEl.textContent = '发送中…';
  msgEl.className = 'meta';
  try {
    const r = await api('/api/bili/admin/test-dm', 'POST', { toMid, text });
    if (r.ok) {
      msgEl.textContent = `✅ 已送达 UID:${r.toMid}（回执: ${(r.receipts || []).join(', ')}）`;
      msgEl.className = 'meta ok';
    } else {
      msgEl.textContent = '❌ ' + (r.error || '发送失败');
      msgEl.className = 'meta err';
    }
  } catch (err) {
    msgEl.textContent = '❌ ' + (err?.message ?? err);
    msgEl.className = 'meta err';
  }
});
document.getElementById('biliRoamNowBtn')?.addEventListener('click', async function () {
  this.disabled = true;
  const msgEl = document.getElementById('biliRoamNowMsg');
  msgEl.textContent = '⏳ 正在按选题偏好静默搜片并唤醒哈基米品鉴…';
  msgEl.className = 'meta';
  try {
    const r = await api('/api/bili/admin/roam-now', 'POST', {});
    if (!r.ok) {
      msgEl.textContent = '❌ ' + (r.error || '试逛失败');
      msgEl.className = 'meta err';
    } else if (!r.triggered) {
      msgEl.textContent = `ℹ️ 未触发新分享（原因：${r.reason || '暂无未看过的候选视频'}）`;
      msgEl.className = 'meta';
    } else if (!r.deliveredTo && r.warn) {
      msgEl.textContent = `⚠️ 已挑出《${r.title}》(${r.bvid}) · ${r.warn}`;
      msgEl.className = 'meta warn';
    } else {
      const covNote = Array.isArray(r.coverSentTargets) && r.coverSentTargets.length
        ? `（含封面图：${r.coverSentTargets.join(', ')}）`
        : '';
      const warnNote = r.warn ? ` · ⚠️ ${r.warn}` : '';
      msgEl.textContent = `✅ 已刷到《${r.title}》(${r.bvid})，已投递给 ${r.deliveredTo}${covNote}${warnNote}！可前往「实时围观」查看`;
      msgEl.className = r.warn ? 'meta warn' : 'meta ok';
    }
  } catch (err) {
    msgEl.textContent = '❌ ' + (err?.message ?? err);
    msgEl.className = 'meta err';
  } finally {
    this.disabled = false;
  }
});
document.getElementById('biliPreviewBtn')?.addEventListener('click', async function () {
  const target = document.getElementById('biliPreviewTarget').value.trim();
  const visualMode = document.getElementById('biliPreviewVisualMode')?.value || 'auto';
  const msgEl = document.getElementById('biliPreviewMsg');
  const outEl = document.getElementById('biliPreviewOutput');
  const visWrap = document.getElementById('biliPreviewVisualWrap');
  const visImg = document.getElementById('biliPreviewVisualImg');
  const visCap = document.getElementById('biliPreviewVisualCaption');
  if (!target) {
    msgEl.textContent = '❌ 请输入 BV 号或视频链接';
    msgEl.className = 'meta err';
    return;
  }
  this.disabled = true;
  msgEl.textContent = visualMode === 'grid'
    ? '⏳ 正在拉取视频并调用本机 FFmpeg 抽取 3×3 九宫格雪碧图…'
    : '⏳ 正在拉取视频信息、画面、字幕与热评…';
  msgEl.className = 'meta';
  outEl.hidden = true;
  if (visWrap) visWrap.hidden = true;
  try {
    const r = await api(`/api/bili/admin/video-preview?target=${encodeURIComponent(target)}&visual=${encodeURIComponent(visualMode)}`);
    if (!r.ok) {
      msgEl.textContent = '❌ ' + (r.error || '解析失败');
      msgEl.className = 'meta err';
      return;
    }
    msgEl.textContent = `✅ 解析成功：${r.bvid}（时长 ${r.durationText}${r.visual ? ' · ' + r.visual.note : ''}）`;
    msgEl.className = 'meta ok';
    if (visWrap && visImg && r.visual?.base64 && r.visual?.mimeType) {
      visImg.src = `data:${r.visual.mimeType};base64,${r.visual.base64}`;
      if (visCap) visCap.textContent = `${r.visual.note}（约 ${Math.round((r.visual.bytes || 0) / 1024)} KB，仅占 1 张多模态图 Token）`;
      visWrap.hidden = false;
    }
    const lines = [
      `【标题】${r.title}`,
      `【UP主】${r.owner?.name} (UID: ${r.owner?.mid})  ｜  播放 ${r.stat?.view} · 弹幕 ${r.stat?.danmaku} · 点赞 ${r.stat?.like} · 硬币 ${r.stat?.coin}`,
      r.desc ? `【简介】${r.desc.slice(0, 220)}${r.desc.length > 220 ? '…' : ''}` : '',
      r.subtitle
        ? `\n【字幕 (${r.subtitle.lanDoc || r.subtitle.lan}, 共 ${r.subtitle.totalLines} 行)】\n` + r.subtitle.lines.slice(0, 8).join('\n')
        : '\n【字幕】（该视频暂无公开 CC/AI 字幕轨道，已自动启用视觉画面模式兜底）',
      Array.isArray(r.comments) && r.comments.length
        ? `\n【热门评论 (${r.comments.length} 条)】\n` + r.comments.slice(0, 5).map((c, idx) => `${idx + 1}. [♥${c.like}] ${c.uname}：${c.message}`).join('\n')
        : '',
    ].filter(Boolean);
    outEl.textContent = lines.join('\n');
    outEl.hidden = false;
  } catch (err) {
    msgEl.textContent = '❌ ' + (err?.message ?? err);
    msgEl.className = 'meta err';
  } finally {
    this.disabled = false;
  }
});
refresh(); refreshRoles(); refreshSharedMemory({ fillForm: true }); refreshSqliteMemoryOverview(); refreshBiliAdmin({ fillForm: true }); refreshWhitelist(); refreshSessions(); refreshPending(); refreshPresets(); loadSocialForm(); loadV2Config(); refreshV2Activity(); loadV2ToolLog(); loadV2SessionOptions(); refreshSocialStatus(); refreshSlang(); loadSlangConfig(); loadSecurity(); refreshSimPrompt(); refreshDshModel(); refreshUsage(); refreshUsageChart(); refreshUsageRecent();
setInterval(runPeriodicConsolePoll, 4000);
// 用量看板只在本页可见且面板处于前台时轮询，防止隐藏 iframe 耗尽 Electron 连接池
setInterval(() => { if (document.hidden || currentConsolePage !== 'usage') return; refreshUsage(); refreshUsageChart(); refreshUsageRecent(); }, 4000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    teardownLiveStream();
  } else {
    if (currentConsolePage === 'live') ensureLiveStream();
    void runPeriodicConsolePoll();
  }
});
window.addEventListener('pagehide', teardownLiveStream);
window.addEventListener('beforeunload', teardownLiveStream);
// 主题切换（纯前端，支持 google-dark / dark / light 三套主题自由切换并写入 localStorage）
(function () {
  var root = document.documentElement;
  var button = document.getElementById('themeToggle');
  var labelEl = document.getElementById('themeToggleLabel');
  var menu = document.getElementById('themeMenuPop');
  var THEME_META = {
    'google-dark': { label: 'Google 暗色', colorScheme: 'dark', theme: 'dark', variant: 'google-dark' },
    'dark': { label: '液态深色', colorScheme: 'dark', theme: 'dark', variant: '' },
    'light': { label: '液态浅色', colorScheme: 'light', theme: 'light', variant: '' },
  };
  function currentMode() {
    if (root.dataset.themeVariant === 'google-dark') return 'google-dark';
    return root.dataset.theme === 'light' ? 'light' : 'dark';
  }
  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    if (button) button.setAttribute('aria-expanded', 'false');
  }
  function positionMenu() {
    if (!menu || !button) return;
    var r = button.getBoundingClientRect();
    var w = 248;
    var left = Math.min(Math.max(8, r.right - w), Math.max(8, window.innerWidth - w - 8));
    menu.style.left = Math.round(left) + 'px';
    menu.style.right = 'auto';
    menu.style.top = Math.round(r.bottom + 8) + 'px';
  }
  function syncUi(mode) {
    var meta = THEME_META[mode] || THEME_META['dark'];
    if (labelEl) labelEl.textContent = meta.label;
    else if (button) button.textContent = meta.label;
    if (button) {
      button.setAttribute('aria-pressed', String(meta.colorScheme === 'dark'));
      button.setAttribute('aria-label', '切换界面主题，当前：' + meta.label);
      button.title = '当前主题：' + meta.label + '（点击切换）';
    }
    if (menu) {
      menu.querySelectorAll('[data-theme-choice]').forEach(function (item) {
        var active = item.getAttribute('data-theme-choice') === mode;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-checked', String(active));
      });
    }
  }
  function apply(mode, persist) {
    var normalized = THEME_META[mode] ? mode : 'dark';
    var meta = THEME_META[normalized];
    root.dataset.theme = meta.theme;
    if (meta.variant) root.dataset.themeVariant = meta.variant;
    else delete root.dataset.themeVariant;
    root.style.colorScheme = meta.colorScheme;
    if (persist) {
      try { localStorage.setItem('agy-hakimipara-theme', normalized); } catch (error) {}
    }
    syncUi(normalized);
  }
  apply(currentMode(), false);
  if (button) {
    button.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (!menu) {
        var order = ['dark', 'light', 'google-dark'];
        var next = order[(order.indexOf(currentMode()) + 1) % order.length];
        window.__catUserPickedTheme = next;
        apply(next, true);
        return;
      }
      if (!menu.hidden) {
        closeMenu();
      } else {
        menu.hidden = false;
        positionMenu();
        button.setAttribute('aria-expanded', 'true');
      }
    });
  }
  if (menu) {
    menu.addEventListener('click', function (ev) {
      var item = ev.target && ev.target.closest ? ev.target.closest('[data-theme-choice]') : null;
      if (!item) return;
      var choice = item.getAttribute('data-theme-choice');
      if (!THEME_META[choice]) return;
      window.__catUserPickedTheme = choice;
      apply(choice, true);
      closeMenu();
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('已切换主题：' + THEME_META[choice].label);
      }
    });
    document.addEventListener('click', function (ev) {
      if (!menu.hidden && !menu.contains(ev.target) && ev.target !== button && !(button && button.contains(ev.target))) {
        closeMenu();
      }
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !menu.hidden) {
        closeMenu();
        if (button) button.focus();
      }
    });
    window.addEventListener('resize', closeMenu, { passive: true });
  }
  var magneticBtn = document.getElementById('magneticToggle');
  var magneticLabel = document.getElementById('magneticToggleLabel');
  function isUserNoMagnetic() {
    return root.dataset.noMagnetic === '1';
  }
  function syncMagneticUi() {
    if (!magneticBtn) return;
    var inGoogle = currentMode() === 'google-dark';
    var disabled = inGoogle || isUserNoMagnetic();
    if (magneticLabel) {
      magneticLabel.textContent = disabled ? '按键跟随：关' : '按键跟随：开';
    } else {
      magneticBtn.textContent = disabled ? '按键跟随：关' : '按键跟随：开';
    }
    magneticBtn.classList.toggle('is-off', disabled);
    magneticBtn.setAttribute('aria-pressed', String(disabled));
    magneticBtn.setAttribute('aria-label', disabled ? '开启按键跟随鼠标晃动效果' : '关闭按键跟随鼠标晃动效果');
    magneticBtn.title = inGoogle
      ? 'Google 暗色主题已默认关闭按键跟随（切回液态主题后此开关生效）'
      : (disabled ? '已关闭按键跟随鼠标晃动（点击恢复开启）' : '已开启按键跟随鼠标晃动（点击关闭）');
  }
  function setNoMagnetic(disabled, persist) {
    if (disabled) root.dataset.noMagnetic = '1';
    else delete root.dataset.noMagnetic;
    if (persist) {
      try { localStorage.setItem('agy-hakimipara-no-magnetic', disabled ? '1' : '0'); } catch (error) {}
    }
    syncMagneticUi();
  }
  syncMagneticUi();
  if (magneticBtn) {
    magneticBtn.addEventListener('click', function () {
      if (currentMode() === 'google-dark') {
        var nextPref = !isUserNoMagnetic();
        setNoMagnetic(nextPref, true);
        if (typeof showConsoleToast === 'function') {
          showConsoleToast('Google 暗色已默认关闭按键跟随；液态主题设置已更新为：' + (nextPref ? '关闭' : '开启'));
        }
        return;
      }
      var nextDisabled = !isUserNoMagnetic();
      setNoMagnetic(nextDisabled, true);
      if (typeof showConsoleToast === 'function') {
        showConsoleToast(nextDisabled ? '已取消按键跟随鼠标晃动效果' : '已开启按键跟随鼠标晃动效果');
      }
    });
  }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(function () {
      var mode = currentMode();
      var meta = THEME_META[mode] || THEME_META['dark'];
      if (root.style.colorScheme !== meta.colorScheme) root.style.colorScheme = meta.colorScheme;
      syncUi(mode);
      syncMagneticUi();
    }).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-theme-variant', 'data-no-magnetic'] });
  }
})();



