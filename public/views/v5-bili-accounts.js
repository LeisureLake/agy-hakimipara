function biliNode(e) {
  return document.getElementById(e);
}
function renderBiliNavBadge(e) {
  const t = biliNode("navBiliBadge");
  if (!t)
    return;
  if (e && e.loggedIn) {
    t.textContent = e.enabled ? "监听中" : "已连接";
  } else {
    t.textContent = "扫码";
  }
}
function stopBiliQrPollLoop() {
  if (biliQrPollTimer) {
    clearInterval(biliQrPollTimer);
    biliQrPollTimer = null;
  }
}
var biliShareCandidatesCache = globalThis.biliShareCandidatesCache || [];
var biliMemberBindingsState = [];
var biliJoinedGroupsCache = [];
var biliGroupMembersCache = [];
function renderBiliMemberBindingsList() {
  const e = biliNode("biliMemberBindingsList");
  if (!e)
    return;
  if (!Array.isArray(biliMemberBindingsState) || biliMemberBindingsState.length === 0) {
    e.textContent = "当前尚未绑定 B 站好友与群友对应关系。";
    return;
  }
  e.innerHTML = "";
  const t = document.createElement("div");
  t.className = "row";
  t.style.cssText = "gap:6px;flex-wrap:wrap";
  biliMemberBindingsState.forEach((i, o) => {
    const n = document.createElement("span");
    n.className = "pill";
    n.style.cssText = "display:inline-flex;align-items:center;gap:6px";
    const r = i.platform === "wechat" ? "微信群" : "QQ群";
    const l = i.groupName ? `${i.groupName}(${i.groupId})` : i.groupId;
    const a = i.nickname ? `${i.nickname}(${i.userId})` : i.userId;
    const c = document.createElement("span");
    c.textContent = `UID:${i.mid} ↔ [${r} ${l}] ${a}`;
    const s = document.createElement("button");
    s.type = "button";
    s.className = "small";
    s.style.cssText = "padding:0 6px;min-height:20px;line-height:18px";
    s.textContent = "解绑";
    s.addEventListener("click", () => {
      biliMemberBindingsState.splice(o, 1);
      renderBiliMemberBindingsList();
    });
    n.appendChild(c);
    n.appendChild(s);
    t.appendChild(n);
  });
  e.appendChild(t);
}
async function loadBiliJoinedGroupsForBinding() {
  const e = biliNode("biliBindGroupSelect");
  if (!e)
    return;
  try {
    const t = await api("/api/bili/admin/joined-groups");
    if (!t?.ok || !Array.isArray(t.groups))
      return;
    biliJoinedGroupsCache = t.groups;
    const i = e.value;
    e.innerHTML = '<option value="">选择已加入的群…</option>';
    for (const o of t.groups) {
      const n = document.createElement("option");
      n.value = `${o.platform}:${o.groupId}`;
      n.textContent = o.label || `${o.groupName} (${o.groupId})`;
      n.dataset.groupName = o.groupName || "";
      e.appendChild(n);
    }
    if (i && Array.from(e.options).some((o) => o.value === i)) {
      e.value = i;
    }
  } catch {
    globalThis.noteFallback?.("bilibili:fallback:loadBiliJoinedGroupsForBinding.api");
  }
}
async function loadBiliGroupMembersForBinding(e) {
  const t = biliNode("biliBindMemberSelect");
  if (!t)
    return;
  if (!e || !e.includes(":")) {
    t.innerHTML = '<option value="">先选择群后再选群友…</option>';
    biliGroupMembersCache = [];
    return;
  }
  const [i, o] = e.split(":");
  t.innerHTML = '<option value="">正在加载群友…</option>';
  try {
    const n = await api(`/api/bili/admin/group-members?platform=${encodeURIComponent(i)}&groupId=${encodeURIComponent(o)}`);
    const r = Array.isArray(n?.members) ? n.members : [];
    biliGroupMembersCache = r;
    t.innerHTML = r.length ? '<option value="">选择对应群友…</option>' : '<option value="">未读到在线群成员（确认 OneBot 在线或群内已有发言记录）</option>';
    for (const l of r) {
      const a = document.createElement("option");
      a.value = l.userId;
      a.textContent = l.label || `${l.displayName || l.userId} (${l.userId})`;
      a.dataset.nickname = l.displayName || l.card || l.nickname || "";
      t.appendChild(a);
    }
  } catch {
    t.innerHTML = '<option value="">加载群成员失败</option>';
  }
}
async function refreshBiliAdmin({ verify: e = false, fillForm: t = false } = {}) {
  try {
    const i = await api(`/api/bili/admin/status${e ? "?verify=1" : ""}`);
    if (i && i.ok) {
      renderBiliStatusCard(i);
      if (t && i.config)
        fillBiliConfigForm(i.config);
    }
    return i;
  } catch (i) {
    return { ok: false, error: i?.message ?? String(i) };
  }
}
async function startBiliQrFlow() {
  const e = biliNode("biliQrStage");
  const t = biliNode("biliQrImg");
  const i = biliNode("biliQrStatusTitle");
  const o = biliNode("biliQrStatusHint");
  const n = biliNode("biliQrStartBtn");
  const r = biliNode("biliQrRefreshBtn");
  const l = biliNode("biliAccountMeta");
  stopBiliQrPollLoop();
  biliActiveQrId = "";
  const a = n ? n.textContent : "生成扫码二维码";
  if (n) {
    n.disabled = true;
    n.textContent = "正在生成…";
  }
  if (r)
    r.disabled = true;
  try {
    const c = await api("/api/bili/admin/qr/start", "POST", {});
    if (!c || !c.ok || !c.image) {
      const d = c?.error || "生成二维码失败";
      if (l)
        l.textContent = "❌ " + d;
      showConsoleToast("❌ " + d);
      return;
    }
    const s = c.id;
    biliActiveQrId = c.id;
    t.src = c.image;
    i.textContent = "请使用手机哔哩哔哩 App 扫描二维码";
    o.textContent = "打开 B 站 App →「我的」右上角扫一扫 → 在手机上点击确认登录（有效期 3 分钟）";
    e.hidden = false;
    if (typeof animateSubPanel === "function")
      animateSubPanel(e);
    e.scrollIntoView({ behavior: "smooth", block: "nearest" });
    biliQrPollTimer = setInterval(async () => {
      if (document.hidden || currentConsolePage !== "bilibili" || !biliActiveQrId)
        return;
      try {
        const d = await api("/api/bili/admin/qr/poll", "POST", { id: s });
        if (s !== biliActiveQrId)
          return;
        if (!d.ok) {
          i.textContent = "扫码状态异常";
          o.textContent = d.error || "请点击重新生成";
          stopBiliQrPollLoop();
          return;
        }
        if (d.status === "scanned") {
          i.textContent = "📱 已扫码！请在手机上点击「确认登录」";
          o.textContent = "等待手机端确认授权中…";
        } else if (d.status === "expired") {
          i.textContent = "⌛ 二维码已过期";
          o.textContent = "请点击下方「重新生成」获取新二维码";
          stopBiliQrPollLoop();
        } else if (d.status === "success") {
          stopBiliQrPollLoop();
          biliActiveQrId = "";
          e.hidden = true;
          showConsoleToast(`🎉 B站扫码成功：${d.account?.uname || ""} (UID:${d.account?.mid || ""})`);
          await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
        } else if (d.status === "error" || d.status === "cancelled") {
          i.textContent = "扫码已结束";
          o.textContent = d.error || "请点击重新生成";
          stopBiliQrPollLoop();
        }
      } catch {
        globalThis.noteFallback?.("bilibili:cleanup:startBiliQrFlow.stopBiliQrPollLoop");
      }
    }, 2200);
  } catch (c) {
    const s = "二维码生成失败：" + (c?.message ?? c);
    if (l)
      l.textContent = "❌ " + s;
    showConsoleToast("❌ " + s);
  } finally {
    if (n) {
      n.disabled = false;
      n.textContent = a;
    }
    if (r)
      r.disabled = false;
  }
}
biliNode("biliQrStartBtn")?.addEventListener("click", startBiliQrFlow);
biliNode("biliQrRefreshBtn")?.addEventListener("click", startBiliQrFlow);
biliNode("biliQrCancelBtn")?.addEventListener("click", async () => {
  stopBiliQrPollLoop();
  const e = biliActiveQrId;
  biliActiveQrId = "";
  biliNode("biliQrStage").hidden = true;
  if (e) {
    try {
      await api("/api/bili/admin/qr/cancel", "POST", { id: e });
    } catch {
      globalThis.noteFallback?.("bilibili:fallback:api");
    }
  }
});
biliNode("biliVerifyBtn")?.addEventListener("click", async () => {
  const e = await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
  if (e?.ok && e.status?.loggedIn) {
    showConsoleToast(`✅ B站在线校验正常：${e.status.account?.uname} (UID:${e.status.account?.mid})`);
  } else {
    showConsoleToast(e?.status?.onlineError || "当前尚未登录 B 站账号");
  }
});
biliNode("biliLogoutBtn")?.addEventListener("click", async () => {
  const e = await uiConfirm("确定要退出当前连接的 B 站账号并清除本机保存的登录凭据吗？");
  if (!e)
    return;
  stopBiliQrPollLoop();
  biliActiveQrId = "";
  biliNode("biliQrStage").hidden = true;
  await api("/api/bili/admin/logout", "POST", {});
  await refreshBiliAdmin({ verify: false, fillForm: false });
  showConsoleToast("已退出 B 站账号");
});
biliNode("biliSaveCookieBtn")?.addEventListener("click", async () => {
  const e = biliNode("biliCookieMsg");
  const t = biliNode("biliRawCookie").value.trim();
  const i = biliNode("biliSessdata").value.trim();
  const o = biliNode("biliJct").value.trim();
  e.textContent = "正在向 B 站校验凭据…";
  e.className = "meta";
  try {
    const n = await api("/api/bili/admin/cookie", "POST", { rawCookie: t, sessdata: i, bili_jct: o });
    if (n.ok && n.account) {
      biliNode("biliRawCookie").value = "";
      biliNode("biliSessdata").value = "";
      biliNode("biliJct").value = "";
      e.textContent = `✅ 已验证并登录：${n.account.uname} (UID: ${n.account.mid})`;
      e.className = "meta ok";
      await refreshBiliAdmin({ verify: true, fillForm: !biliFormLoaded });
    } else {
      e.textContent = "❌ " + (n.error || "Cookie 验证失败");
      e.className = "meta err";
    }
  } catch (n) {
    e.textContent = "❌ " + (n?.message ?? n);
    e.className = "meta err";
  }
});
biliNode("biliRoamTargetAddBtn")?.addEventListener("click", () => {
  const e = biliNode("biliRoamTargetPicker");
  const t = biliNode("biliRoamShareTarget");
  if (!e || !t)
    return;
  const i = String(e.value || "").trim();
  if (!i) {
    showConsoleToast("请先在下拉框选择一个白名单 QQ 群 / 私聊或 B 站私信");
    return;
  }
  const o = splitBiliRoamTargetInput(t.value).map(normalizeBiliRoamTokenClient).filter(Boolean);
  if (!o.includes(i))
    o.push(i);
  t.value = [...new Set(o)].join(", ");
  e.value = "";
  renderBiliTargetChips();
});
biliNode("biliRoamShareTarget")?.addEventListener("input", () => {
  renderBiliTargetChips();
});
async function saveBiliConfig(e) {
  if (e) {
    e.textContent = "保存中…";
    e.className = "meta";
  }
  try {
    const t = biliNode("biliRoamShareTarget").value.trim();
    const i = splitBiliRoamTargetInput(t);
    const o = {
      ownerMid: biliNode("biliOwnerMid").value.trim(),
      ownerName: biliNode("biliOwnerName").value.trim() || "主人",
      allowMids: biliNode("biliAllowMids").value.trim(),
      memberBindings: biliMemberBindingsState.map((r) => ({ ...r })),
      enabled: biliNode("biliEnabled").checked,
      listenDm: biliNode("biliListenDm").checked,
      listenMentions: biliNode("biliListenMentions").checked,
      allowSendDm: biliNode("biliAllowSendDm").checked,
      allowPublicComment: biliNode("biliAllowPublicComment").checked,
      digestForwardEnabled: Boolean(biliNode("biliDigestForwardEnabled")?.checked),
      digestForwardIncludeVideo: Boolean(biliNode("biliDigestForwardIncludeVideo")?.checked ?? true),
      digestForwardMaxVideoSec: (() => {
        const r = biliNode("biliDigestForwardMaxVideoSec")?.value?.trim() ?? "";
        return r === "" ? 300 : Number(r);
      })(),
      pollIntervalSec: Number(biliNode("biliPollSec").value) || 25,
      dailyCommentLimit: biliNode("biliDailyCommentLimit").value.trim() === "" ? 10 : Number(biliNode("biliDailyCommentLimit").value),
      roamEnabled: biliNode("biliRoamEnabled").checked,
      roamWindow: biliNode("biliRoamWindow").value.trim() || "20:00-23:30",
      roamDailyMax: biliNode("biliRoamDailyMax").value.trim() === "" ? 5 : Number(biliNode("biliRoamDailyMax").value),
      roamShareTarget: t,
      roamShareTargets: i,
      roamShareCover: Boolean(biliNode("biliRoamShareCover")?.checked ?? true),
      roamCommentEnabled: Boolean(biliNode("biliRoamCommentEnabled")?.checked),
      roamKeywords: biliNode("biliRoamKeywords").value.trim(),
      roamBlacklist: biliNode("biliRoamBlacklist").value.trim()
    };
    const n = await api("/api/bili/admin/config", "POST", { config: o });
    if (n.ok) {
      renderBiliStatusCard(n);
      fillBiliConfigForm(n.config);
      if (e) {
        e.textContent = n.warn ? `✅ 已保存 · ⚠️ ${n.warn}` : "✅ 已保存并立即生效";
        e.className = n.warn ? "meta warn" : "meta ok";
      }
      showConsoleToast(n.warn ? "已保存配置（请注意警告提示）" : "已保存 B 站接入配置");
    } else {
      if (e) {
        e.textContent = "❌ " + (n.error || "保存失败");
        e.className = "meta err";
      }
    }
  } catch (t) {
    if (e) {
      e.textContent = "❌ " + (t?.message ?? t);
      e.className = "meta err";
    }
  }
}
biliNode("biliBindGroupSelect")?.addEventListener("change", function() {
  void loadBiliGroupMembersForBinding(this.value);
});
biliNode("biliBindRefreshGroupsBtn")?.addEventListener("click", async () => {
  await loadBiliJoinedGroupsForBinding();
  const e = biliNode("biliBindGroupSelect")?.value || "";
  if (e)
    await loadBiliGroupMembersForBinding(e);
  if (typeof showConsoleToast === "function")
    showConsoleToast("已刷新群与群友列表");
});
biliNode("biliBindMemberSelect")?.addEventListener("change", function() {
  const e = biliNode("biliBindNickInput");
  const t = this.options?.[this.selectedIndex];
  if (e && t?.dataset?.nickname && !e.value.trim()) {
    e.value = t.dataset.nickname;
  }
});
biliNode("biliBindAddBtn")?.addEventListener("click", () => {
  const e = biliNode("biliBindGroupSelect");
  const t = biliNode("biliBindMemberSelect");
  const i = biliNode("biliBindMidInput");
  const o = biliNode("biliBindNickInput");
  const n = String(e?.value || "").trim();
  const r = String(t?.value || "").trim();
  const l = String(i?.value || "").trim();
  const a = String(biliNode("biliOwnerMid")?.value || "").trim();
  if (!n || !n.includes(":")) {
    showConsoleToast("⚠️ 请先选择一个已加入的群");
    return;
  }
  if (!r) {
    showConsoleToast("⚠️ 请选择要绑定的群友");
    return;
  }
  if (!/^[1-9]\d{0,19}$/.test(l)) {
    showConsoleToast("⚠️ 请输入有效的 B 站数字 UID");
    return;
  }
  if (a && l === a) {
    showConsoleToast("⚠️ 该 UID 与主人 B 站 UID 相同，无需作为普通群友绑定");
    return;
  }
  const [c, s] = n.split(":");
  const d = e.options?.[e.selectedIndex];
  const v = t.options?.[t.selectedIndex];
  const f = String(d?.dataset?.groupName || "").trim();
  const g = String(o?.value || "").trim() || String(v?.dataset?.nickname || "").trim() || r;
  const b = biliMemberBindingsState.findIndex((m) => String(m.mid) === l);
  const p = { mid: l, platform: c, groupId: s, groupName: f, userId: r, nickname: g };
  if (b >= 0)
    biliMemberBindingsState[b] = p;
  else
    biliMemberBindingsState.push(p);
  const u = biliNode("biliAllowMids");
  if (u) {
    const m = u.value.split(/[\s,，;；]+/).map((C) => C.trim()).filter(Boolean);
    if (!m.includes(l)) {
      m.push(l);
      u.value = m.join(", ");
    }
  }
  if (i)
    i.value = "";
  if (o)
    o.value = "";
  renderBiliMemberBindingsList();
  void saveBiliConfig(biliNode("biliSaveConfigMsg"));
});
biliNode("biliSaveConfigBtn")?.addEventListener("click", () => {
  void saveBiliConfig(biliNode("biliSaveConfigMsg"));
});
biliNode("biliSaveRoamBtn")?.addEventListener("click", () => {
  void saveBiliConfig(biliNode("biliSaveRoamMsg"));
});
biliNode("biliRoamCommentEnabled")?.addEventListener("change", function() {
  const e = biliNode("biliAllowPublicComment");
  if (this.checked && e && !e.checked) {
    showConsoleToast("⚠️ 请同步勾选上方「允许发表公开 B 站评论/回复」总开关并保存，否则主动留评不会实际触发");
  }
});
biliNode("biliTestDmBtn")?.addEventListener("click", async () => {
  const e = biliNode("biliTestDmMsg");
  const t = biliNode("biliTestDmMid").value.trim() || biliNode("biliOwnerMid").value.trim();
  const i = biliNode("biliTestDmText").value.trim();
  e.textContent = "发送中…";
  e.className = "meta";
  try {
    const o = await api("/api/bili/admin/test-dm", "POST", { toMid: t, text: i });
    if (o.ok) {
      e.textContent = `✅ 已送达 UID:${o.toMid}（回执: ${(o.receipts || []).join(", ")}）`;
      e.className = "meta ok";
    } else {
      e.textContent = "❌ " + (o.error || "发送失败");
      e.className = "meta err";
    }
  } catch (o) {
    e.textContent = "❌ " + (o?.message ?? o);
    e.className = "meta err";
  }
});
biliNode("biliRoamNowBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  const e = biliNode("biliRoamNowMsg");
  e.textContent = "⏳ 正在按选题偏好静默搜片并唤醒哈基米品鉴…";
  e.className = "meta";
  try {
    const t = await api("/api/bili/admin/roam-now", "POST", {});
    if (!t.ok) {
      e.textContent = "❌ " + (t.error || "试逛失败");
      e.className = "meta err";
    } else if (!t.triggered) {
      e.textContent = `ℹ️ 未触发新分享（原因：${t.reason || "暂无未看过的候选视频"}）`;
      e.className = "meta";
    } else if (!t.deliveredTo && t.warn) {
      e.textContent = `⚠️ 已挑出《${t.title}》(${t.bvid}) · ${t.warn}`;
      e.className = "meta warn";
    } else {
      const i = Array.isArray(t.coverSentTargets) && t.coverSentTargets.length ? `（开口分享时自动附封面：${t.coverSentTargets.join(", ")}）` : "";
      const o = t.warn ? ` · ⚠️ ${t.warn}` : "";
      e.textContent = `✅ 已刷到《${t.title}》(${t.bvid})，已投递给 ${t.deliveredTo}${i}${o}！可前往「实时围观」查看`;
      e.className = t.warn ? "meta warn" : "meta ok";
    }
  } catch (t) {
    e.textContent = "❌ " + (t?.message ?? t);
    e.className = "meta err";
  } finally {
    this.disabled = false;
  }
});
biliNode("biliPreviewBtn")?.addEventListener("click", async function() {
  const e = biliNode("biliPreviewTarget").value.trim();
  const t = biliNode("biliPreviewVisualMode")?.value || "auto";
  const i = biliNode("biliPreviewMsg");
  const o = biliNode("biliPreviewOutput");
  const n = biliNode("biliPreviewVisualWrap");
  const r = biliNode("biliPreviewVisualImg");
  const l = biliNode("biliPreviewVisualCaption");
  if (!e) {
    i.textContent = "❌ 请输入 BV 号或视频链接";
    i.className = "meta err";
    return;
  }
  this.disabled = true;
  i.textContent = t === "grid" ? "⏳ 正在拉取视频并调用本机 FFmpeg 抽取 3×3 九宫格雪碧图…" : "⏳ 正在拉取视频信息、画面、字幕与热评…";
  i.className = "meta";
  o.hidden = true;
  if (n)
    n.hidden = true;
  try {
    const a = await api(`/api/bili/admin/video-preview?target=${encodeURIComponent(e)}&visual=${encodeURIComponent(t)}`);
    if (!a.ok) {
      i.textContent = "❌ " + (a.error || "解析失败");
      i.className = "meta err";
      return;
    }
    i.textContent = `✅ 解析成功：${a.bvid}（时长 ${a.durationText}${a.visual ? " · " + a.visual.note : ""}）`;
    i.className = "meta ok";
    if (n && r && a.visual?.base64 && a.visual?.mimeType) {
      r.src = `data:${a.visual.mimeType};base64,${a.visual.base64}`;
      if (l)
        l.textContent = `${a.visual.note}（约 ${Math.round((a.visual.bytes || 0) / 1024)} KB，仅占 1 张多模态图 Token）`;
      n.hidden = false;
    }
    const c = [
      `【标题】${a.title}`,
      `【UP主】${a.owner?.name} (UID: ${a.owner?.mid})  ｜  播放 ${a.stat?.view} · 弹幕 ${a.stat?.danmaku} · 点赞 ${a.stat?.like} · 硬币 ${a.stat?.coin}`,
      a.desc ? `【简介】${a.desc.slice(0, 220)}${a.desc.length > 220 ? "…" : ""}` : "",
      a.subtitle ? `
【字幕 (${a.subtitle.lanDoc || a.subtitle.lan}, 共 ${a.subtitle.totalLines} 行)】
` + a.subtitle.lines.slice(0, 8).join("\n") : "\n【字幕】（该视频暂无公开 CC/AI 字幕轨道，已自动启用视觉画面模式兜底）",
      Array.isArray(a.comments) && a.comments.length ? `
【热门评论 (${a.comments.length} 条)】
` + a.comments.slice(0, 5).map((s, d) => `${d + 1}. [♥${s.like}] ${s.uname}：${s.message}`).join("\n") : ""
    ].filter(Boolean);
    o.textContent = c.join("\n");
    o.hidden = false;
  } catch (a) {
    i.textContent = "❌ " + (a?.message ?? a);
    i.className = "meta err";
  } finally {
    this.disabled = false;
  }
});
