function renderDouyinSocialStatus(a, l, e) {
  const s = douyinField("dyChatPollerBadge");
  if (s) {
    const t = a.chatPoller || {};
    if (l.enabled && l.allowAutoReply && t.running) {
      s.textContent = `🟢 私信聊天监听中 (${l.replyPollIntervalSec ?? 25}s)`;
      s.className = "pill g";
    } else if (l.allowAutoReply && e.pausedReason) {
      s.textContent = "⚠️ 私信监听已熔断";
      s.className = "pill y";
    } else if (l.allowAutoReply) {
      s.textContent = "⏸ 私信监听待命中（请填白名单）";
      s.className = "pill y";
    } else {
      s.textContent = "⏹ 私信监听：已关闭";
      s.className = "pill";
    }
  }
  const i = douyinField("dySocialPauseBadge");
  const o = douyinField("dyClearPauseBtn");
  if (i) {
    if (e.pausedReason) {
      i.textContent = "⚠️ 已熔断暂停";
      i.className = "pill y";
    } else {
      i.textContent = "账本正常";
      i.className = "pill g";
    }
  }
  if (o) {
    o.hidden = !e.pausedReason;
  }
  const n = douyinField("dyLedgerSummary");
  if (n) {
    const t = [
      `<b>今日账本 (${esc(e.dateStr || "--")})：</b>转发 ${e.forwards || 0}/${l.dailyForwardLimit ?? 3} · 续火花 ${e.sparks || 0}/${l.dailySparkLimit ?? 2} · 私信回复 ${e.replies || 0}/${l.dailyReplyLimit ?? 20} · 公开评论 ${e.comments || 0}/${l.dailyCommentLimit ?? 5}（累计已评 ${e.commentedCount || 0} 条视频）`
    ];
    if (e.pausedReason) {
      t.push(`<div class="apple-fg-amber">⚠️ 熔断原因：${esc(e.pausedReason)}</div>`);
    }
    const c = Array.isArray(e.records) ? e.records.slice(0, 5) : [];
    if (c.length) {
      t.push('<div class="meta">最近外发：' + c.map((r) => {
        const d = r.recipient || r.videoId || "";
        return `${esc(r.type)}:${esc(d)}`;
      }).join(" | ") + "</div>");
    }
    n.innerHTML = t.join("");
  }
}
function renderDouyinHistory(a) {
  const l = douyinField("dyInterestsBox");
  if (l) {
    const s = Array.isArray(a.interests) ? a.interests : [];
    l.innerHTML = s.length ? `<b>兴趣画像：</b>${s.map((i) => `<span class="mem-tag-chip">${esc(i.topic)} (${i.score})</span>`).join(" ")}` : "暂无积累兴趣标签，观看后自动根据停留与点评沉淀。";
  }
  const e = douyinField("dyHistoryList");
  if (e) {
    const s = Array.isArray(a.history) ? a.history : [];
    e.innerHTML = s.length ? s.map((i) => {
      const o = i.ts ? new Date(i.ts).toLocaleTimeString("zh-CN", { hour12: false }) : "";
      const n = i.signal === "like" ? "👍" : i.signal === "dislike" ? "⏭️" : "👀";
      return `<div style="padding:6px 0;border-bottom:1px solid rgba(148,163,184,0.16)"><div>${n} <b>${esc(i.title)}</b>${i.author ? ` · ${esc(i.author)}` : ""} <span class="meta">${esc(o)}</span></div>${i.comment ? `<div class="meta">感想：${esc(i.comment)}</div>` : ""}${i.url ? `<div class="meta">${esc(i.url)}</div>` : ""}</div>`;
    }).join("") : '<span class="meta">暂无观看记录</span>';
  }
}
function renderDouyinButtons(a, l, e, s, i) {
  const o = douyinField("dyPlayBtn");
  const n = douyinField("dyPauseBtn");
  const t = douyinField("dyMuteToggleBtn");
  const c = douyinField("dyMinimizeBtn");
  const r = (d, y) => {
    if (!d)
      return;
    const u = d.querySelector("svg.lg-sf-ico");
    if (u) {
      const m = u.cloneNode(true);
      d.textContent = "";
      d.append(m, document.createTextNode(y));
    } else {
      d.textContent = y;
    }
  };
  if (o) {
    const d = Boolean(l && e && !s);
    r(o, d ? "播放中" : "播放");
    o.classList.toggle("is-active", d);
    o.style.borderColor = "";
    o.style.background = "";
  }
  if (n) {
    const d = Boolean(l && e && s);
    r(n, d ? "已暂停" : "暂停");
    n.classList.toggle("is-active", d);
    n.style.borderColor = "";
    n.style.background = "";
  }
  if (t) {
    r(t, i ? "已静音" : "静音切换");
    t.classList.toggle("is-active", i);
  }
  if (c) {
    c.textContent = a?.windowState === "minimized" ? "已最小化" : "静默最小化";
  }
}
function showDouyinActionResult(a, l, e, s, i) {
  if (a === "next") {
    flashMonitorCenterIcon("⏭");
    setDouyinFeedback("ok", `⏭ ${nowTimeStr()} 已切换到下一条${s}${i}`);
    showConsoleToast(`⏭ 已切到下一条${s}`);
  } else if (a === "previous") {
    flashMonitorCenterIcon("⏮");
    setDouyinFeedback("ok", `⏮ ${nowTimeStr()} 已切换到上一条${s}${i}`);
    showConsoleToast(`⏮ 已切回上一条${s}`);
  } else if (a === "mute" || a === "unmute") {
    const [o, n, t] = a === "mute" ? ["🔇", "已将视频静音", "已静音"] : ["🔊", "已恢复视频声音", "已取消静音"];
    flashMonitorCenterIcon(o);
    setDouyinFeedback("ok", `${o} ${nowTimeStr()} ${n}${s}`);
    showConsoleToast(`${o} ${t}`);
  } else if (a === "observe" && e.storyboardBase64) {
    const o = e.frameCount || 1;
    const n = douyinField("dyStoryboardWrap");
    const t = douyinField("dyStoryboardImg");
    const c = douyinField("dyStoryboardCaption");
    if (n && t) {
      t.src = `data:${e.mimeType || "image/jpeg"};base64,${e.storyboardBase64}`;
      if (c)
        c.textContent = `${nowTimeStr()} 抓取 ${o} 格${e.fallbackScreenshot ? "（页面截图兜底）" : "（视频故事板）"}`;
      n.hidden = false;
    }
    renderDouyinPreviewFrame(e.storyboardBase64, e.mimeType);
    setDouyinFeedback("ok", `📸 ${nowTimeStr()} 已抓取 ${o} 格故事板画面${s}`);
    showConsoleToast(`📸 已抓取 ${o} 格故事板`);
  } else if (a === "listen") {
    renderDouyinAudioResult(e);
    setDouyinFeedback("ok", `🔊 ${nowTimeStr()} 已录制 ${e.durationSec || 8} 秒原声音轨落盘 (${Math.max(1, Math.round((e.bytes || 0) / 1024))} KB)`);
    showConsoleToast("🔊 音轨已录制落盘，可供 Gemini 原生收听");
  } else if (a === "minimize") {
    setDouyinFeedback("ok", `🔽 ${nowTimeStr()} 专用浏览器已静默最小化（仍可在右侧实时画面中监看）`);
    showConsoleToast("🔽 已静默最小化专用浏览器窗口");
  } else if (a === "restore") {
    setDouyinFeedback("ok", `🔼 ${nowTimeStr()} 已还原专用浏览器窗口到桌面`);
    showConsoleToast("🔼 已还原专用浏览器窗口");
  } else if (a === "contacts") {
    const o = douyinField("dyContactsHint");
    const n = Array.isArray(e.contacts) ? e.contacts : [];
    if (o) {
      o.innerHTML = n.length ? "<b>可见联系人（点击添加到白名单）：</b>" + n.map((t) => `<button type="button" class="small" style="margin:2px 4px 2px 0" data-dy-add-friend="${esc(t)}">+ ${esc(t)}</button>`).join("") : "未在当前页面读到私信联系人，请先在专用浏览器中登录并打开私信列表。";
      o.querySelectorAll("[data-dy-add-friend]").forEach((t) => {
        t.addEventListener("click", () => {
          const c = douyinField("dyAllowedFriends");
          if (!c)
            return;
          const r = String(c.value || "").split(/[,，\n]+/).map((y) => y.trim()).filter(Boolean);
          const d = t.dataset.dyAddFriend || "";
          if (d && !r.includes(d) && r.length < 10) {
            r.push(d);
            c.value = r.join(", ");
          }
        });
      });
    }
    setDouyinFeedback("ok", `📋 ${nowTimeStr()} 读取到 ${n.length} 位可见联系人`);
    showConsoleToast(`📋 读取到 ${n.length} 位可见联系人`);
  } else if (a === "search" && e.results) {
    const o = douyinField("dySearchResults");
    const n = e.results;
    if (o) {
      o.innerHTML = n.length ? n.slice(0, 6).map((t) => `<div style="margin-top:4px"><button type="button" class="small" data-dy-open-idx="${t.index}">打开</button> ${esc(t.title)}</div>`).join("") : "未找到可见视频结果，请确认专用浏览器已完成抖音登录/验证。";
      o.querySelectorAll("[data-dy-open-idx]").forEach((t) => {
        t.addEventListener("click", () => void runDouyinAction("open_video", { index: Number(t.dataset.dyOpenIdx) }, t));
      });
    }
    setDouyinFeedback("ok", `🔎 ${nowTimeStr()} 搜索完成，找到 ${n.length} 条可见视频`);
    showConsoleToast(`🔎 找到 ${n.length} 条视频`);
  } else if (a === "open_live") {
    const o = (e.platform || e.state?.livePlatform) === "bilibili" ? "B站直播" : "抖音直播";
    const n = e.roomId || e.state?.liveRoomId;
    const t = n ? ` #${n}` : "";
    setDouyinFeedback("ok", `📡 ${nowTimeStr()} 已只读进入${o}${t}${s}`);
    showConsoleToast(`📡 已只读进入${o}${t}`);
    dyLastConnected = true;
    dyLastPaused = e.state?.paused !== false;
    setTimeout(() => {
      kickDouyinLiveSync();
    }, 80);
  } else if (a === "poll_chat") {
    const o = e.scanned || 0;
    const n = e.handled || 0;
    const t = e.connected === false ? `ℹ️ ${nowTimeStr()} 专用浏览器尚未连接，跳过本次私信巡检` : `🔎 ${nowTimeStr()} 巡检完成：命中 ${o} 条未读，触发回复 ${n} 条`;
    setDouyinFeedback("ok", t);
    showConsoleToast(e.connected === false ? "专用浏览器未开启" : `🔎 命中 ${o} 条未读 / 回复 ${n} 条`);
  } else {
    setDouyinFeedback("ok", `✅ ${nowTimeStr()} 「${l}」执行成功`);
    showConsoleToast(`✅ ${l}完成`);
  }
}
