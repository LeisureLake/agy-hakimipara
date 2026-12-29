function renderOverviewPresetDetails(n, a, t = {}) {
  const e = document.getElementById("ovPresetName");
  const o = document.getElementById("ovPresetDot");
  const s = document.getElementById("ovPresetMeta");
  const i = document.getElementById("ovPresetTools");
  const c = document.getElementById("ovPresetQuotaText");
  const u = document.getElementById("ovPresetQuotaFill");
  if (!e || !o || !s)
    return;
  if (!n || typeof n !== "object") {
    o.className = a ? "ov-dot is-err" : "ov-dot is-idle";
    if (a)
      e.textContent = "已暂停";
    return;
  }
  const r = n.wake || {};
  const m = n.proactive || {};
  const k = n.sticker || {};
  const l = n.voice?.tts?.enabled === true;
  const g = k.enabled !== false;
  const h = n.kaomoji?.enabled === true;
  const p = m.enabled === true;
  const E = r.preSleepWaitEnabled === true;
  const f = t.slang || __ovLastSocialV2Slang || {};
  const b = Boolean(f.autoExtract || f.autoResearch);
  const y = Math.round(Number(r.recommendedProbability ?? 0.05) * 100);
  const S = Number(r.maxWakePerHour ?? 12);
  e.textContent = detectOverviewPresetLabel(n);
  if (a || n.enabled === false) {
    o.className = "ov-dot is-err";
  } else {
    o.className = "ov-dot is-ok";
  }
  s.textContent = `接话 ${y}% · 限 ${S}次/时`;
  s.title = `随机接话概率 ${y}%，每小时最多唤醒 ${S} 次`;
  if (i) {
    const v = n.tools && typeof n.tools === "object" ? Object.values(n.tools) : [];
    const _ = v.length;
    const x = v.reduce((T, P) => T + Number(P === true), 0);
    i.textContent = _ > 0 ? `工具 ${x}/${_}` : "工具 —";
    i.title = _ > 0 ? `已开启 ${x} / ${_} 个工具` : "";
  }
  const d = [
    ["表情包", g],
    ["颜文字", h],
    ["语音", l],
    ["冒泡", p],
    ["黑话", b],
    ["蹲守", E]
  ];
  const w = d.filter(([, v]) => v).map(([v]) => v);
  const B = document.getElementById("ovPresetSummary");
  if (B) {
    B.textContent = `已开 ${w.length} 项能力`;
    B.title = w.length ? `已开启：${w.join("、")}` : "未开启附加表达能力";
  }
  const C = t.wakeHourly || __ovLastWakeHourly;
  if (c && u) {
    if (C && typeof C === "object") {
      const v = Number(C.usedMax) || 0;
      const _ = Number(C.limit) || S;
      c.textContent = _ > 0 ? `本小时唤醒 ${v}/${_}` : `本小时唤醒 ${v} 次`;
      c.title = `单会话过去 1 小时最高 ${v} 次，全部会话共 ${Number(C.usedTotal) || 0} 次`;
      const x = _ > 0 ? Math.min(100, Math.max(0, Math.round(v / _ * 100))) : 0;
      u.style.width = `${x}%`;
      u.className = "ov-quota-fill" + (_ > 0 && v >= _ ? " is-full" : _ > 0 && v / _ >= 0.8 ? " is-warn" : "");
    } else {
      c.textContent = S > 0 ? `本小时上限 ${S} 次` : "本小时唤醒 —";
      u.style.width = "0%";
      u.className = "ov-quota-fill";
    }
  }
}
function formatOvRelativeTime(n) {
  const a = Number(n);
  if (!Number.isFinite(a) || a <= 0)
    return "";
  const t = Math.max(0, Math.floor((Date.now() - a) / 1e3));
  if (t < 60)
    return "刚刚有消息";
  if (t < 3600)
    return `${Math.floor(t / 60)}分钟前有消息`;
  if (t < 86400)
    return `${Math.floor(t / 3600)}小时前有消息`;
  return `${Math.floor(t / 86400)}天前有消息`;
}
function setOvChannelRowState(n, a, t, e, o, s, i = "") {
  const c = document.getElementById(a);
  const u = document.getElementById(n);
  const r = document.getElementById(t);
  if (c)
    c.className = `ov-dot ${s || "is-idle"}`;
  if (r)
    r.textContent = String(o || "—");
  if (u)
    u.title = `${e}：${i || o || "—"}（点击配置）`;
}
function renderOverviewMemoryTile(n) {
  const a = document.getElementById("ovMemoryMain");
  const t = document.getElementById("ovMemoryMeta");
  const e = document.getElementById("ovMemoryState");
  const o = document.getElementById("ovMemoryDot");
  const s = document.getElementById("ovMemFlagFacts");
  const i = document.getElementById("ovMemFlagWiki");
  const c = document.getElementById("ovMemFlagEvents");
  if (!a)
    return;
  const u = n && typeof n === "object" ? n : typeof memUiState !== "undefined" && memUiState?.overview ? memUiState.overview : null;
  if (!u || typeof u !== "object")
    return;
  const r = u.counts || {};
  const m = Array.isArray(u.profiles) ? u.profiles : [];
  let k = Number(r.l2 || 0);
  if (m.length) {
    k = typeof mergeProfilesByUser === "function" ? mergeProfilesByUser(m).length : m.length;
  }
  const l = Number(r.l1 || 0);
  const g = Number(r.wikiPages || 0);
  const h = Number(r.l0 || 0);
  const p = Number(r.dmProfiles || 0);
  const E = Number(r.conflicts || 0);
  const f = Number(r.dlqPending || 0);
  a.textContent = `${k} 画像`;
  if (e) {
    e.textContent = E > 0 ? `待裁决 ${E}` : `星图 ${k + l}`;
  }
  if (t) {
    t.textContent = f > 0 ? `待重试 ${f}` : `私聊 ${p}`;
  }
  if (o) {
    o.className = f > 0 ? "ov-dot is-err" : E > 0 ? "ov-dot is-active" : "ov-dot is-ok";
  }
  if (s) {
    s.textContent = `事实 ${l}`;
    s.classList.toggle("is-on", l > 0);
  }
  if (i) {
    i.textContent = `Wiki ${g}`;
    i.classList.toggle("is-on", g > 0);
  }
  if (c) {
    const y = h >= 1e4 ? `${(h / 1e3).toFixed(1)}k` : String(h);
    c.textContent = `事件 ${y}`;
    c.classList.toggle("is-on", h > 0);
  }
  const b = document.getElementById("navMemoryCount");
  if (b && (b.textContent === "—" || !b.textContent)) {
    b.textContent = String(k);
  }
}
function renderOverviewChannelsTile(n, a, t) {
  const e = document.getElementById("ovChannelsSummary");
  const o = n && typeof n === "object" ? n : {};
  const s = o.bilibili || {};
  let i = "未登录";
  let c = "未登录";
  let u = "is-idle";
  if (s.loggedIn) {
    const l = s.enabled ? "监听中" : "已连接";
    const g = s.quota;
    i = l;
    c = g && Number.isFinite(Number(g.commentsLimit)) ? `${l} · 评论 ${Number(g.commentsUsed || 0)}/${Number(g.commentsLimit)}` : l;
    u = "is-ok";
  }
  setOvChannelRowState("ovChBiliChip", "ovChBiliDot", "ovChBiliDetail", "B站", i, u, c);
  let r = "空闲";
  let m = "is-idle";
  if (a && typeof a === "object") {
    if (a.watch?.running) {
      r = "刷片中";
      m = "is-active is-pulse";
    } else if (a.runtime?.connected) {
      const l = a.runtime?.state?.hasVideo && a.runtime?.state?.paused === false;
      if (l) {
        r = "播放中";
        m = "is-active is-pulse";
      } else {
        r = a.runtime?.windowState === "minimized" ? "待命" : "已就绪";
        m = "is-ok";
      }
    }
  } else {
    const l = document.getElementById("navDouyinBadge")?.textContent?.trim();
    if (l) {
      r = l === "后台待命" ? "待命" : l;
      if (l === "刷片中" || l === "播放中")
        m = "is-active is-pulse";
      else if (l === "已就绪" || l === "后台待命")
        m = "is-ok";
    }
  }
  const k = () => {
    setOvChannelRowState("ovChDouyinChip", "ovChDouyinDot", "ovChDouyinDetail", "抖音", r, m);
    const l = o.wechat || {};
    let g = "去接入";
    let h = "去接入 →";
    let p = "is-idle";
    if (l.enabled) {
      if (l.connected) {
        const d = l.lastPacketAt > 0 ? formatOvRelativeTime(l.lastPacketAt) : "";
        g = "已连接";
        h = d ? `已连接 · ${d}` : "已连接";
        p = "is-ok";
      } else {
        g = "待连接";
        h = "待连接";
        p = "is-idle";
      }
    }
    setOvChannelRowState("ovChWechatChip", "ovChWechatDot", "ovChWechatDetail", "微信", g, p, h);
    const E = document.getElementById("navWechatBadge");
    if (E) {
      E.textContent = l.enabled ? l.connected ? "已连" : "待连" : "未连";
    }
    let f = "未登录";
    let b = "未扫码登录";
    let y = "is-idle";
    if (t && typeof t === "object") {
      const d = t.room;
      const w = Boolean(d && d.active);
      const B = Boolean(w && d.playing);
      const C = d?.track?.name ? String(d.track.name) : "";
      if (t.loggedIn) {
        if (B) {
          f = "听歌中";
          b = C ? `听歌中 · ${C}` : "一起听播放中";
          y = "is-active is-pulse";
        } else if (w) {
          f = "在房";
          b = C ? `在房待命 · ${C}` : "一起听房间待命";
          y = "is-ok";
        } else {
          f = "已登录";
          b = t.profile?.nickname ? `已登录 · ${t.profile.nickname}` : "已登录空闲";
          y = "is-ok";
        }
      }
      const v = document.getElementById("navNcmBadge");
      if (v) {
        v.textContent = !t.loggedIn ? "扫码" : B ? "听歌中" : w ? "在房" : "空闲";
      }
    } else {
      const d = document.getElementById("navNcmBadge")?.textContent?.trim();
      if (d && d !== "扫码") {
        f = d === "空闲" ? "已登录" : d;
        b = f;
        y = d === "听歌中" ? "is-active is-pulse" : "is-ok";
      }
    }
    setOvChannelRowState("ovChNcmChip", "ovChNcmDot", "ovChNcmDetail", "网易云", f, y, b);
    const S = [u, m, p, y].filter((d) => d !== "is-idle").length;
    if (e)
      e.textContent = S > 0 ? `${S} / 4 活跃` : "均空闲";
  };
  k();
}
function setOvCapSwitch(n, a) {
  const t = document.getElementById(n);
  if (!t || t.__ovSaving)
    return;
  const e = Boolean(a);
  if (t.checked !== e) {
    t.checked = e;
    t.setAttribute("aria-checked", String(e));
    window.__lgToggleEngine?.syncInput?.(t);
  }
}
function renderOverviewCapabilitiesCard(n, a) {
  if (!document.getElementById("ovCapabilitiesGrid"))
    return;
  const t = n && typeof n === "object" ? n : {};
  const e = a && typeof a === "object" ? a : {};
  const o = t.sticker?.enabled !== false;
  const s = Math.round(Math.min(1, Math.max(0, Number(t.sticker?.sendProbability ?? 1))) * 100);
  setOvCapSwitch("ovCapToggleSticker", o);
  const i = document.getElementById("ovCapSubSticker");
  if (i)
    i.textContent = o ? `已开启 · 频率 ${s}%` : "已关闭";
  const c = t.kaomoji?.enabled === true;
  const u = Math.round(Math.min(1, Math.max(0, Number(t.kaomoji?.sendProbability ?? 0.3))) * 100);
  setOvCapSwitch("ovCapToggleKaomoji", c);
  const r = document.getElementById("ovCapSubKaomoji");
  if (r)
    r.textContent = c ? `已开启 · 频率 ${u}%` : "已关闭";
  const m = t.voice?.tts?.enabled === true;
  const k = String(t.voice?.tts?.engine || "edge");
  const l = Boolean(t.voice?.tts?.spontaneousSpeak === true || (Number(t.smartChime?.privateAutoVoiceProb) || 0) > 0 || (Number(t.smartChime?.groupAutoVoiceProb) || 0) > 0);
  setOvCapSwitch("ovCapToggleTts", m);
  const g = document.getElementById("ovCapSubTts");
  if (g)
    g.textContent = m ? `已开启 · ${k}${l ? " · 自主开口" : ""}` : "已关闭";
  const h = t.proactive?.enabled === true;
  const p = Math.max(1, Math.round((Number(t.proactive?.checkIntervalMinMs) || 18e5) / 6e4));
  const E = Math.max(p, Math.round((Number(t.proactive?.checkIntervalMaxMs) || 54e5) / 6e4));
  setOvCapSwitch("ovCapToggleProactive", h);
  const f = document.getElementById("ovCapSubProactive");
  if (f)
    f.textContent = h ? `已开启 · 每 ${p}~${E} 分` : "已关闭";
  const b = Boolean(e.enabled !== false && (e.autoExtract || e.autoResearch));
  setOvCapSwitch("ovCapToggleSlang", b);
  const y = document.getElementById("ovCapSubSlang");
  if (y)
    y.textContent = b ? "已开启 · 自动学习群聊黑话" : "已关闭";
  const S = t.proactive?.ownerPrivateEnabled === true;
  setOvCapSwitch("ovCapToggleProactiveOwner", S);
  const d = document.getElementById("ovCapSubProactiveOwner");
  if (d)
    d.textContent = S ? "已开启 · 主人私聊冷场搭话" : "已关闭";
  const w = t.factCheck?.enabled === true;
  setOvCapSwitch("ovCapToggleFactCheck", w);
  const B = document.getElementById("ovCapSubFactCheck");
  if (B)
    B.textContent = w ? "已开启 · 联网核验辟谣" : "已关闭";
  const C = t.send?.burstEnabled === true;
  setOvCapSwitch("ovCapToggleBurst", C);
  const v = document.getElementById("ovCapSubBurst");
  if (v)
    v.textContent = C ? "已开启 · 拟人分条发送" : "已关闭";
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
    if (!o || o.__ovBound)
      continue;
    o.__ovBound = true;
    o.addEventListener("change", async function() {
      const s = Boolean(this.checked);
      this.__ovSaving = true;
      this.disabled = true;
      try {
        const i = await api("/api/socialV2/config", "POST", e.makeBody(s));
        if (!i || !i.ok)
          throw new Error(i?.error || "保存失败");
        if (i.config)
          __ovLastSocialV2Config = i.config;
        const c = document.getElementById(e.syncEl);
        if (c)
          c.checked = s;
        if (e.id === "ovCapToggleTts" && s) {
          for (const u of ["#v2TtsAllowSpeakTool", '#v2Tools [data-v2-tool="sendVoice"]']) {
            const r = document.querySelector(u);
            if (r) {
              r.checked = true;
              window.__lgToggleEngine?.syncInput?.(r);
            }
          }
        }
        renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
          slang: __ovLastSocialV2Slang,
          wakeHourly: __ovLastWakeHourly
        });
        renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
        if (typeof renderV2FeatureHub === "function")
          renderV2FeatureHub();
        if (typeof showConsoleToast === "function") {
          showConsoleToast(`${s ? "✅ 已开启" : "⏸ 已关闭"}「${e.label}」`);
        }
      } catch (i) {
        this.checked = !s;
        this.setAttribute("aria-checked", String(!s));
        window.__lgToggleEngine?.syncInput?.(this);
        if (typeof showConsoleToast === "function") {
          showConsoleToast("❌ 切换失败：" + (i?.message ?? i));
        }
      } finally {
        this.__ovSaving = false;
        this.disabled = false;
      }
    });
  }
  const t = document.getElementById("ovCapToggleSlang");
  if (t && !t.__ovBound) {
    t.__ovBound = true;
    t.addEventListener("change", async function() {
      const e = Boolean(this.checked);
      this.__ovSaving = true;
      this.disabled = true;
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
          const c = document.getElementById(s);
          if (c)
            c.checked = i;
        }
        if (typeof window.syncV2HubSlangCfg === "function")
          window.syncV2HubSlangCfg(__ovLastSocialV2Slang);
        renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
          slang: __ovLastSocialV2Slang,
          wakeHourly: __ovLastWakeHourly
        });
        renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
        if (typeof showConsoleToast === "function") {
          showConsoleToast(`${e ? "✅ 已开启" : "⏸ 已关闭"}「黑话学习」`);
        }
      } catch (o) {
        this.checked = !e;
        this.setAttribute("aria-checked", String(!e));
        window.__lgToggleEngine?.syncInput?.(this);
        if (typeof showConsoleToast === "function") {
          showConsoleToast("❌ 切换失败：" + (o?.message ?? o));
        }
      } finally {
        this.__ovSaving = false;
        this.disabled = false;
      }
    });
  }
}
async function updateOverviewCards(n, { force: a = false } = {}) {
  const t = Boolean(n?.socialV2Paused);
  if (__ovLastSocialV2Config) {
    renderOverviewPresetTile(__ovLastSocialV2Config, t, {
      slang: __ovLastSocialV2Slang,
      wakeHourly: __ovLastWakeHourly
    });
    renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
  }
  renderOverviewMemoryTile(__ovLastMemOverview);
  renderOverviewChannelsTile(n, __ovLastDouyinStatus, __ovLastNcmStatus);
  const e = Date.now();
  if (__ovExtrasInFlight || document.hidden)
    return;
  if (!a && __ovExtrasFetchAt > 0 && e - __ovExtrasFetchAt < 15e3)
    return;
  __ovExtrasFetchAt = e;
  __ovExtrasInFlight = true;
  try {
    const [o, s, i, c] = await Promise.allSettled([
      api("/api/socialV2/config"),
      api("/api/douyin/status"),
      api("/api/ncm/status"),
      api("/api/memory-v2/overview")
    ]);
    if (o.status === "fulfilled" && o.value?.config) {
      __ovLastSocialV2Config = o.value.config;
      if (o.value.slang)
        __ovLastSocialV2Slang = o.value.slang;
      if (o.value.wakeHourly)
        __ovLastWakeHourly = o.value.wakeHourly;
      renderOverviewPresetTile(__ovLastSocialV2Config, Boolean(lastKnownStatus?.socialV2Paused), {
        slang: __ovLastSocialV2Slang,
        wakeHourly: __ovLastWakeHourly
      });
      renderOverviewCapabilitiesCard(__ovLastSocialV2Config, __ovLastSocialV2Slang);
      renderClientLsSpeedupPanel(lastKnownStatus?.observability?.clientLsSpeedup || null, __ovLastSocialV2Config);
    }
    if (s.status === "fulfilled" && s.value?.ok) {
      __ovLastDouyinStatus = s.value;
    }
    if (i.status === "fulfilled" && i.value?.ok) {
      __ovLastNcmStatus = i.value;
    }
    if (c.status === "fulfilled" && c.value?.ok) {
      __ovLastMemOverview = c.value;
      renderOverviewMemoryTile(__ovLastMemOverview);
    }
    renderOverviewChannelsTile(lastKnownStatus || n, __ovLastDouyinStatus, __ovLastNcmStatus);
  } finally {
    __ovExtrasInFlight = false;
  }
}
