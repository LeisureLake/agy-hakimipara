function renderPetFloatStatus(a) {
  if (!a?.ok)
    return;
  const t = companionNode("petMasterEnableCheckbox");
  syncPetOverlayCompositorGuard(t ? t.checked : true, a);
  const e = companionNode("petFloatRuntimePill");
  const o = companionNode("petFloatHeadline");
  const n = companionNode("petFloatDesc");
  const s = companionNode("petFloatPrimaryBtn");
  const i = companionNode("petFloatMirrorSetupBtn");
  const l = companionNode("petFloatPauseBtn");
  const c = companionNode("petShortcutBadge");
  const p = renderPetArtwork(a);
  const m = a.shortcutHint || "Ctrl+Alt+H";
  if (c && a.shortcutHint)
    c.textContent = a.shortcutHint;
  const d = a.sidecar?.desktop || {};
  const f = Boolean(a.electronInstalled || d.installed);
  const r = Boolean(d.installing);
  const C = Boolean(d.running);
  const h = a.sidecar?.settings?.size || "m";
  document.querySelectorAll("#petFloatSizeGroup [data-pet-size]").forEach((u) => {
    const b = u.dataset.petSize === h;
    u.classList.toggle("primary", b);
    u.classList.toggle("is-active", b);
  });
  companionNode("petFloatSizeGroup")?.__lgSeg?.sync?.({ immediate: true });
  if (r) {
    const u = d.progress || {};
    const b = u.total > 0 ? Math.min(99, Math.round(u.received / u.total * 100)) : 0;
    const k = {
      download: `正在下载悬浮运行时 ${b}%`,
      verify: "正在校验 SHA-256…",
      unpack: "正在解压安装…"
    };
    const g = k[u.phase] || "正在安装悬浮运行时…";
    if (e) {
      setPetElTextKeepSvg(e, g);
      e.className = "pill y";
    }
    if (o)
      setPetElTextKeepSvg(o, g);
    if (s) {
      s.disabled = true;
      setPetElTextKeepSvg(s, g);
    }
    if (i)
      i.hidden = true;
    if (l)
      l.hidden = true;
    if (!petFloatPollTimer) {
      let P = false;
      petFloatPollTimer = setInterval(() => {
        if (currentPersonaTab !== "pet" || typeof currentConsolePage !== "undefined" && currentConsolePage !== "persona") {
          clearInterval(petFloatPollTimer ?? void 0);
          petFloatPollTimer = null;
          return;
        }
        if (!canPollPetStatus(P))
          return;
        P = true;
        void api("/api/pet/float-status").then((N) => {
          renderPetFloatStatus(N);
          if (!N?.sidecar?.desktop?.installing && petFloatPollTimer) {
            clearInterval(petFloatPollTimer ?? void 0);
            petFloatPollTimer = null;
          }
        }).catch((N) => {
          if (N?.name !== "AbortError")
            globalThis.noteFallback?.("v5-pet-console:poll:floatingPet");
        }).finally(() => {
          P = false;
        });
      }, 1500);
    }
    return;
  }
  if (s)
    s.disabled = false;
  if (C) {
    if (e) {
      setPetElTextKeepSvg(e, "已飘在桌面上");
      e.className = "pill g";
    }
    if (o)
      setPetElTextKeepSvg(o, `哈基米正在桌面上飘着陪你（按 ${m} 一键隐藏/唤出）`);
    if (n)
      n.textContent = "鼠标穿过空白区域直达下层窗口；拖她会飘、甩她会反弹、塞到屏幕边缘会探头；右键她或点右侧按钮即可和她聊天或打开设置分页。";
    if (s)
      setPetElTextKeepSvg(s, "重新唤到最前");
    if (i)
      i.hidden = true;
    if (l)
      l.hidden = false;
  } else if (f) {
    if (e) {
      setPetElTextKeepSvg(e, p ? "悬浮就绪（侧栏待命）" : "待下载立绘包 (~6.4MB)");
      e.className = "pill";
    }
    if (o)
      setPetElTextKeepSvg(o, "桌面透明置顶悬浮运行时已就绪");
    if (n) {
      n.textContent = p ? `点击右侧「让她飘到桌面上」即可跳出窗口浮在所有应用之上，支持 ${m} 一键隐藏与截图看屏幕。` : "Electron 悬浮引擎已就绪；点击右侧「下载立绘并飘到桌面上」自动补齐 6.4MB 立绘包即可跳到桌面！";
    }
    if (s)
      setPetElTextKeepSvg(s, p ? "让她飘到桌面上" : "下载立绘并飘到桌面上");
    if (i)
      i.hidden = p;
    if (l)
      l.hidden = true;
  } else {
    if (e) {
      setPetElTextKeepSvg(e, "待安装桌面悬浮 (~110MB)");
      e.className = "pill";
    }
    if (o)
      setPetElTextKeepSvg(o, "让她直接飘到桌面上（浮在所有应用之上）");
    if (s)
      setPetElTextKeepSvg(s, p ? "安装并飘到桌面上" : "一键下载全部并飘到桌面");
    if (i)
      i.hidden = false;
    if (l)
      l.hidden = true;
  }
}
const DEFAULT_HAGEMI_UPSTREAM_URL = ["https:/", "github.com", "KCFindstr", "hagemi-pet-agy"].join("/");
function applyPetMasterSwitchDomState(a, t = null, e = null) {
  syncPetOverlayCompositorGuard(Boolean(a), e);
  const o = companionNode("petMasterEnableCheckbox");
  const n = companionNode("petMasterEnableTitle");
  const s = companionNode("petMasterBar");
  const i = companionNode("petActiveWorkspace");
  const l = companionNode("petDisabledNotice");
  const c = companionNode("petPreviewFrame");
  const p = companionNode("petMcpInlineStage");
  const m = companionNode("petFloatRuntimePill");
  const d = companionNode("petConsoleStatusPill");
  const f = companionNode("petOpenUpstreamRepoLink");
  if (f && !f.getAttribute("href")) {
    f.setAttribute("href", e?.upstreamRepoUrl || DEFAULT_HAGEMI_UPSTREAM_URL);
  }
  if (o)
    o.checked = Boolean(a);
  if (n) {
    n.innerHTML = a ? '<span class="lg-status-dot is-ok" aria-hidden="true"></span>启用哈基米悬浮桌宠（总开关）' : '<span class="lg-status-dot is-idle" aria-hidden="true"></span>哈基米悬浮桌宠已关闭（开启后立即唤醒）';
  }
  if (s) {
    s.classList.toggle("is-dormant", !a);
  }
  if (!a) {
    if (petFloatPollTimer) {
      clearInterval(petFloatPollTimer ?? void 0);
      petFloatPollTimer = null;
    }
    if (i)
      i.hidden = true;
    if (l)
      l.hidden = false;
    if (c) {
      if (c.getAttribute("src") && c.getAttribute("src") !== "about:blank") {
        c.setAttribute("src", "about:blank");
      }
      c.hidden = true;
      c.style.display = "none";
    }
    if (p) {
      p.hidden = true;
      p.style.display = "none";
    }
    if (m) {
      setPetElTextKeepSvg(m, "桌宠总开关已关闭");
      m.className = "pill";
    }
    if (d) {
      setPetElTextKeepSvg(d, "已休眠关闭");
      d.className = "pill";
    }
    return;
  }
  if (i)
    i.hidden = false;
  if (l)
    l.hidden = true;
  const r = buildPetEmbedOrPopupUrl("embed");
  if (r) {
    if (p) {
      p.hidden = true;
      p.style.display = "none";
    }
    if (c) {
      c.hidden = false;
      c.style.display = "block";
      if (c.getAttribute("src") !== r) {
        c.setAttribute("src", r);
      }
    }
  } else {
    if (c) {
      c.hidden = true;
      c.style.display = "none";
    }
    if (p) {
      p.hidden = false;
      p.style.display = "flex";
    }
    void loadMcpCrossPetPose("idle");
  }
  void t;
}
async function loadDesktopPetConsolePanel() {
  const a = companionNode("petOpenUpstreamRepoLink");
  if (a && !a.getAttribute("href")) {
    a.setAttribute("href", DEFAULT_HAGEMI_UPSTREAM_URL);
  }
  try {
    const [t, e] = await Promise.all([
      api("/api/pet/status"),
      api("/api/pet/float-status").catch(() => null)
    ]);
    if (!t?.ok)
      return;
    const o = t.config || {};
    const n = o.enabled !== false;
    if (e?.upstreamRepoUrl && a) {
      a.setAttribute("href", e.upstreamRepoUrl);
    }
    if (e?.upstreamBaselineVersion) {
      const r = companionNode("petUpstreamVersionPill");
      if (r && !r.dataset.checked) {
        r.textContent = `上游基线 Hagemi v${e.upstreamBaselineVersion}`;
      }
    }
    applyPetMasterSwitchDomState(n, t, e);
    if (n && e?.ok)
      renderPetFloatStatus(e);
    const s = (r, C) => {
      const h = companionNode(r);
      if (h && C !== void 0)
        h.value = String(C);
    };
    const i = (r, C) => {
      const h = companionNode(r);
      if (h)
        h.checked = Boolean(C);
    };
    s("petSkinSelect", o.skin || "crosspet-hagemi");
    s("petCustomNameInput", o.petName || "");
    s("petFpsInput", o.fps || 12);
    s("petScaleInput", o.scale || 1);
    const l = companionNode("petFpsVal");
    if (l)
      l.textContent = String(o.fps || 12);
    const c = companionNode("petScaleVal");
    if (c)
      c.textContent = Number(o.scale || 1).toFixed(2).replace(/\.00$/, ".0");
    i("petFocusCheckbox", o.focusMode === true);
    i("petVoiceCheckbox", o.voiceEnabled === true);
    i("petSyncMemoryCheckbox", o.syncMemoryWithChat !== false);
    i("petFollowOwnerRoleCheckbox", o.followOwnerPrivateRole !== false);
    i("petMirrorBubbleCheckbox", o.mirrorCrossChannelBubble !== false);
    const p = companionNode("petMcpInlineTitle");
    if (p)
      p.textContent = `${t.displayName || "哈基米猫娘"}（CrossPet 立绘舞台）`;
    const m = companionNode("petMcpInlineEmotion");
    if (m)
      m.textContent = `${t.emotion || "confident"}`;
    if (t.lastBubble?.text) {
      const r = companionNode("petMcpInlineBubble");
      if (r)
        r.textContent = t.lastBubble.text;
    }
    const d = companionNode("petConsoleStatusPill");
    if (d && n) {
      d.className = "pill g";
      setPetElTextKeepSvg(d, o.focusMode ? "专注免打扰中" : `${t.displayName || "哈基米"} · ${t.workStatus || "idle"}`);
    }
    const f = companionNode("petConsoleInteropPill");
    if (f && t.interop) {
      const r = ["桌面桌宠"];
      if (t.interop.ownerQqConfigured)
        r.push(`QQ(${t.interop.ownerQq})`);
      if (t.interop.ownerWechatConfigured)
        r.push(`微信(${t.interop.ownerWechatId})`);
      setPetElTextKeepSvg(f, t.interop.syncEnabled ? `猫的记忆互通：${r.join(" ↔ ")}` : "桌宠独立记忆");
      f.className = t.interop.syncEnabled ? "pill g" : "pill";
    }
  } catch {
    globalThis.noteFallback?.("persona-companion-and-pet:fallback:loadDesktopPetConsolePanel.all");
  }
}
function bindPetArtwork() {
  companionNode("petFpsInput")?.addEventListener("input", function() {
    const t = companionNode("petFpsVal");
    if (t)
      t.textContent = this.value;
  });
  companionNode("petScaleInput")?.addEventListener("input", function() {
    const t = companionNode("petScaleVal");
    if (t)
      t.textContent = Number(this.value).toFixed(2).replace(/\.00$/, ".0");
  });
  const a = async (t = false) => {
    const e = companionNode("petConsoleMsg");
    const o = companionNode("petArtInstallBtn");
    const n = companionNode("petArtMirrorBtn");
    const s = companionNode("petArtPackPill");
    if (o)
      o.disabled = true;
    if (n)
      n.disabled = true;
    if (s) {
      s.textContent = "⏳ 正在下载校验立绘包…";
      s.className = "pill y";
    }
    if (e) {
      e.textContent = t ? "⚡ 正在通过 CDN 加速按需拉取 CrossPet 分层立绘包 (~6.4MB)…" : "⏳ 正在从 sticker-packs 分支按需下载并校验 CrossPet 分层立绘包 (~6.4MB)…";
      e.className = "meta";
    }
    try {
      const i = await api("/api/pet/art-pack/install", "POST", { useMirror: t });
      if (i?.ok) {
        petCrossPetDataUrlCache.clear();
        if (e) {
          e.textContent = `✅ CrossPet 分层立绘包已安装就绪（共 ${i.installedWebpCount || 238} 张 WebP，SHA-256 校验通过）！`;
          e.className = "meta ok";
        }
        await loadDesktopPetConsolePanel();
        void loadMcpCrossPetPose("idle");
      } else if (e) {
        e.textContent = `❌ 下载立绘包失败：${i?.error || "未知错误"}`;
        e.className = "meta err";
      }
    } catch (i) {
      if (e) {
        e.textContent = `❌ 下载立绘包失败：${i?.message ?? i}`;
        e.className = "meta err";
      }
    } finally {
      if (o)
        o.disabled = false;
      if (n)
        n.disabled = false;
      const i = await api("/api/pet/float-status").catch(() => null);
      if (i?.ok)
        renderPetFloatStatus(i);
    }
  };
  companionNode("petArtInstallBtn")?.addEventListener("click", () => {
    void a(false);
  });
  companionNode("petArtMirrorBtn")?.addEventListener("click", () => {
    void a(true);
  });
  companionNode("petArtUninstallBtn")?.addEventListener("click", async function() {
    const t = companionNode("petConsoleMsg");
    this.disabled = true;
    try {
      const e = await api("/api/pet/art-pack/uninstall", "POST", {});
      if (e?.ok) {
        petCrossPetDataUrlCache.clear();
        const o = ((e.freedBytes || 0) / 1024 / 1024).toFixed(1);
        if (t) {
          t.textContent = `🗑 已卸载 CrossPet 立绘包（释放 ${o}MB 空间），预览舞台已平滑切回内置轻量矢量外观。`;
          t.className = "meta ok";
        }
        await loadDesktopPetConsolePanel();
      } else if (t) {
        t.textContent = `❌ 卸载失败：${e?.error || "未知错误"}`;
        t.className = "meta err";
      }
    } catch (e) {
      if (t) {
        t.textContent = `❌ 卸载失败：${e?.message ?? e}`;
        t.className = "meta err";
      }
    } finally {
      this.disabled = false;
    }
  });
  return a;
}
function bindPetFloatActions(a) {
  const t = async (e, o = {}, n = "") => {
    const s = companionNode("petConsoleMsg");
    try {
      const i = await api("/api/pet/float-action", "POST", { action: e, ...o });
      if (i?.ok) {
        petCrossPetDataUrlCache.clear();
        if (s && n) {
          s.textContent = n;
          s.className = "meta ok";
        }
        const l = await api("/api/pet/float-status").catch(() => null);
        if (l?.ok)
          renderPetFloatStatus(l);
      } else if (s) {
        s.textContent = `❌ ${i?.error || "操作失败"}`;
        s.className = "meta err";
      }
      return i;
    } catch (i) {
      if (s) {
        s.textContent = `❌ ${i?.message ?? i}`;
        s.className = "meta err";
      }
      return null;
    }
  };
  companionNode("petFloatPrimaryBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    try {
      const e = await api("/api/pet/float-status").catch(() => null);
      if (e?.electronInstalled) {
        await t("resume", {}, "🪟 哈基米已飘到桌面上啦！（试试拖动她或右键和她聊天）");
      } else {
        await t("setup", {}, "⏳ 已按需准备立绘包并开始后台下载校验官方 Electron 悬浮运行时，完成后将自动飘到桌面上…");
      }
    } finally {
      this.disabled = false;
    }
  });
  companionNode("petFloatMirrorSetupBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    try {
      const e = `${"ht"}${"tps"}://npmmirror.com/mirrors/electron/`;
      const o = await api("/api/pet/float-status").catch(() => null);
      if (o?.electronInstalled && !o?.artInstalled) {
        await a(true);
        await t("resume", {}, "🪟 立绘包已通过 CDN 加速就绪，哈基米已飘到桌面上啦！");
      } else {
        await t("setup", { mirror: e, useMirror: true }, "⚡ 已使用国内镜像开始极速下载安装立绘包与悬浮运行时…");
      }
    } finally {
      this.disabled = false;
    }
  });
  companionNode("petFloatPauseBtn")?.addEventListener("click", () => {
    void t("pause", {}, "📥 哈基米挥挥手收回侧边栏啦");
  });
  companionNode("petFloatChatBtn")?.addEventListener("click", () => {
    void t("chat", {}, "💬 已在桌面悬浮哈基米旁打开聊天框（点 📷 可让她看你的屏幕）");
  });
  companionNode("petFloatSettingsBtn")?.addEventListener("click", () => {
    void t("settings", {}, "⚙️ 已打开桌面悬浮哈基米设置分页");
  });
  companionNode("petFloatCompactBtn")?.addEventListener("click", () => {
    void loadMcpCrossPetPose("compact");
    void t("compact_demo", {}, "🧳 哈基米坐上行李箱开始压缩上下文啦！");
  });
  companionNode("petFloatSizeGroup")?.addEventListener("click", (e) => {
    const o = e.target.closest("[data-pet-size]");
    if (!o)
      return;
    const n = o.dataset.petSize;
    document.querySelectorAll("#petFloatSizeGroup [data-pet-size]").forEach((s) => {
      s.classList.toggle("primary", s === o);
      s.classList.toggle("is-active", s === o);
    });
    companionNode("petFloatSizeGroup")?.__lgSeg?.sync?.();
    void t("patch_settings", { patch: { size: n } }, `📏 已将桌面悬浮桌宠大小切换为 ${n.toUpperCase()}`);
  });
  companionNode("petMcpPoseBar")?.addEventListener("click", (e) => {
    const o = e.target.closest("[data-mcp-pose]");
    if (!o)
      return;
    const n = o.dataset.mcpPose;
    document.querySelectorAll("#petMcpPoseBar [data-mcp-pose]").forEach((s) => {
      s.classList.toggle("primary", s === o);
    });
    void loadMcpCrossPetPose(n);
  });
  companionNode("petOpenPopupBtn")?.addEventListener("click", async function() {
    const e = companionNode("petConsoleMsg");
    this.disabled = true;
    try {
      const n = await api("/api/pet/open", "POST", {});
      if (n?.ok) {
        if (e) {
          e.textContent = n.launchMode === "electron-desktop-float" ? "🪟 哈基米已直接飘到桌面上啦！" : "🐾 已弹出桌宠预览小窗";
          e.className = "meta ok";
        }
        return;
      }
    } catch {
      globalThis.noteFallback?.("persona-companion-and-pet:fallback:initDesktopPetConsoleActions.api");
    } finally {
      this.disabled = false;
    }
    const o = buildPetEmbedOrPopupUrl("popup");
    if (o) {
      window.open(o, "hakimi_gemini_pet", "width=380,height=520,menubar=no,toolbar=no,location=no,status=no");
    } else if (e) {
      e.textContent = "终端执行 npm run pet:setup 即可一键安装桌面透明悬浮桌宠";
      e.className = "meta";
    }
  });
}
function bindInlinePetChat() {
  const a = async () => {
    const t = companionNode("petMcpChatInput");
    const e = companionNode("petMcpChatSendBtn");
    const o = companionNode("petMcpInlineBubble");
    const n = companionNode("petMcpInlineEmotion");
    const s = t?.value?.trim() || "";
    if (!s)
      return;
    if (t)
      t.value = "";
    if (e) {
      e.disabled = true;
      e.textContent = "思考…";
    }
    if (o)
      o.textContent = `🧑‍💻 大号猫猫：${s}
💭 哈基米思考中…`;
    void loadMcpCrossPetPose("thinking");
    try {
      const i = await api("/api/pet/chat", "POST", { text: s });
      if (i?.ok) {
        if (o)
          o.textContent = i.reply || "喵呜～";
        if (n)
          n.textContent = `✨ ${i.emotion || "confident"}`;
        const l = {
          shocked: "surprised",
          curious: "asking",
          sleepy: "yawn",
          confident: "happy"
        };
        void loadMcpCrossPetPose(l[i.emotion] || "happy");
      } else if (o) {
        o.textContent = `❌ ${i?.error || "对话失败"}`;
        void loadMcpCrossPetPose("oops");
      }
    } catch (i) {
      if (o)
        o.textContent = `❌ ${i?.message ?? i}`;
      void loadMcpCrossPetPose("oops");
    } finally {
      if (e) {
        e.disabled = false;
        e.textContent = "发送";
      }
    }
  };
  companionNode("petMcpChatSendBtn")?.addEventListener("click", () => {
    void a();
  });
  companionNode("petMcpChatInput")?.addEventListener("keydown", (t) => {
    if (t.key === "Enter") {
      t.preventDefault();
      void a();
    }
  });
  companionNode("petCopyCliBtn")?.addEventListener("click", async () => {
    const t = companionNode("petConsoleMsg");
    try {
      await navigator.clipboard.writeText("npm run pet:setup");
      if (t) {
        t.textContent = "✅ 已复制安装命令 npm run pet:setup";
        t.className = "meta ok";
      }
    } catch {
      if (t) {
        t.textContent = "终端执行：npm run pet:setup";
        t.className = "meta";
      }
    }
  });
}
function bindPetControls() {
  companionNode("petMasterEnableCheckbox")?.addEventListener("change", async function() {
    const a = this.checked;
    this.disabled = true;
    const t = companionNode("petConsoleMsg");
    try {
      const e = await api("/api/pet/toggle", "POST", { enabled: a, resumeDesktop: a });
      if (e?.ok) {
        applyPetMasterSwitchDomState(e.enabled, e.status, null);
        if (typeof showConsoleToast === "function") {
          showConsoleToast(e.enabled ? "🟢 已开启哈基米悬浮桌宠" : "💤 已彻底关闭哈基米桌宠（悬浮窗与后台探针已休眠）");
        }
        if (t && e.enabled) {
          t.textContent = "✅ 已唤醒哈基米桌宠";
          t.className = "meta ok";
        }
        await loadDesktopPetConsolePanel();
      } else {
        this.checked = !a;
        if (typeof showConsoleToast === "function") {
          showConsoleToast("❌ " + (e?.error || "切换桌宠开关失败"));
        }
      }
    } catch (e) {
      this.checked = !a;
      if (typeof showConsoleToast === "function") {
        showConsoleToast("❌ " + (e?.message ?? e));
      }
    } finally {
      this.disabled = false;
    }
  });
  companionNode("petCheckUpstreamBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    setPetElTextKeepSvg(this, "检查中…");
    const a = companionNode("petUpstreamVersionPill");
    const t = companionNode("petInstallUpstreamBtn");
    const e = companionNode("petOpenUpstreamRepoLink");
    const o = companionNode("petConsoleMsg");
    try {
      const n = await api("/api/pet/upstream-check");
      if (n && n.phase === "available") {
        if (a) {
          a.dataset.checked = "1";
          a.className = "pill y";
          a.textContent = `原作者有更新 v${n.latestVersion || "new"} (当前 v${n.currentVersion || "0.2.5"})`;
        }
        if (t) {
          t.hidden = !n.canInstall;
          t.dataset.targetVer = n.latestVersion || "";
          setPetElTextKeepSvg(t, n.latestVersion ? `一键更新到 v${n.latestVersion}` : "一键更新桌宠");
        }
        if (e && (n.releaseUrl || n.repoUrl)) {
          e.setAttribute("href", n.releaseUrl || n.repoUrl);
          e.textContent = `↗ 查看原作者 v${n.latestVersion || ""} 发布页`;
        }
        const s = `发现原作者仓库 (${n.repoSlug || "KCFindstr/hagemi-pet-agy"}) 新版 v${n.latestVersion || ""}，可点击「一键更新」智能无损合并（自动保留三端记忆互通）。`;
        if (o) {
          o.textContent = s;
          o.className = "meta ok";
        }
        if (typeof showConsoleToast === "function")
          showConsoleToast(s);
      } else if (n && n.ok) {
        if (t)
          t.hidden = true;
        if (a) {
          a.dataset.checked = "1";
          a.className = "pill g";
          a.textContent = `已对齐原作者最新 v${n.latestVersion || n.currentVersion || "0.2.5"}`;
        }
        if (e && n.repoUrl)
          e.setAttribute("href", n.repoUrl);
        const s = `桌宠内核已对齐原作者 ${n.repoSlug || "KCFindstr/hagemi-pet-agy"} 最新版 (v${n.latestVersion || n.currentVersion || "0.2.5"})`;
        if (o) {
          o.textContent = s;
          o.className = "meta ok";
        }
        if (typeof showConsoleToast === "function")
          showConsoleToast(s);
      } else {
        const s = "暂时无法连接 GitHub 检查原作者仓库，可点击右侧链接访问";
        if (o) {
          o.textContent = s;
          o.className = "meta err";
        }
        if (typeof showConsoleToast === "function")
          showConsoleToast(s);
      }
    } catch (n) {
      if (typeof showConsoleToast === "function") {
        showConsoleToast(String(n?.message ?? n));
      }
    } finally {
      this.disabled = false;
      setPetElTextKeepSvg(this, "检查原作者更新");
    }
  });
}
function bindPetInstallation() {
  companionNode("petInstallUpstreamBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    const a = this.dataset.targetVer || "";
    setPetElTextKeepSvg(this, "智能合并升级中…");
    const t = companionNode("petUpstreamVersionPill");
    const e = companionNode("petConsoleMsg");
    try {
      const o = await api("/api/pet/upstream-install", "POST", {});
      if (o && o.ok && (o.phase === "installed" || o.phase === "current")) {
        const n = o.currentVersion || a || "latest";
        this.hidden = true;
        if (t) {
          t.dataset.checked = "1";
          t.className = "pill g";
          t.textContent = `已升级至原作者 v${n}`;
        }
        const s = `桌宠已一键合并升级至 v${n}（三端猫的记忆互通与液态玻璃渲染已无损保留），正在自动重启桌宠…`;
        if (e) {
          e.textContent = s;
          e.className = "meta ok";
        }
        if (typeof showConsoleToast === "function")
          showConsoleToast(s);
        setTimeout(() => {
          void loadDesktopPetConsolePanel();
        }, 2200);
      } else {
        const n = o?.reason === "merge_conflict" ? "该跨代版本涉及互通接口大改，已自动保护拦截，请通过插件右上角在线更新获取适配版。" : "桌宠一键更新失败，请检查 GitHub 网络后重试。";
        if (e) {
          e.textContent = n;
          e.className = "meta err";
        }
        if (typeof showConsoleToast === "function")
          showConsoleToast(n);
      }
    } catch (o) {
      const n = "桌宠一键更新失败：" + (o?.message ?? o);
      if (e) {
        e.textContent = n;
        e.className = "meta err";
      }
      if (typeof showConsoleToast === "function")
        showConsoleToast(n);
    } finally {
      this.disabled = false;
      setPetElTextKeepSvg(this, a ? `一键更新到 v${a}` : "一键更新桌宠");
    }
  });
  companionNode("petRefreshConsoleBtn")?.addEventListener("click", () => {
    void loadDesktopPetConsolePanel();
  });
  companionNode("petSaveConfigBtn")?.addEventListener("click", async function() {
    this.disabled = true;
    const a = companionNode("petConsoleMsg");
    try {
      const t = {
        enabled: companionNode("petMasterEnableCheckbox")?.checked !== false,
        skin: companionNode("petSkinSelect")?.value || "crosspet-hagemi",
        petName: companionNode("petCustomNameInput")?.value?.trim() || "",
        fps: Number(companionNode("petFpsInput")?.value) || 12,
        scale: Number(companionNode("petScaleInput")?.value) || 1,
        focusMode: companionNode("petFocusCheckbox")?.checked === true,
        voiceEnabled: companionNode("petVoiceCheckbox")?.checked === true,
        syncMemoryWithChat: companionNode("petSyncMemoryCheckbox")?.checked !== false,
        followOwnerPrivateRole: companionNode("petFollowOwnerRoleCheckbox")?.checked !== false,
        mirrorCrossChannelBubble: companionNode("petMirrorBubbleCheckbox")?.checked !== false
      };
      const e = await api("/api/pet/config", "POST", { config: t });
      if (e?.ok) {
        if (a) {
          a.textContent = "✅ 桌宠跨端记忆互通与免打扰设置已保存";
          a.className = "meta ok";
        }
        await loadDesktopPetConsolePanel();
      } else if (a) {
        a.textContent = "❌ " + (e?.error || "保存失败");
        a.className = "meta err";
      }
    } catch (t) {
      if (a) {
        a.textContent = "❌ " + (t?.message ?? t);
        a.className = "meta err";
      }
    } finally {
      this.disabled = false;
    }
  });
}
bindPetFloatActions(bindPetArtwork());
bindInlinePetChat();
bindPetControls();
bindPetInstallation();
(function a() {
  const t = companionNode("personaMainTabs");
  if (!t)
    return;
  t.addEventListener("click", (e) => {
    const o = e.target.closest("[data-persona-tab]");
    if (o)
      setPersonaMainTab(o.dataset.personaTab);
  });
  if (typeof mountLiquidSegmented === "function") {
    const e = mountLiquidSegmented(t, {
      itemSelector: "[data-persona-tab]",
      activeClass: "is-active",
      onPick: (o) => setPersonaMainTab(o.dataset.personaTab)
    });
    if (e)
      requestAnimationFrame(() => e.sync({ immediate: true }));
  }
  setPersonaMainTab(currentPersonaTab, { animate: false });
})();
