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
  const nextSig = biliShareCandidatesCache.map((item) => `${item.key}=${item.label || item.key}`).join('\n');
  if (picker.dataset.optSig === nextSig) return;
  const prevVal = picker.value;
  const opts = ['<option value="">-- 从白名单选择 QQ 群 / 私聊 / B 站私信 --</option>'];
  for (const item of biliShareCandidatesCache) {
    opts.push(`<option value="${esc(item.key)}">${esc(item.label || item.key)}</option>`);
  }
  opts.push('<option value="bili-dm">📺 B站主人私信 (bili-dm)</option>');
  picker.innerHTML = opts.join('');
  picker.dataset.optSig = nextSig;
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
window.__allViewsBootstrapped = true;
refresh(); refreshSocialStatus(); refreshDshModel();
if (typeof ensurePageBootLoaded === 'function') ensurePageBootLoaded(currentConsolePage);
let periodicPollTimer = null;
let usagePollTimer = null;

function runPeriodicUsagePoll() {
  if (document.hidden || currentConsolePage !== 'usage') return;
  refreshUsage();
  refreshUsageChart();
  refreshUsageRecent();
}

function stopPeriodicTimers() {
  if (periodicPollTimer) {
    clearInterval(periodicPollTimer);
    periodicPollTimer = null;
  }
  if (usagePollTimer) {
    clearInterval(usagePollTimer);
    usagePollTimer = null;
  }
}

function startPeriodicTimers() {
  if (document.hidden) return;
  if (!periodicPollTimer) {
    periodicPollTimer = setInterval(runPeriodicConsolePoll, 4000);
  }
  // 用量看板只在本页可见且面板处于前台时轮询，防止隐藏 iframe 耗尽 Electron 连接池
  if (!usagePollTimer) {
    usagePollTimer = setInterval(runPeriodicUsagePoll, 4000);
  }
}

