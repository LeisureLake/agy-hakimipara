const proactiveGroupsApi = "/api/whitelist/proactive-groups";
const proactiveGroupWrites = /* @__PURE__ */ new Set();
let proactiveGroupPageVersion = 0;
async function openProactiveGroups() {
  const t = ++proactiveGroupPageVersion;
  const e = document.getElementById("v2FeatureHub");
  const a = document.getElementById("v2GroupProactivePage");
  const n = document.getElementById("v2GroupProactiveStatus");
  const s = document.getElementById("v2GroupProactiveList");
  const o = document.getElementById("v2OwnerProactivePage");
  const l = document.getElementById("v2MusicConfigPage");
  if (!e || !a || !n || !s)
    return;
  if (o) {
    stopOwnerProactiveTimers();
    o.hidden = true;
  }
  if (l)
    l.hidden = true;
  e.hidden = true;
  a.hidden = false;
  s.replaceChildren();
  n.textContent = "正在读取群白名单…";
  document.getElementById("v2GroupProactiveBack")?.focus({ preventScroll: true });
  window.animateSubPanel?.(a);
  try {
    await Promise.allSettled([...proactiveGroupWrites]);
    const c = await api(proactiveGroupsApi);
    if (t !== proactiveGroupPageVersion)
      return;
    if (!c?.ok)
      throw new Error(c?.error || "读取失败");
    if (!Array.isArray(c.groups) || !c.groups.length) {
      n.textContent = "群白名单为空。请先到「群聊与好友」添加白名单群聊。";
      return;
    }
    n.textContent = c.masterEnabled ? "只在下方已开启的群里主动冒泡（即时保存生效）。" : "总开关已关闭。可预先选群，打开「群聊主动冒泡」总开关后生效。";
    s.innerHTML = c.groups.map(({ id: d, name: u, enabled: p }) => `<div class="v2-feat${p ? "" : " is-off"}"><div class="v2-feat-main"><strong>${esc(u || "群 " + d)}</strong><div class="v2-feat-desc">${esc(u ? `群号 ${d}` : d)}</div></div><label class="v2-switch" title="${p ? "点击关闭" : "点击开启"}"><input type="checkbox" role="switch" aria-checked="${p ? "true" : "false"}" data-proactive-group="${esc(d)}" aria-label="${esc((u || "群") + " " + d + " 主动冒泡")}"${p ? " checked" : ""}><span></span></label></div>`).join("");
    window.staggerRevealCards?.(Array.from(s.children).slice(0, 24), {
      baseDelay: 0,
      stepMs: 20,
      maxDelay: 180
    });
  } catch (c) {
    if (t === proactiveGroupPageVersion)
      n.textContent = "读取群白名单失败：" + (c?.message ?? c);
  }
}
function closeProactiveGroups(t = true) {
  ++proactiveGroupPageVersion;
  const e = document.getElementById("v2GroupProactivePage");
  const a = document.getElementById("v2FeatureHub");
  if (e)
    e.hidden = true;
  if (a)
    a.hidden = false;
  if (t && a) {
    window.animateSubPanel?.(a);
    a.querySelector("[data-open-proactive-groups]")?.focus({ preventScroll: true });
  }
}
async function saveProactiveGroup(t) {
  if (t.__lgSaving)
    return;
  const e = t.checked;
  t.__lgSaving = true;
  const a = t.closest("label.v2-switch");
  a?.classList.add("is-toggle-saving");
  if (a)
    a.title = e ? "点击关闭" : "点击开启";
  t.setAttribute("aria-checked", String(e));
  t.closest(".v2-feat")?.classList.toggle("is-off", !e);
  try {
    const n = await api(proactiveGroupsApi, "POST", { groupId: t.dataset.proactiveGroup, enabled: e });
    if (!n?.ok)
      throw new Error(n?.error || "保存失败");
    showConsoleToast(e ? "✅ 已开启该群主动冒泡" : "⏸ 已关闭该群主动冒泡");
  } catch (n) {
    t.checked = !e;
    t.setAttribute("aria-checked", String(!e));
    if (a)
      a.title = !e ? "点击关闭" : "点击开启";
    t.closest(".v2-feat")?.classList.toggle("is-off", e);
    window.__lgToggleEngine?.syncInput?.(t);
    showConsoleToast("❌ 分群主动冒泡保存失败：" + (n?.message ?? n));
  } finally {
    t.__lgSaving = false;
    a?.classList.remove("is-toggle-saving");
  }
}
document.getElementById("v2GroupProactiveBack")?.addEventListener("click", () => closeProactiveGroups());
const friendProactiveApi = "/api/socialV2/friend-proactive";
let friendProactivePageVersion = 0;
function formatFpTime(t) {
  if (!t)
    return "暂无";
  const e = new Date(Number(t));
  if (Number.isNaN(e.getTime()))
    return "暂无";
  const a = (n) => String(n).padStart(2, "0");
  return `${a(e.getMonth() + 1)}-${a(e.getDate())} ${a(e.getHours())}:${a(e.getMinutes())}`;
}
function renderFriendProactivePage(t) {
  const e = document.getElementById("v2FpMasterSwitch");
  const a = document.getElementById("v2FpCountBadge");
  const n = document.getElementById("v2FpStatus");
  const s = document.getElementById("v2FpFriendSelect");
  const o = document.getElementById("v2FpList");
  if (!o)
    return;
  const l = t?.masterEnabled === true;
  const c = Array.isArray(t?.items) ? t.items : [];
  const d = Array.isArray(t?.availableFriends) ? t.availableFriends : [];
  if (e) {
    e.checked = l;
    e.setAttribute("aria-checked", String(l));
    window.__lgToggleEngine?.syncInput?.(e);
  }
  const u = document.getElementById("v2ProactiveFriendPrivate");
  if (u)
    u.checked = l;
  const p = c.filter((i) => i?.config?.enabled === true).length;
  if (a) {
    a.textContent = `${p}/${c.length} 位已启用`;
    a.className = "v2-op-badge" + (l && p > 0 ? " is-mid" : "");
  }
  if (n) {
    n.textContent = !c.length ? "当前列表为空（默认仅主动私聊主人）。如需让猫猫主动找某位好友搭话，请先在上方添加该好友并设置其独立参数。" : l ? "总开关已开启：以下每位好友将按各自独立参数与防骚扰上限检查主动搭话机会。" : "总开关当前已关闭：可先添加并调好每位好友的独立参数，打开右上角总开关后立即生效。";
  }
  if (s) {
    const i = s.value;
    s.innerHTML = '<option value="">从好友列表选择…</option>' + d.map((r) => `<option value="${esc(r.key)}">${esc(r.name)} (${esc(r.id)})</option>`).join("");
    if (i && d.some((r) => r.key === i))
      s.value = i;
  }
  if (!c.length) {
    o.innerHTML = '<div class="meta lg-inset-box" style="padding:14px;text-align:center">暂无手动添加的好友（默认仅主动私聊主人）。</div>';
    return;
  }
  o.innerHTML = c.map((i) => {
    const r = i.config || {};
    const g = i.runtime || {};
    const m = Math.max(1, Math.round((Number(r.checkIntervalMinMs) || 18e5) / 6e4));
    const y = Math.max(m, Math.round((Number(r.checkIntervalMaxMs) || 54e5) / 6e4));
    const w = Math.max(1, Math.round((Number(r.idleThresholdMs) || 9e5) / 6e4));
    const h = Number.isFinite(Number(r.probability)) ? Number(r.probability) : 0.3;
    const f = Number.isFinite(Number(r.maxUnanswered)) ? Number(r.maxUnanswered) : 2;
    const b = r.nightQuiet !== false;
    const x = String(r.remark || "");
    const v = i.name ? `${i.name} (${i.id})` : `QQ ${i.id}`;
    const k = f > 0 ? `${g.unanswered || 0} / ${f}` : `${g.unanswered || 0}（不限）`;
    const P = f > 0 && (g.unanswered || 0) >= f;
    const E = !i.allowed ? '<span class="v2-op-badge is-paused" title="该好友当前不在私聊准入范围内，无法发送私聊">未在私聊准入内</span>' : P ? '<span class="v2-op-badge is-sleep">连续未回暂停中</span>' : "";
    const $ = !i.allowed ? '<div class="meta" style="padding:8px 10px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><span>⚠️ 该好友当前不在私聊白名单 / 准入范围内，主动搭话与私聊回复均不会发出。</span><button type="button" class="small" data-fp-action="open_access">前往「群聊与白名单」放行 →</button></div>' : "";
    return `<div class="lg-inset-box v2-fp-card${r.enabled ? "" : " is-off"}" data-fp-key="${esc(i.key)}" style="padding:12px 14px;display:flex;flex-direction:column;gap:10px"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><strong style="font-size:13.5px">${esc(v)}</strong><span class="meta">${esc(i.platform === "wechat" ? "微信" : "QQ")}</span>` + E + `<label class="v2-switch" style="margin-left:auto" title="${r.enabled ? "关闭该好友主动搭话" : "开启该好友主动搭话"}"><input type="checkbox" role="switch" data-fp-field="enabled"${r.enabled ? " checked" : ""} aria-label="${esc(v)} 主动搭话开关"><span></span></label></div>` + $ + `<div class="meta" style="display:flex;gap:14px;flex-wrap:wrap"><span>上次对方发信：${esc(formatFpTime(g.lastIncomingAt))}</span><span>连续未回：<b>${esc(k)}</b></span><span>下次检查：${esc(g.nextCheckAt ? formatFpTime(g.nextCheckAt) : l && r.enabled ? "待排程" : "未启用")}</span></div><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;align-items:end"><label class="meta" style="display:flex;flex-direction:column;gap:4px">最小间隔(分)<input type="number" min="1" max="1440" data-fp-field="minMin" value="${m}"></label><label class="meta" style="display:flex;flex-direction:column;gap:4px">最大间隔(分)<input type="number" min="1" max="1440" data-fp-field="maxMin" value="${y}"></label><label class="meta" style="display:flex;flex-direction:column;gap:4px">安静阈值(分)<input type="number" min="1" max="1440" data-fp-field="idleMin" value="${w}"></label><label class="meta" style="display:flex;flex-direction:column;gap:4px">触发概率(0~1)<input type="number" min="0" max="1" step="0.05" data-fp-field="probability" value="${h}"></label><label class="meta" style="display:flex;flex-direction:column;gap:4px">连续未回上限(0不限)<input type="number" min="0" max="10" step="1" data-fp-field="maxUnanswered" value="${f}"></label><label class="apple-check-chip" style="height:34px;justify-content:center" title="23:00-08:00 跳过不打扰"><input type="checkbox" data-fp-field="nightQuiet"${b ? " checked" : ""}><span>夜间免打扰</span></label></div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input type="text" data-fp-field="remark" maxlength="120" value="${esc(x)}" placeholder="可选备注：对该好友的称呼或主动搭话提示（如：叫他阿明，平时聊游戏）" style="flex:1 1 220px" /><button type="button" class="small primary" data-fp-action="save">保存参数</button><button type="button" class="small" data-fp-action="check_now" title="忽略随机概率立即尝试触发一次该好友的主动搭话检查">立即测试</button><button type="button" class="small" data-fp-action="reset_cooldown">重置未回</button><button type="button" class="small" data-fp-action="remove" style="color:var(--danger,#ef4444)">移出</button></div></div>`;
  }).join("");
}
async function fetchFriendProactivePage(t = friendProactivePageVersion) {
  const e = await api(friendProactiveApi);
  if (t !== friendProactivePageVersion)
    return null;
  if (!e?.ok)
    throw new Error(e?.error || "读取失败");
  renderFriendProactivePage(e);
  return e;
}
async function openFriendProactivePage() {
  return openOwnerProactivePage({ focusSection: "friend" });
}
function closeFriendProactivePage(t = true) {
  ++friendProactivePageVersion;
  return closeOwnerProactivePage(t);
}
document.getElementById("v2FpRefreshBtn")?.addEventListener("click", async () => {
  try {
    await fetchFriendProactivePage();
    showConsoleToast("✅ 已刷新好友主动搭话列表");
  } catch (t) {
    showConsoleToast("❌ 刷新失败：" + (t?.message ?? t));
  }
});
document.getElementById("v2FpMasterSwitch")?.addEventListener("change", async (t) => {
  const e = t.target;
  if (e.__lgSaving)
    return;
  const a = e.checked;
  e.__lgSaving = true;
  const n = e.closest("label.v2-switch");
  n?.classList.add("is-toggle-saving");
  try {
    const s = await api(friendProactiveApi, "POST", { action: "master", enabled: a });
    if (!s?.ok)
      throw new Error(s?.error || "保存失败");
    renderFriendProactivePage(s);
    showConsoleToast(a ? "✅ 已开启好友私聊主动搭话总开关" : "⏸ 已关闭好友私聊主动搭话总开关");
  } catch (s) {
    e.checked = !a;
    window.__lgToggleEngine?.syncInput?.(e);
    showConsoleToast("❌ 保存失败：" + (s?.message ?? s));
  } finally {
    e.__lgSaving = false;
    n?.classList.remove("is-toggle-saving");
  }
});
document.getElementById("v2FpAddBtn")?.addEventListener("click", async () => {
  const t = document.getElementById("v2FpFriendSelect");
  const e = document.getElementById("v2FpManualQq");
  const a = String(e?.value || "").trim() || String(t?.value || "").trim();
  if (!a) {
    showConsoleToast("请先选择好友或输入 QQ 号");
    return;
  }
  try {
    const n = await api(friendProactiveApi, "POST", { action: "upsert", key: a });
    if (!n?.ok)
      throw new Error(n?.error || "添加失败");
    if (e)
      e.value = "";
    if (t)
      t.value = "";
    renderFriendProactivePage(n);
    const s = a.replace(/^(?:qq|wechat):(?:private:)?/i, "");
    const o = Array.isArray(n.items) ? n.items.find((l) => l && (l.key === a || l.id === s)) : null;
    if (o && !o.allowed) {
      showConsoleToast("⚠️ 已添加好友，但该好友不在私聊白名单/准入内，请先到「群聊与白名单」放行后才会生效");
    } else {
      showConsoleToast("✅ 已添加好友并创建独立配置");
    }
  } catch (n) {
    showConsoleToast("❌ 添加失败：" + (n?.message ?? n));
  }
});
document.getElementById("v2FpList")?.addEventListener("change", async (t) => {
  const e = t.target.closest('input[data-fp-field="enabled"]');
  if (!e)
    return;
  const a = e.closest(".v2-fp-card");
  const n = a?.dataset?.fpKey;
  if (!a || !n)
    return;
  try {
    const s = await api(friendProactiveApi, "POST", { action: "upsert", key: n, config: collectFpCardConfig(a) });
    if (!s?.ok)
      throw new Error(s?.error || "保存失败");
    renderFriendProactivePage(s);
    showConsoleToast(e.checked ? "✅ 已开启该好友主动搭话" : "⏸ 已关闭该好友主动搭话");
  } catch (s) {
    e.checked = !e.checked;
    showConsoleToast("❌ 保存失败：" + (s?.message ?? s));
  }
});
document.getElementById("v2FpList")?.addEventListener("click", async (t) => {
  const e = t.target.closest("button[data-fp-action]");
  if (!e)
    return;
  const a = e.closest(".v2-fp-card");
  const n = a?.dataset?.fpKey;
  const s = e.dataset.fpAction;
  if (s === "open_access") {
    if (typeof setConsolePage === "function")
      setConsolePage("sessions", { focus: true, target: "section-sessions" });
    return;
  }
  if (!a || !n)
    return;
  e.disabled = true;
  try {
    if (s === "save") {
      const o = await api(friendProactiveApi, "POST", {
        action: "upsert",
        key: n,
        config: collectFpCardConfig(a)
      });
      if (!o?.ok)
        throw new Error(o?.error || "保存失败");
      renderFriendProactivePage(o);
      showConsoleToast("✅ 已保存该好友的独立参数");
    } else if (s === "remove") {
      const o = await api(friendProactiveApi, "POST", { action: "remove", key: n });
      if (!o?.ok)
        throw new Error(o?.error || "移除失败");
      renderFriendProactivePage(o);
      showConsoleToast("已将该好友移出主动搭话列表");
    } else if (s === "reset_cooldown") {
      const o = await api(friendProactiveApi, "POST", { action: "reset_cooldown", key: n });
      if (!o?.ok)
        throw new Error(o?.error || "重置失败");
      renderFriendProactivePage(o);
      showConsoleToast("✅ 已重置该好友的未回冷却计数");
    } else if (s === "check_now") {
      const o = await api(friendProactiveApi, "POST", { action: "check_now", key: n, force: true });
      if (o?.items)
        renderFriendProactivePage(o);
      if (!o?.ok)
        throw new Error(o?.error || o?.actionResult?.error || "触发失败");
      showConsoleToast("✅ 已触发该好友的一次主动搭话检查");
    }
  } catch (o) {
    showConsoleToast("❌ 操作失败：" + (o?.message ?? o));
  } finally {
    e.disabled = false;
  }
});
window.openFriendProactivePage = openFriendProactivePage;
window.closeFriendProactivePage = closeFriendProactivePage;
