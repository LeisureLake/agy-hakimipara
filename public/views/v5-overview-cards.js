function renderOverviewPresetDetails(n, a, t = {}) {
  const e = document.getElementById("ovPresetName"), o = document.getElementById("ovPresetDot"), s = document.getElementById("ovPresetMeta"), i = document.getElementById("ovPresetTools"), l = document.getElementById("ovPresetQuotaText"), u = document.getElementById("ovPresetQuotaFill");
  if (!e || !o || !s)
    return;
  if (!n || typeof n != "object") {
    o.className = a ? "ov-dot is-err" : "ov-dot is-idle", a && (e.textContent = "已暂停");
    return;
  }
  const c = n.wake || {}, m = n.proactive || {}, w = n.sticker || {}, r = n.voice?.tts?.enabled === !0, g = w.enabled !== !1, h = n.kaomoji?.enabled === !0, p = m.enabled === !0, k = c.preSleepWaitEnabled === !0, f = t.slang || __ovLastSocialV2Slang || {}, y = !!(f.autoExtract || f.autoResearch), b = Math.round(Number(c.recommendedProbability ?? 0.05) * 100), S = Number(c.maxWakePerHour ?? 12);
  if (e.textContent = detectOverviewPresetLabel(n), a || n.enabled === !1 ? o.className = "ov-dot is-err" : o.className = "ov-dot is-ok", s.textContent = `接话 ${b}% · 限 ${S}次/时`, s.title = `随机接话概率 ${b}%，每小时最多唤醒 ${S} 次`, i) {
    const v = n.tools && typeof n.tools == "object" ? Object.values(n.tools) : [], _ = v.length, x = v.reduce((T, P) => T + +(P === !0), 0);
    i.textContent = _ > 0 ? `工具 ${x}/${_}` : "工具 —", i.title = _ > 0 ? `已开启 ${x} / ${_} 个工具` : "";
  }
  const E = [
    ["表情包", g],
    ["颜文字", h],
    ["语音", r],
    ["冒泡", p],
    ["黑话", y],
    ["蹲守", k]
  ].filter(([, v]) => v).map(([v]) => v), B = document.getElementById("ovPresetSummary");
  B && (B.textContent = `已开 ${E.length} 项能力`, B.title = E.length ? `已开启：${E.join("、")}` : "未开启附加表达能力");
  const C = t.wakeHourly || __ovLastWakeHourly;
  if (l && u)
    if (C && typeof C == "object") {
      const v = Number(C.usedMax) || 0, _ = Number(C.limit) || S;
      l.textContent = _ > 0 ? `本小时唤醒 ${v}/${_}` : `本小时唤醒 ${v} 次`, l.title = `单会话过去 1 小时最高 ${v} 次，全部会话共 ${Number(C.usedTotal) || 0} 次`;
      const x = _ > 0 ? Math.min(100, Math.max(0, Math.round(v / _ * 100))) : 0;
      u.style.width = `${x}%`, u.className = "ov-quota-fill" + (_ > 0 && v >= _ ? " is-full" : _ > 0 && v / _ >= 0.8 ? " is-warn" : "");
    } else
      l.textContent = S > 0 ? `本小时上限 ${S} 次` : "本小时唤醒 —", u.style.width = "0%", u.className = "ov-quota-fill";
}
function formatOvRelativeTime(n) {
  const a = Number(n);
  if (!Number.isFinite(a) || a <= 0)
    return "";
  const t = Math.max(0, Math.floor((Date.now() - a) / 1e3));
  return t < 60 ? "刚刚有消息" : t < 3600 ? `${Math.floor(t / 60)}分钟前有消息` : t < 86400 ? `${Math.floor(t / 3600)}小时前有消息` : `${Math.floor(t / 86400)}天前有消息`;
}
function setOvChannelRowState(n, a, t, e, o, s, i = "") {
  const l = document.getElementById(a), u = document.getElementById(n), c = document.getElementById(t);
  l && (l.className = `ov-dot ${s || "is-idle"}`), c && (c.textContent = String(o || "—")), u && (u.title = `${e}：${i || o || "—"}（点击配置）`);
}
function renderOverviewMemoryTile(n) {
  const a = document.getElementById("ovMemoryMain"), t = document.getElementById("ovMemoryMeta"), e = document.getElementById("ovMemoryState"), o = document.getElementById("ovMemoryDot"), s = document.getElementById("ovMemFlagFacts"), i = document.getElementById("ovMemFlagWiki"), l = document.getElementById("ovMemFlagEvents");
  if (!a)
    return;
  const u = n && typeof n == "object" ? n : typeof memUiState < "u" && memUiState?.overview ? memUiState.overview : null;
  if (!u || typeof u != "object")
    return;
  const c = u.counts || {}, m = Array.isArray(u.profiles) ? u.profiles : [];
  let w = Number(c.l2 || 0);
  m.length && (w = typeof mergeProfilesByUser == "function" ? mergeProfilesByUser(m).length : m.length);
  const r = Number(c.l1 || 0), g = Number(c.wikiPages || 0), h = Number(c.l0 || 0), p = Number(c.dmProfiles || 0), k = Number(c.conflicts || 0), f = Number(c.dlqPending || 0);
  if (a.textContent = `${w} 画像`, e && (e.textContent = k > 0 ? `待裁决 ${k}` : `星图 ${w + r}`), t && (t.textContent = f > 0 ? `待重试 ${f}` : `私聊 ${p}`), o && (o.className = f > 0 ? "ov-dot is-err" : k > 0 ? "ov-dot is-active" : "ov-dot is-ok"), s && (s.textContent = `事实 ${r}`, s.classList.toggle("is-on", r > 0)), i && (i.textContent = `Wiki ${g}`, i.classList.toggle("is-on", g > 0)), l) {
    const b = h >= 1e4 ? `${(h / 1e3).toFixed(1)}k` : String(h);
    l.textContent = `事件 ${b}`, l.classList.toggle("is-on", h > 0);
  }
  const y = document.getElementById("navMemoryCount");
  y && (y.textContent === "—" || !y.textContent) && (y.textContent = String(w));
}
function renderOverviewChannelsTile(n, a, t) {
  const e = document.getElementById("ovChannelsSummary"), o = n && typeof n == "object" ? n : {}, s = o.bilibili || {};
  let i = "未登录", l = "未登录", u = "is-idle";
  if (s.loggedIn) {
    const r = s.enabled ? "监听中" : "已连接", g = s.quota;
    i = r, l = g && Number.isFinite(Number(g.commentsLimit)) ? `${r} · 评论 ${Number(g.commentsUsed || 0)}/${Number(g.commentsLimit)}` : r, u = "is-ok";
  }
  setOvChannelRowState("ovChBiliChip", "ovChBiliDot", "ovChBiliDetail", "B站", i, u, l);
  let c = "空闲", m = "is-idle";
  if (a && typeof a == "object")
    a.watch?.running ? (c = "刷片中", m = "is-active is-pulse") : a.runtime?.connected && (a.runtime?.state?.hasVideo && a.runtime?.state?.paused === !1 ? (c = "播放中", m = "is-active is-pulse") : (c = a.runtime?.windowState === "minimized" ? "待命" : "已就绪", m = "is-ok"));
  else {
    const r = document.getElementById("navDouyinBadge")?.textContent?.trim();
    r && (c = r === "后台待命" ? "待命" : r, r === "刷片中" || r === "播放中" ? m = "is-active is-pulse" : (r === "已就绪" || r === "后台待命") && (m = "is-ok"));
  }
  (() => {
    setOvChannelRowState("ovChDouyinChip", "ovChDouyinDot", "ovChDouyinDetail", "抖音", c, m);
    const r = o.wechat || {};
    let g = "去接入", h = "去接入 →", p = "is-idle";
    if (r.enabled)
      if (r.connected) {
        const d = r.lastPacketAt > 0 ? formatOvRelativeTime(r.lastPacketAt) : "";
        g = "已连接", h = d ? `已连接 · ${d}` : "已连接", p = "is-ok";
      } else
        g = "待连接", h = "待连接", p = "is-idle";
    setOvChannelRowState("ovChWechatChip", "ovChWechatDot", "ovChWechatDetail", "微信", g, p, h);
    const k = document.getElementById("navWechatBadge");
    k && (k.textContent = r.enabled ? r.connected ? "已连" : "待连" : "未连");
    let f = "未登录", y = "未扫码登录", b = "is-idle";
    if (t && typeof t == "object") {
      const d = t.room, E = !!(d && d.active), B = !!(E && d.playing), C = d?.track?.name ? String(d.track.name) : "";
      t.loggedIn && (B ? (f = "听歌中", y = C ? `听歌中 · ${C}` : "一起听播放中", b = "is-active is-pulse") : E ? (f = "在房", y = C ? `在房待命 · ${C}` : "一起听房间待命", b = "is-ok") : (f = "已登录", y = t.profile?.nickname ? `已登录 · ${t.profile.nickname}` : "已登录空闲", b = "is-ok"));
      const v = document.getElementById("navNcmBadge");
      v && (v.textContent = t.loggedIn ? B ? "听歌中" : E ? "在房" : "空闲" : "扫码");
    } else {
      const d = document.getElementById("navNcmBadge")?.textContent?.trim();
      d && d !== "扫码" && (f = d === "空闲" ? "已登录" : d, y = f, b = d === "听歌中" ? "is-active is-pulse" : "is-ok");
    }
    setOvChannelRowState("ovChNcmChip", "ovChNcmDot", "ovChNcmDetail", "网易云", f, b, y);
    const S = [u, m, p, b].filter((d) => d !== "is-idle").length;
    e && (e.textContent = S > 0 ? `${S} / 4 活跃` : "均空闲");
  })();
}
function setOvCapSwitch(n, a) {
  const t = document.getElementById(n);
  if (!t || t.__ovSaving)
    return;
  const e = !!a;
  t.checked !== e && (t.checked = e, t.setAttribute("aria-checked", String(e)), window.__lgToggleEngine?.syncInput?.(t));
}
function renderOverviewCapabilitiesCard(n, a) {
  if (!document.getElementById("ovCapabilitiesGrid"))
    return;
  const t = n && typeof n == "object" ? n : {}, e = a && typeof a == "object" ? a : {}, o = t.sticker?.enabled !== !1, s = Math.round(Math.min(1, Math.max(0, Number(t.sticker?.sendProbability ?? 1))) * 100);
  setOvCapSwitch("ovCapToggleSticker", o);
  const i = document.getElementById("ovCapSubSticker");
  i && (i.textContent = o ? `已开启 · 频率 ${s}%` : "已关闭");
  const l = t.kaomoji?.enabled === !0, u = Math.round(Math.min(1, Math.max(0, Number(t.kaomoji?.sendProbability ?? 0.3))) * 100);
  setOvCapSwitch("ovCapToggleKaomoji", l);
  const c = document.getElementById("ovCapSubKaomoji");
  c && (c.textContent = l ? `已开启 · 频率 ${u}%` : "已关闭");
  const m = t.voice?.tts?.enabled === !0, w = String(t.voice?.tts?.engine || "edge"), r = t.voice?.tts?.spontaneousSpeak === !0 || (Number(t.smartChime?.privateAutoVoiceProb) || 0) > 0 || (Number(t.smartChime?.groupAutoVoiceProb) || 0) > 0;
  setOvCapSwitch("ovCapToggleTts", m);
  const g = document.getElementById("ovCapSubTts");
  g && (g.textContent = m ? `已开启 · ${w}${r ? " · 自主开口" : ""}` : "已关闭");
  const h = t.proactive?.enabled === !0, p = Math.max(1, Math.round((Number(t.proactive?.checkIntervalMinMs) || 18e5) / 6e4)), k = Math.max(p, Math.round((Number(t.proactive?.checkIntervalMaxMs) || 54e5) / 6e4));
  setOvCapSwitch("ovCapToggleProactive", h);
  const f = document.getElementById("ovCapSubProactive");
  f && (f.textContent = h ? `已开启 · 每 ${p}~${k} 分` : "已关闭");
  const y = !!(e.enabled !== !1 && (e.autoExtract || e.autoResearch));
  setOvCapSwitch("ovCapToggleSlang", y);
  const b = document.getElementById("ovCapSubSlang");
  b && (b.textContent = y ? "已开启 · 自动学习群聊黑话" : "已关闭");
  const S = t.proactive?.ownerPrivateEnabled === !0;
  setOvCapSwitch("ovCapToggleProactiveOwner", S);
  const d = document.getElementById("ovCapSubProactiveOwner");
  d && (d.textContent = S ? "已开启 · 主人私聊冷场搭话" : "已关闭");
  const E = t.factCheck?.enabled === !0;
  setOvCapSwitch("ovCapToggleFactCheck", E);
  const B = document.getElementById("ovCapSubFactCheck");
  B && (B.textContent = E ? "已开启 · 联网核验辟谣" : "已关闭");
  const C = t.send?.burstEnabled === !0;
  setOvCapSwitch("ovCapToggleBurst", C);
  const v = document.getElementById("ovCapSubBurst");
  v && (v.textContent = C ? "已开启 · 拟人分条发送" : "已关闭");
}
function bindOverviewCapabilitiesToggles(n) {
  const a = [
    {
      id: "ovCapToggleSticker",
      label: "表情包",
      syncEl: "v2StickerEnabled",
      makeBody: (e) => ({ sticker: { enabled: e }, activePreset: "" })
    },
    {
      id: "ovCapToggleKaomoji",
      label: "颜文字",
      syncEl: "kaomojiEnabled",
      makeBody: (e) => ({ kaomoji: { enabled: e }, activePreset: "" })
    },
    n,
    {
      id: "ovCapToggleProactive",
      label: "群聊冒泡",
      syncEl: "v2ProactiveEnabled",
      makeBody: (e) => ({ proactive: { enabled: e }, activePreset: "" })
    },
    {
      id: "ovCapToggleProactiveOwner",
      label: "私聊主动搭话",
      syncEl: "v2ProactiveOwnerPrivate",
      makeBody: (e) => ({ proactive: { ownerPrivateEnabled: e }, activePreset: "" })
    },
    {
      id: "ovCapToggleFactCheck",
      label: "基米求真",
      syncEl: "v2FcEnabled",
      makeBody: (e) => ({ factCheck: { enabled: e }, activePreset: "" })
    },
    {
      id: "ovCapToggleBurst",
      label: "多条连发",
      syncEl: "v2BurstEnabled",
      makeBody: (e) => ({ send: { burstEnabled: e }, activePreset: "" })
    }
  ];
  for (const e of a) {
    const o = document.getElementById(e.id);
    !o || o.__ovBound || (o.__ovBound = !0, o.addEventListener("change", async function() {
      const s = !!this.checked;
      this.__ovSaving = !0, this.disabled = !0;
      try {
        const i = await api("/api/socialV2/config", "POST", e.makeBody(s));
        if (!i || !i.ok)
          throw new Error(i?.error || "保存失败");
        i.config && (__ovLastSocialV2Config = i.config);
        const l = document.getElementById(e.syncEl);
        if (l && (l.checked = s), e.id === "ovCapToggleTts" && s)
          for (const u of ["#v2TtsAllowSpeakTool", '#v2Tools [data-v2-tool="sendVoice"]']) {
            const c = document.querySelector(u);
            c && (c.checked = !0, window.__lgToggleEngine?.syncInput?.(c));
          }
        renderOverviewPresetTile(__ovLastSocialV2Config, !!lastKnownStatus?.socialV2Paused, {
          slang: __ovLastSocialV2Slang,
          wakeHourly: __ovLastWakeHourly
        }), renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang), typeof renderV2FeatureHub == "function" && renderV2FeatureHub(), typeof showConsoleToast == "function" && showConsoleToast(`${s ? "✅ 已开启" : "⏸ 已关闭"}「${e.label}」`);
      } catch (i) {
        this.checked = !s, this.setAttribute("aria-checked", String(!s)), window.__lgToggleEngine?.syncInput?.(this), typeof showConsoleToast == "function" && showConsoleToast("❌ 切换失败：" + (i?.message ?? i));
      } finally {
        this.__ovSaving = !1, this.disabled = !1;
      }
    }));
  }
  const t = document.getElementById("ovCapToggleSlang");
  t && !t.__ovBound && (t.__ovBound = !0, t.addEventListener("change", async function() {
    const e = !!this.checked;
    this.__ovSaving = !0, this.disabled = !0;
    try {
      const o = await api("/api/slang/config", "POST", { enabled: e, autoExtract: e, autoResearch: e });
      if (!o || !o.ok)
        throw new Error(o?.error || "保存失败");
      __ovLastSocialV2Slang = {
        ...__ovLastSocialV2Slang || {},
        ...o.config || { enabled: e, autoExtract: e, autoResearch: e }
      };
      for (const [s, i] of [
        ["slangEnabled", e],
        ["slangAutoExtract", e],
        ["slangAutoResearch", e]
      ]) {
        const l = document.getElementById(s);
        l && (l.checked = i);
      }
      typeof window.syncV2HubSlangCfg == "function" && window.syncV2HubSlangCfg(__ovLastSocialV2Slang), renderOverviewPresetTile(__ovLastSocialV2Config, !!lastKnownStatus?.socialV2Paused, {
        slang: __ovLastSocialV2Slang,
        wakeHourly: __ovLastWakeHourly
      }), renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang), typeof showConsoleToast == "function" && showConsoleToast(`${e ? "✅ 已开启" : "⏸ 已关闭"}「黑话学习」`);
    } catch (o) {
      this.checked = !e, this.setAttribute("aria-checked", String(!e)), window.__lgToggleEngine?.syncInput?.(this), typeof showConsoleToast == "function" && showConsoleToast("❌ 切换失败：" + (o?.message ?? o));
    } finally {
      this.__ovSaving = !1, this.disabled = !1;
    }
  }));
}
async function updateOverviewCards(n, { force: a = !1 } = {}) {
  const t = !!n?.socialV2Paused;
  __ovLastSocialV2Config && (renderOverviewPresetTile(__ovLastSocialV2Config, t, {
    slang: __ovLastSocialV2Slang,
    wakeHourly: __ovLastWakeHourly
  }), renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang)), renderOverviewMemoryTile(__ovLastMemOverview), renderOverviewChannelsTile(n, __ovLastDouyinStatus, __ovLastNcmStatus);
  const e = Date.now();
  if (!(__ovExtrasInFlight || document.hidden) && !(!a && __ovExtrasFetchAt > 0 && e - __ovExtrasFetchAt < 15e3)) {
    __ovExtrasFetchAt = e, __ovExtrasInFlight = !0;
    try {
      const [o, s, i, l] = await Promise.allSettled([
        api("/api/socialV2/config"),
        api("/api/douyin/status"),
        api("/api/ncm/status"),
        api("/api/memory-v2/overview")
      ]);
      o.status === "fulfilled" && o.value?.config && (__ovLastSocialV2Config = o.value.config, o.value.slang && (__ovLastSocialV2Slang = o.value.slang), o.value.wakeHourly && (__ovLastWakeHourly = o.value.wakeHourly), renderOverviewPresetTile(__ovLastSocialV2Config, !!lastKnownStatus?.socialV2Paused, {
        slang: __ovLastSocialV2Slang,
        wakeHourly: __ovLastWakeHourly
      }), renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang), renderClientLsSpeedupPanel(lastKnownStatus?.observability?.clientLsSpeedup || null, __ovLastSocialV2Config)), s.status === "fulfilled" && s.value?.ok && (__ovLastDouyinStatus = s.value), i.status === "fulfilled" && i.value?.ok && (__ovLastNcmStatus = i.value), l.status === "fulfilled" && l.value?.ok && (__ovLastMemOverview = l.value, renderOverviewMemoryTile(__ovLastMemOverview)), renderOverviewChannelsTile(lastKnownStatus || n, __ovLastDouyinStatus, __ovLastNcmStatus);
    } finally {
      __ovExtrasInFlight = !1;
    }
  }
}