startPeriodicTimers();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopPeriodicTimers();
    teardownLiveStream();
  } else {
    startPeriodicTimers();
    if (currentConsolePage === 'live') ensureLiveStream();
    void runPeriodicConsolePoll();
    runPeriodicUsagePoll();
  }
});
window.addEventListener('pagehide', () => {
  stopPeriodicTimers();
  teardownLiveStream();
});
window.addEventListener('beforeunload', () => {
  stopPeriodicTimers();
  teardownLiveStream();
});
// 主题切换（液态玻璃 / 清透磨砂 / 省电简洁，均支持深/浅色）+ 单调柔和整页过渡 + 自定义背景图片管理
(function () {
  var root = document.documentElement;
  var button = document.getElementById('themeToggle');
  var themeHubBtn = document.getElementById('simpleModeToggle');
  var bgPopover = document.getElementById('bgSettingsPopover');
  var bgCloseBtn = document.getElementById('bgSettingsClose');
  var bgStyleTabs = document.getElementById('bgStyleModeTabs');
  var bgColorToneTabs = document.getElementById('bgColorToneTabs');
  var themeModeSummary = document.getElementById('themeModeSummary');
  var frostedCardAlphaWrap = document.getElementById('frostedCardAlphaWrap');
  var frostedPanelBlurWrap = document.getElementById('frostedPanelBlurWrap');
  var simpleCardAlphaWrap = document.getElementById('simpleCardAlphaWrap');
  var bgLayer = document.getElementById('customBgLayer');
  var bgLayerImg = document.getElementById('customBgImg');
  var bgFileInput = document.getElementById('customBgFileInput');
  var bgDropzone = document.getElementById('customBgDropzone');
  var bgUploadBtn = document.getElementById('customBgUploadBtn');
  var bgResetBtn = document.getElementById('customBgResetBtn');
  var bgPreviewWrap = document.getElementById('customBgPreview');
  var bgPreviewImg = document.getElementById('customBgPreviewImg');
  var bgEmptyWrap = document.getElementById('customBgEmpty');
  var bgMetaTag = document.getElementById('customBgMeta');
  var bgBlurRange = document.getElementById('customBgBlurRange');
  var bgBlurVal = document.getElementById('customBgBlurVal');
  var bgScrimRange = document.getElementById('customBgScrimRange');
  var bgScrimVal = document.getElementById('customBgScrimVal');
  var cardAlphaRange = document.getElementById('frostedCardAlphaRange');
  var cardAlphaVal = document.getElementById('frostedCardAlphaVal');
  var frostedBlurRange = document.getElementById('frostedPanelBlurRange');
  var frostedBlurVal = document.getElementById('frostedPanelBlurVal');
  var simpleAlphaRange = document.getElementById('simpleCardAlphaRange');
  var simpleAlphaVal = document.getElementById('simpleCardAlphaVal');
  var bgFitTabs = document.getElementById('customBgFitTabs');

  function getSavedColorTheme() {
    try {
      var saved = localStorage.getItem('agy-hakimipara-theme');
      if (saved === 'light' || saved === 'google-light' || saved === 'google-frosted-light') return 'light';
      if (saved === 'dark' || saved === 'google-dark' || saved === 'google-frosted-dark') return 'dark';
    } catch (error) {}
    return root.dataset.theme === 'light' ? 'light' : 'dark';
  }

  function getCurrentStyleMode() {
    var v = root.dataset.themeVariant || '';
    if (v === 'google-frosted-dark' || v === 'google-frosted-light') return 'frosted';
    if (v === 'google-dark' || v === 'google-light') return 'simple';
    return 'liquid';
  }

  function syncUi() {
    var styleMode = getCurrentStyleMode();
    var simple = styleMode === 'simple';
    var frosted = styleMode === 'frosted';
    var dark = root.dataset.theme !== 'light';
    if (root.style.colorScheme !== (dark ? 'dark' : 'light')) {
      root.style.colorScheme = dark ? 'dark' : 'light';
    }
    var modeLabel = frosted ? '清透磨砂' : (simple ? '省电简洁' : '液态玻璃');
    var toneLabel = dark ? '深色' : '浅色';
    if (button) {
      button.textContent = dark ? '☀' : '☾';
      button.setAttribute('aria-pressed', String(dark));
      button.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式');
      button.title = dark ? ('切换到' + modeLabel + '浅色') : ('切换到' + modeLabel + '深色');
    }
    if (themeHubBtn) {
      var popOpen = Boolean(bgPopover && !bgPopover.hidden);
      themeHubBtn.classList.toggle('is-active', popOpen);
      themeHubBtn.setAttribute('aria-expanded', String(popOpen));
      themeHubBtn.title = '主题与界面设置（当前：' + modeLabel + ' · ' + toneLabel + '）';
    }
    if (themeModeSummary) {
      themeModeSummary.textContent = modeLabel + ' · ' + toneLabel;
    }
    if (frostedCardAlphaWrap) {
      frostedCardAlphaWrap.hidden = !frosted;
    }
    if (frostedPanelBlurWrap) {
      frostedPanelBlurWrap.hidden = !frosted;
    }
    if (simpleCardAlphaWrap) {
      simpleCardAlphaWrap.hidden = !simple;
    }
    if (bgStyleTabs) {
      var tabs = bgStyleTabs.querySelectorAll('[data-style-mode]');
      for (var i = 0; i < tabs.length; i++) {
        var active = tabs[i].getAttribute('data-style-mode') === styleMode;
        tabs[i].classList.toggle('is-active', active);
        tabs[i].setAttribute('aria-pressed', String(active));
      }
    }
    if (bgColorToneTabs) {
      var toneBtns = bgColorToneTabs.querySelectorAll('[data-color-tone]');
      var curTone = dark ? 'dark' : 'light';
      for (var j = 0; j < toneBtns.length; j++) {
        var toneOn = toneBtns[j].getAttribute('data-color-tone') === curTone;
        toneBtns[j].classList.toggle('is-active', toneOn);
        toneBtns[j].setAttribute('aria-pressed', String(toneOn));
      }
    }
    var lgPanel = document.getElementById('lgTunerPanel');
    if ((simple || frosted) && lgPanel) lgPanel.hidden = true;
  }

  function applyThemeState(styleMode, theme, persist) {
    var nextTheme = theme === 'light' ? 'light' : 'dark';
    var nextStyle = (styleMode === 'frosted' || styleMode === 'simple') ? styleMode : 'liquid';
    root.dataset.theme = nextTheme;
    root.style.colorScheme = nextTheme;
    if (nextStyle === 'frosted') {
      root.dataset.themeVariant = nextTheme === 'light' ? 'google-frosted-light' : 'google-frosted-dark';
      root.dataset.noMagnetic = '1';
      window.__catUserPickedTheme = root.dataset.themeVariant;
    } else if (nextStyle === 'simple') {
      root.dataset.themeVariant = nextTheme === 'light' ? 'google-light' : 'google-dark';
      root.dataset.noMagnetic = '1';
      window.__catUserPickedTheme = root.dataset.themeVariant;
    } else {
      delete root.dataset.themeVariant;
      delete root.dataset.noMagnetic;
      window.__catUserPickedTheme = nextTheme;
    }
    if (persist) {
      try {
        localStorage.setItem('agy-hakimipara-theme', nextTheme);
        localStorage.setItem('agy-hakimipara-style-mode', nextStyle);
        localStorage.setItem('agy-hakimipara-simple-mode', nextStyle === 'simple' ? '1' : '0');
      } catch (error) {}
    }
    syncUi();
  }

  applyThemeState(getCurrentStyleMode(), getSavedColorTheme(), false);

  // ── 整页统一柔和过渡（单调旧色调淡出：0ms 响应、零黑屏顿挫、零子模块异步闪烁）──
  var themeFadeVeil = null;
  var themeFadeTimer = 0;
  var themeFadeRaf = 0;
  var themeFadeGen = 0;

  function ensureThemeFadeVeil() {
    if (themeFadeVeil && themeFadeVeil.parentNode) return themeFadeVeil;
    var el = document.createElement('div');
    el.className = 'theme-fade-veil';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    themeFadeVeil = el;
    return el;
  }

  function clearThemeFadeTimers() {
    if (themeFadeTimer) { clearTimeout(themeFadeTimer); themeFadeTimer = 0; }
    if (themeFadeRaf) { cancelAnimationFrame(themeFadeRaf); themeFadeRaf = 0; }
  }

  function getAmbientTint(theme, styleMode) {
    if (theme === 'light') {
      return styleMode === 'liquid'
        ? 'linear-gradient(180deg, #edf3fc 0%, #f6f9fe 100%)'
        : 'linear-gradient(180deg, #f4f7fb 0%, #eef2f8 100%)';
    }
    return styleMode === 'liquid'
      ? 'linear-gradient(180deg, #141b2c 0%, #192238 100%)'
      : 'linear-gradient(180deg, #1a1c20 0%, #1e2026 100%)';
  }

  function runUnifiedThemeTransition(nextStyle, nextTheme) {
    var prevTheme = root.dataset.theme === 'light' ? 'light' : 'dark';
    var prevStyle = getCurrentStyleMode();
    var gen = ++themeFadeGen;
    clearThemeFadeTimers();

    var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var brightnessChanged = prevTheme !== nextTheme;

    // 1. 同一帧冻结所有子模块独立过渡，原子切换全部配色与 WebGL 画布
    root.classList.add('theme-switching');
    applyThemeState(nextStyle, nextTheme, true);
    void root.offsetWidth;
    if (typeof window.__lgRenderNow === 'function') {
      try { window.__lgRenderNow(); } catch (e) {}
    }

    if (reducedMotion || !document.body) {
      themeFadeRaf = requestAnimationFrame(function () {
        themeFadeRaf = 0;
        if (gen === themeFadeGen) root.classList.remove('theme-switching');
      });
      return;
    }

    // 2. 用“旧主题”柔和半透明色幕覆盖并单调淡出至 0：
    //    浅→深时由浅灰平滑暗下，深→浅时由柔暗平滑亮起，亮度严格单调，彻底避免“黑一下”的视觉闪烁
    var veil = ensureThemeFadeVeil();
    var startOpacity = brightnessChanged ? 0.66 : 0.26;
    var durationMs = brightnessChanged ? 460 : 300;

    veil.style.transition = 'none';
    veil.style.background = getAmbientTint(prevTheme, prevStyle);
    veil.style.opacity = String(startOpacity);
    veil.classList.add('is-active');
    void veil.offsetWidth;

    var started = false;
    function startDissolve() {
      if (started || gen !== themeFadeGen) return;
      started = true;
      if (themeFadeRaf) { cancelAnimationFrame(themeFadeRaf); themeFadeRaf = 0; }
      if (themeFadeTimer) { clearTimeout(themeFadeTimer); themeFadeTimer = 0; }
      root.classList.remove('theme-switching');

      veil.style.transition = 'opacity ' + durationMs + 'ms cubic-bezier(0.22, 0.85, 0.32, 1)';
      void veil.offsetWidth;
      veil.style.opacity = '0';

      themeFadeTimer = setTimeout(function () {
        themeFadeTimer = 0;
        if (gen !== themeFadeGen) return;
        veil.style.transition = 'none';
        veil.style.opacity = '0';
        veil.classList.remove('is-active');
      }, durationMs + 30);
    }

    themeFadeRaf = requestAnimationFrame(startDissolve);
    themeFadeTimer = setTimeout(startDissolve, 48);
  }

  function switchStyleMode(targetStyle, showToast) {
    var curTheme = root.dataset.theme === 'light' ? 'light' : 'dark';
    var curStyle = getCurrentStyleMode();
    if (curStyle === targetStyle) return;
    runUnifiedThemeTransition(targetStyle, curTheme);
    if (showToast && typeof showConsoleToast === 'function') {
      var toneLabel = curTheme === 'light' ? '浅色' : '深色';
      if (targetStyle === 'frosted') {
        showConsoleToast('已开启清透磨砂主题 · ' + toneLabel + '（简洁排版 + 半透明磨砂质感）');
      } else if (targetStyle === 'simple') {
        showConsoleToast('已开启省电简洁模式 · ' + toneLabel + '（关闭 WebGL、按键跟随与重动画）');
      } else {
        showConsoleToast('已切换为液态玻璃主题 · ' + toneLabel);
      }
    }
  }

  if (button) {
    button.addEventListener('click', function () {
      var curTheme = root.dataset.theme === 'light' ? 'light' : 'dark';
      var nextTheme = curTheme === 'dark' ? 'light' : 'dark';
      runUnifiedThemeTransition(getCurrentStyleMode(), nextTheme);
    });
  }

  if (bgStyleTabs) {
    bgStyleTabs.addEventListener('click', function (ev) {
      var targetBtn = ev.target && ev.target.closest ? ev.target.closest('[data-style-mode]') : null;
      if (!targetBtn) return;
      var mode = targetBtn.getAttribute('data-style-mode');
      if (mode === 'frosted' || mode === 'simple' || mode === 'liquid') {
        switchStyleMode(mode, true);
      }
    });
  }

  if (bgColorToneTabs) {
    bgColorToneTabs.addEventListener('click', function (ev) {
      var targetBtn = ev.target && ev.target.closest ? ev.target.closest('[data-color-tone]') : null;
      if (!targetBtn) return;
      var targetTone = targetBtn.getAttribute('data-color-tone');
      var curTone = root.dataset.theme === 'light' ? 'light' : 'dark';
      if ((targetTone === 'dark' || targetTone === 'light') && targetTone !== curTone) {
        runUnifiedThemeTransition(getCurrentStyleMode(), targetTone);
      }
    });
  }

  if (typeof MutationObserver === 'function') {
    new MutationObserver(function () {
      syncUi();
    }).observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-variant', 'data-no-magnetic'],
    });
  }

  // ── 自定义上传背景图片管理（IndexedDB 持久化 + localStorage 参数同步）──
  var BG_PREFS_KEY = 'agy-hakimipara-bg-prefs';
  var BG_FALLBACK_KEY = 'agy-hakimipara-bg-image-fallback';
  var BG_DB_NAME = 'agy-hakimipara-ui-db';
  var BG_STORE_NAME = 'assets';
  var BG_RECORD_KEY = 'custom-wallpaper';
  var currentObjectUrl = null;
  var hasCustomBg = false;

  var bgPrefs = { blur: 0, scrim: 28, cardOpacity: 62, frostedBlur: 20, simpleCardOpacity: 92, fit: 'cover', fileName: '' };
  try {
    var rawPrefs = JSON.parse(localStorage.getItem(BG_PREFS_KEY) || 'null');
    if (rawPrefs && typeof rawPrefs === 'object') {
      if (Number.isFinite(Number(rawPrefs.blur))) bgPrefs.blur = Math.max(0, Math.min(24, Number(rawPrefs.blur)));
      if (Number.isFinite(Number(rawPrefs.scrim))) bgPrefs.scrim = Math.max(0, Math.min(85, Number(rawPrefs.scrim)));
      if (Number.isFinite(Number(rawPrefs.cardOpacity))) bgPrefs.cardOpacity = Math.max(36, Math.min(90, Number(rawPrefs.cardOpacity)));
      if (Number.isFinite(Number(rawPrefs.frostedBlur))) bgPrefs.frostedBlur = Math.max(0, Math.min(40, Number(rawPrefs.frostedBlur)));
      if (Number.isFinite(Number(rawPrefs.simpleCardOpacity))) bgPrefs.simpleCardOpacity = Math.max(20, Math.min(100, Number(rawPrefs.simpleCardOpacity)));
      if (rawPrefs.fit === 'contain' || rawPrefs.fit === 'cover') bgPrefs.fit = rawPrefs.fit;
      if (typeof rawPrefs.fileName === 'string') bgPrefs.fileName = rawPrefs.fileName;
    }
  } catch (e) {}

  function saveBgPrefs() {
    try { localStorage.setItem(BG_PREFS_KEY, JSON.stringify(bgPrefs)); } catch (e) {}
  }

  function applyBgPrefsToDom() {
    root.style.setProperty('--custom-bg-blur', bgPrefs.blur + 'px');
    root.style.setProperty('--custom-bg-scrim-alpha', String(bgPrefs.scrim / 100));
    root.style.setProperty('--frosted-card-alpha', String(bgPrefs.cardOpacity / 100));
    root.style.setProperty('--frosted-panel-blur', bgPrefs.frostedBlur + 'px');
    root.style.setProperty('--simple-card-alpha', String(bgPrefs.simpleCardOpacity / 100));
    root.style.setProperty('--custom-bg-fit', bgPrefs.fit);
    root.dataset.customBgFit = bgPrefs.fit;
    if (bgBlurRange) bgBlurRange.value = String(bgPrefs.blur);
    if (bgBlurVal) bgBlurVal.textContent = bgPrefs.blur + ' px';
    if (bgScrimRange) bgScrimRange.value = String(bgPrefs.scrim);
    if (bgScrimVal) bgScrimVal.textContent = bgPrefs.scrim + '%';
    if (cardAlphaRange) cardAlphaRange.value = String(bgPrefs.cardOpacity);
    if (cardAlphaVal) cardAlphaVal.textContent = bgPrefs.cardOpacity + '%';
    if (frostedBlurRange) frostedBlurRange.value = String(bgPrefs.frostedBlur);
    if (frostedBlurVal) frostedBlurVal.textContent = bgPrefs.frostedBlur + ' px';
    if (simpleAlphaRange) simpleAlphaRange.value = String(bgPrefs.simpleCardOpacity);
    if (simpleAlphaVal) simpleAlphaVal.textContent = bgPrefs.simpleCardOpacity + '%';
    if (bgFitTabs) {
      var fitBtns = bgFitTabs.querySelectorAll('[data-bg-fit]');
      for (var i = 0; i < fitBtns.length; i++) {
        var on = fitBtns[i].getAttribute('data-bg-fit') === bgPrefs.fit;
        fitBtns[i].classList.toggle('is-active', on);
        fitBtns[i].setAttribute('aria-pressed', String(on));
      }
    }
  }

  function ensureBgLayerImg() {
    if (bgLayerImg && bgLayerImg.isConnected) return bgLayerImg;
    bgLayerImg = document.getElementById('customBgImg');
    if (bgLayerImg) return bgLayerImg;
    if (!bgLayer) bgLayer = document.getElementById('customBgLayer');
    if (!bgLayer) return null;
    var img = document.createElement('img');
    img.id = 'customBgImg';
    img.className = 'custom-bg-img';
    img.alt = '';
    img.setAttribute('referrerpolicy', 'no-referrer');
    bgLayer.insertBefore(img, bgLayer.firstChild);
    bgLayerImg = img;
    return bgLayerImg;
  }

  function readBlobAsDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('读取图片文件失败')); };
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.readAsDataURL(blob);
    });
  }

  function applyCustomBgUrl(url, labelText, fallbackBlob) {
    var prevObjectUrl = currentObjectUrl;
    currentObjectUrl = url || null;
    hasCustomBg = Boolean(url);
    root.style.removeProperty('--custom-bg-image');
    var layerImg = ensureBgLayerImg();
    if (hasCustomBg) {
      if (layerImg) {
        layerImg.onerror = function () {
          layerImg.onerror = null;
          if (fallbackBlob && typeof url === 'string' && url.indexOf('blob:') === 0) {
            readBlobAsDataUrl(fallbackBlob).then(function (dataUrl) {
              if (!dataUrl || currentObjectUrl !== url) return;
              applyCustomBgUrl(dataUrl, labelText, null);
            }).catch(function () {});
          }
        };
        layerImg.src = url;
      }
      root.dataset.hasCustomBg = '1';
      if (bgPreviewImg) {
        bgPreviewImg.onerror = function () {
          bgPreviewImg.onerror = null;
          if (fallbackBlob && typeof url === 'string' && url.indexOf('blob:') === 0) {
            readBlobAsDataUrl(fallbackBlob).then(function (dataUrl) {
              if (dataUrl && bgPreviewImg) bgPreviewImg.src = dataUrl;
            }).catch(function () {});
          }
        };
        bgPreviewImg.src = url;
      }
      if (bgPreviewWrap) bgPreviewWrap.hidden = false;
      if (bgEmptyWrap) bgEmptyWrap.hidden = true;
      if (bgMetaTag) bgMetaTag.textContent = labelText || bgPrefs.fileName || '已启用';
      if (bgResetBtn) bgResetBtn.disabled = false;
    } else {
      delete root.dataset.hasCustomBg;
      if (layerImg) {
        layerImg.onerror = null;
        layerImg.removeAttribute('src');
      }
      if (bgPreviewImg) {
        bgPreviewImg.onerror = null;
        bgPreviewImg.removeAttribute('src');
      }
      if (bgPreviewWrap) bgPreviewWrap.hidden = true;
      if (bgEmptyWrap) bgEmptyWrap.hidden = false;
      if (bgResetBtn) bgResetBtn.disabled = true;
    }
    if (prevObjectUrl && prevObjectUrl !== url && prevObjectUrl.indexOf('blob:') === 0) {
      try { URL.revokeObjectURL(prevObjectUrl); } catch (e) {}
    }
  }

  function openBgDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') return reject(new Error('no-idb'));
      try {
        var req = indexedDB.open(BG_DB_NAME, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(BG_STORE_NAME)) {
            db.createObjectStore(BG_STORE_NAME);
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('idb-open-error')); };
      } catch (err) {
        reject(err);
      }
    });
  }

  function saveBgFallbackLocalStorage(dataStr) {
    if (typeof dataStr === 'string' && dataStr.length > 0 && dataStr.length < 2400000) {
      try { localStorage.setItem(BG_FALLBACK_KEY, dataStr); } catch (e) {}
    }
  }

  function persistBgData(blobOrDataUrl, fallbackDataUrl) {
    return openBgDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var settled = false;
        var finishOk = function () {
          if (settled) return;
          settled = true;
          try { db.close(); } catch (e) {}
          try { localStorage.removeItem(BG_FALLBACK_KEY); } catch (e) {}
          resolve(true);
        };
        var finishErr = function (err) {
          if (settled) return;
          settled = true;
          try { db.close(); } catch (e) {}
          reject(err);
        };
        var tx = db.transaction(BG_STORE_NAME, 'readwrite');
        tx.objectStore(BG_STORE_NAME).put(blobOrDataUrl, BG_RECORD_KEY);
        tx.oncomplete = finishOk;
        tx.onerror = function () { finishErr(tx.error || new Error('idb-put-error')); };
        tx.onabort = function () { finishErr(tx.error || new Error('idb-abort-error')); };
      });
    }).catch(function () {
      if (typeof fallbackDataUrl === 'string') {
        saveBgFallbackLocalStorage(fallbackDataUrl);
        return;
      }
      if (typeof blobOrDataUrl === 'string') {
        saveBgFallbackLocalStorage(blobOrDataUrl);
        return;
      }
      if (typeof Blob !== 'undefined' && blobOrDataUrl instanceof Blob && blobOrDataUrl.size <= 1700000) {
        return readBlobAsDataUrl(blobOrDataUrl).then(saveBgFallbackLocalStorage).catch(function () {});
      }
    });
  }

  function clearPersistedBgData() {
    try { localStorage.removeItem(BG_FALLBACK_KEY); } catch (e) {}
    return openBgDb().then(function (db) {
      return new Promise(function (resolve) {
        var settled = false;
        var finish = function () {
          if (settled) return;
          settled = true;
          try { db.close(); } catch (e) {}
          resolve();
        };
        var tx = db.transaction(BG_STORE_NAME, 'readwrite');
        tx.objectStore(BG_STORE_NAME).delete(BG_RECORD_KEY);
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      });
    }).catch(function () {});
  }

  function loadPersistedBgData() {
    var readFallback = function () {
      try { return localStorage.getItem(BG_FALLBACK_KEY) || null; } catch (e) { return null; }
    };
    return openBgDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(BG_STORE_NAME, 'readonly');
        var req = tx.objectStore(BG_STORE_NAME).get(BG_RECORD_KEY);
        req.onsuccess = function () {
          try { db.close(); } catch (e) {}
          resolve(req.result || readFallback());
        };
        req.onerror = function () {
          try { db.close(); } catch (e) {}
          resolve(readFallback());
        };
      });
    }).catch(function () {
      return readFallback();
    });
  }

  function buildNormalizedResult(blob, knownDataUrl) {
    if (!window.__CAT_MCP_APP__ && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined' && blob instanceof Blob) {
      return Promise.resolve({
        stored: blob,
        url: URL.createObjectURL(blob),
        fallbackBlob: blob,
        fallbackDataUrl: knownDataUrl || null,
      });
    }
    if (knownDataUrl) {
      return Promise.resolve({
        stored: knownDataUrl,
        url: knownDataUrl,
        fallbackBlob: null,
        fallbackDataUrl: knownDataUrl,
      });
    }
    return readBlobAsDataUrl(blob).then(function (dataUrl) {
      return {
        stored: blob,
        url: dataUrl,
        fallbackBlob: null,
        fallbackDataUrl: dataUrl,
      };
    });
  }

  function canvasToNormalizedResult(canvas, fallbackBlob) {
    return new Promise(function (resolve) {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob(function (webpBlob) {
          if (webpBlob && webpBlob.size > 0) {
            buildNormalizedResult(webpBlob, null).then(resolve).catch(function () {
              buildNormalizedResult(fallbackBlob, null).then(resolve);
            });
            return;
          }
          canvas.toBlob(function (jpegBlob) {
            if (jpegBlob && jpegBlob.size > 0) {
              buildNormalizedResult(jpegBlob, null).then(resolve).catch(function () {
                buildNormalizedResult(fallbackBlob, null).then(resolve);
              });
              return;
            }
            buildNormalizedResult(fallbackBlob, null).then(resolve);
          }, 'image/jpeg', 0.9);
        }, 'image/webp', 0.9);
        return;
      }
      try {
        var compressed = canvas.toDataURL('image/webp', 0.9);
        if (!compressed || compressed.indexOf('data:image/') !== 0) {
          compressed = canvas.toDataURL('image/jpeg', 0.9);
        }
        resolve({ stored: compressed, url: compressed, fallbackBlob: null, fallbackDataUrl: compressed });
      } catch (err) {
        buildNormalizedResult(fallbackBlob, null).then(resolve);
      }
    });
  }

  function normalizeImageFile(file) {
    var isMimeImg = Boolean(file && file.type && file.type.indexOf('image/') === 0);
    var isExtImg = Boolean(file && !file.type && /\.(png|jpe?g|webp|gif|bmp|avif|jfif)$/i.test(file.name || ''));
    if (!file || (!isMimeImg && !isExtImg)) {
      return Promise.reject(new Error('请选择 PNG / JPG / WebP / GIF 等图片文件'));
    }
    if (file.size > 20 * 1024 * 1024) {
      return Promise.reject(new Error('图片体积超过 20MB，请压缩后再上传'));
    }
    var isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name || '');
    if (isGif || file.size <= 1.8 * 1024 * 1024) {
      return buildNormalizedResult(file, null);
    }
    var canObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
    var prepareProbeUrl = canObjectUrl
      ? Promise.resolve({ probeUrl: URL.createObjectURL(file), isTempBlob: true, knownDataUrl: null })
      : readBlobAsDataUrl(file).then(function (dataUrl) {
          return { probeUrl: dataUrl, isTempBlob: false, knownDataUrl: dataUrl };
        });
    return prepareProbeUrl.then(function (probe) {
      return new Promise(function (resolve) {
        var img = new Image();
        var cleanupProbe = function () {
          if (probe.isTempBlob) {
            try { URL.revokeObjectURL(probe.probeUrl); } catch (e) {}
          }
        };
        img.onload = function () {
          var maxEdge = 2560;
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (!w || !h || (w <= maxEdge && h <= maxEdge)) {
            cleanupProbe();
            buildNormalizedResult(file, probe.knownDataUrl).then(resolve);
            return;
          }
          var scale = maxEdge / Math.max(w, h);
          var tw = Math.max(1, Math.round(w * scale));
          var th = Math.max(1, Math.round(h * scale));
          try {
            var canvas = document.createElement('canvas');
            canvas.width = tw;
            canvas.height = th;
            var ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, tw, th);
            cleanupProbe();
            canvasToNormalizedResult(canvas, file).then(resolve);
          } catch (err) {
            cleanupProbe();
            buildNormalizedResult(file, probe.knownDataUrl).then(resolve);
          }
        };
        img.onerror = function () {
          cleanupProbe();
          buildNormalizedResult(file, probe.knownDataUrl).then(resolve);
        };
        img.src = probe.probeUrl;
      });
    });
  }

  function handleBgFile(file) {
    normalizeImageFile(file).then(function (res) {
      bgPrefs.fileName = file.name || '自定义背景';
      saveBgPrefs();
      applyCustomBgUrl(res.url, bgPrefs.fileName, res.fallbackBlob || null);
      return persistBgData(res.stored, res.fallbackDataUrl).then(function () {
        if (typeof showConsoleToast === 'function') {
          var tip = getCurrentStyleMode() === 'frosted'
            ? '背景图片已更新，已与清透磨砂融合'
            : '背景图片已应用 · 可在面板内切换「清透磨砂」获得通透质感';
          showConsoleToast(tip);
        }
      });
    }).catch(function (err) {
      if (typeof showConsoleToast === 'function') {
        showConsoleToast(err && err.message ? err.message : '背景图片上传失败');
      }
    });
  }

  function setBgPopoverOpen(open) {
    if (!bgPopover || !themeHubBtn) return;
    bgPopover.hidden = !open;
    syncUi();
  }

  if (themeHubBtn && bgPopover) {
    themeHubBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      setBgPopoverOpen(bgPopover.hidden);
    });
    if (bgCloseBtn) {
      bgCloseBtn.addEventListener('click', function () { setBgPopoverOpen(false); });
    }
    document.addEventListener('click', function (ev) {
      if (bgPopover.hidden) return;
      if (bgPopover.contains(ev.target) || themeHubBtn.contains(ev.target)) return;
      setBgPopoverOpen(false);
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && !bgPopover.hidden) setBgPopoverOpen(false);
    });
  }

  function openBgFilePicker() {
    if (!bgFileInput) return;
    bgFileInput.value = '';
    bgFileInput.click();
  }
  if (bgUploadBtn) bgUploadBtn.addEventListener('click', openBgFilePicker);
  if (bgDropzone) {
    bgDropzone.addEventListener('click', openBgFilePicker);
    bgDropzone.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openBgFilePicker();
      }
    });
    ['dragenter', 'dragover'].forEach(function (evtName) {
      bgDropzone.addEventListener(evtName, function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        bgDropzone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach(function (evtName) {
      bgDropzone.addEventListener(evtName, function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        bgDropzone.classList.remove('is-dragover');
      });
    });
    bgDropzone.addEventListener('drop', function (ev) {
      var files = ev.dataTransfer && ev.dataTransfer.files;
      if (files && files[0]) handleBgFile(files[0]);
    });
  }
  if (bgFileInput) {
    bgFileInput.addEventListener('change', function () {
      if (bgFileInput.files && bgFileInput.files[0]) {
        handleBgFile(bgFileInput.files[0]);
      }
    });
  }
  if (bgResetBtn) {
    bgResetBtn.addEventListener('click', function () {
      bgPrefs.fileName = '';
      saveBgPrefs();
      applyCustomBgUrl(null, '');
      clearPersistedBgData();
      if (typeof showConsoleToast === 'function') {
        showConsoleToast('已恢复默认背景');
      }
    });
  }
  if (bgBlurRange) {
    bgBlurRange.addEventListener('input', function () {
      bgPrefs.blur = Math.max(0, Math.min(24, Number(bgBlurRange.value) || 0));
      applyBgPrefsToDom();
      saveBgPrefs();
    });
  }
  if (bgScrimRange) {
    bgScrimRange.addEventListener('input', function () {
      bgPrefs.scrim = Math.max(0, Math.min(85, Number(bgScrimRange.value) || 0));
      applyBgPrefsToDom();
      saveBgPrefs();
    });
  }
  if (cardAlphaRange) {
    cardAlphaRange.addEventListener('input', function () {
      bgPrefs.cardOpacity = Math.max(36, Math.min(90, Number(cardAlphaRange.value) || 62));
      applyBgPrefsToDom();
      saveBgPrefs();
    });
  }
  if (frostedBlurRange) {
    frostedBlurRange.addEventListener('input', function () {
      bgPrefs.frostedBlur = Math.max(0, Math.min(40, Number(frostedBlurRange.value) || 0));
      applyBgPrefsToDom();
      saveBgPrefs();
    });
  }
  if (simpleAlphaRange) {
    simpleAlphaRange.addEventListener('input', function () {
      bgPrefs.simpleCardOpacity = Math.max(20, Math.min(100, Number(simpleAlphaRange.value) || 92));
      applyBgPrefsToDom();
      saveBgPrefs();
    });
  }
  if (bgFitTabs) {
    bgFitTabs.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-bg-fit]') : null;
      if (!btn) return;
      var fit = btn.getAttribute('data-bg-fit');
      if (fit === 'cover' || fit === 'contain') {
        bgPrefs.fit = fit;
        applyBgPrefsToDom();
        saveBgPrefs();
      }
    });
  }

  applyBgPrefsToDom();
  loadPersistedBgData().then(function (stored) {
    if (!stored) return;
    if (typeof stored === 'string') {
      applyCustomBgUrl(stored, bgPrefs.fileName);
    } else if (typeof Blob !== 'undefined' && stored instanceof Blob) {
      if (!window.__CAT_MCP_APP__ && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        applyCustomBgUrl(URL.createObjectURL(stored), bgPrefs.fileName, stored);
      } else {
        readBlobAsDataUrl(stored).then(function (dataUrl) {
          if (dataUrl) applyCustomBgUrl(dataUrl, bgPrefs.fileName);
        }).catch(function () {});
      }
    }
  });
})();

