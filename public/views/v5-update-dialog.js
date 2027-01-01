function updateNode(f) {
  return document.getElementById(f);
}
class UpdateDialog {
  openBtn = updateNode("openUpdaterBtn");
  btnLabel = updateNode("updateBtnLabel");
  badgeDot = updateNode("updateBadgeDot");
  overlay = updateNode("updateModalOverlay");
  localVerEl = updateNode("updLocalVer");
  localChannelBadgeEl = updateNode("updLocalChannelBadge");
  localMetaEl = updateNode("updLocalMeta");
  remoteTitleEl = updateNode("updRemoteBoxTitle");
  remoteVerEl = updateNode("updRemoteVer");
  remoteMetaEl = updateNode("updRemoteMeta");
  betaToggleChk = updateNode("updBetaEnabledChk");
  betaActiveBadgeEl = updateNode("updBetaActiveBadge");
  channelBranchHintEl = updateNode("updChannelBranchHint");
  betaBranchRowEl = updateNode("updBetaBranchRow");
  betaBranchInputEl = updateNode("updBetaBranchInput");
  saveBetaBranchBtn = updateNode("updSaveBetaBranchBtn");
  dataDirEl = updateNode("updDataDirHint");
  progressWrapEl = updateNode("updProgressWrap");
  progressStageEl = updateNode("updProgressStage");
  progressSpeedEl = updateNode("updProgressSpeed");
  progressPctEl = updateNode("updProgressPct");
  progressBarEl = updateNode("updProgressBar");
  progressFillEl = updateNode("updProgressFill");
  progressStepsEl = updateNode("updProgressSteps");
  statusMsgEl = updateNode("updStatusMsg");
  checkBtn = updateNode("updCheckBtn");
  applyBtn = updateNode("updApplyBtn");
  closeBtn = updateNode("updCloseBtn");
  bannerEl = updateNode("updateAlertBanner");
  bannerTitleEl = updateNode("updateBannerTitle");
  bannerDescEl = updateNode("updateBannerDesc");
  bannerApplyBtn = updateNode("updateBannerApplyBtn");
  bannerDetailBtn = updateNode("updateBannerDetailBtn");
  bannerDismissBtn = updateNode("updateBannerDismissBtn");
  notifyOwnerChk = updateNode("updNotifyOwnerChk");
  DISMISS_STORAGE_KEY = "hakimi_dismissed_update_key";
  cachedLocal = null;
  updateInProgress = false;
  currentRemoteUpdateKey = "";
  lastToastedUpdateKey = "";
  lastUpdateCheckAt = 0;
  activeChannel = "stable";
  stableBranchName = "main";
  betaBranchName = "beta";
  remoteBranchAvailable = true;
  readDismissedUpdateKey() {
    try {
      return String(localStorage.getItem(this.DISMISS_STORAGE_KEY) || "");
    } catch {
      return "";
    }
  }
  saveDismissedUpdateKey(t) {
    try {
      localStorage.setItem(this.DISMISS_STORAGE_KEY, String(t || ""));
    } catch {
      globalThis.noteFallback?.("updater-shared:fallback:saveDismissedUpdateKey.setItem");
    }
  }
  syncChannelUi(t = null) {
    if (t && typeof t === "object") {
      const r = typeof t.betaEnabled === "boolean" ? t.betaEnabled : t.channel === "beta";
      this.activeChannel = r ? "beta" : "stable";
      this.stableBranchName = String(t.branch || "main").trim() || "main";
      this.betaBranchName = String(t.betaBranch || "beta").trim() || "beta";
      if (this.betaBranchInputEl && document.activeElement !== this.betaBranchInputEl) {
        this.betaBranchInputEl.value = this.betaBranchName;
      }
    }
    const e = this.activeChannel === "beta";
    const a = e ? this.betaBranchName : this.stableBranchName;
    if (this.betaToggleChk) {
      this.betaToggleChk.checked = e;
      this.betaToggleChk.setAttribute("aria-checked", e ? "true" : "false");
    }
    if (this.betaActiveBadgeEl) {
      this.betaActiveBadgeEl.hidden = !e;
    }
    if (this.channelBranchHintEl) {
      const r = "5.0 客户端内置引擎需由桌面宿主授权启动桥接，网页升级不会授予连接权限。请先在「机器人接入」检测引擎，无授权时可配置 agy CLI 或外部 API。";
      this.channelBranchHintEl.innerHTML = r + (e ? `已开启 Beta 尝鲜版更新（当前跟踪分支：<code>${esc(a)}</code>）；关闭此开关即可随时切回正式版 <code>${esc(this.stableBranchName)}</code>。` : `默认关闭（当前跟随稳定正式版 <code>${esc(a)}</code>）；单独打开后将检查并升级 Beta 分支的抢先测试更新。`);
    }
    if (this.betaBranchRowEl) {
      this.betaBranchRowEl.hidden = !e;
    }
    if (this.remoteTitleEl) {
      this.remoteTitleEl.textContent = e ? `GitHub 远端最新 Beta 版 (${a})` : `GitHub 远端最新版本 (${a})`;
    }
  }
  UPD_STEP_ORDER = ["download", "sync", "mcp", "restart"];
  mapBackendStageToStep(t) {
    const e = String(t || "").toLowerCase();
    if (e === "prepare" || e === "remote" || e === "download")
      return "download";
    if (e === "verify" || e === "sync" || e === "deps" || e === "finalize")
      return "sync";
    if (e === "mcp")
      return "mcp";
    if (e === "restart" || e === "done")
      return "restart";
    return "";
  }
  formatUpdSpeed(t) {
    const e = Number(t) || 0;
    if (e <= 0)
      return "0 B/s";
    if (e >= 1024 * 1024)
      return `${(e / (1024 * 1024)).toFixed(2)} MB/s`;
    if (e >= 1024)
      return `${Math.round(e / 1024)} KB/s`;
    return `${Math.round(e)} B/s`;
  }
  formatUpdBytes(t) {
    const e = Number(t) || 0;
    if (e <= 0)
      return "";
    if (e >= 1024 * 1024)
      return `${(e / (1024 * 1024)).toFixed(1)} MB`;
    if (e >= 1024)
      return `${Math.round(e / 1024)} KB`;
    return `${Math.round(e)} B`;
  }
  // 更新液态玻璃进度条数值、实时网速、阶段文案与 4 步进度指示点
  setUpdateProgress(t, e, { state: a = "running", step: r = "", speedText: n = "", stalled: i = false } = {}) {
    if (!this.progressWrapEl)
      return;
    const s = Math.min(100, Math.max(0, Math.round(Number(t) || 0)));
    this.progressWrapEl.hidden = false;
    if (this.progressStageEl && e)
      this.progressStageEl.textContent = e;
    if (this.progressSpeedEl) {
      if (n) {
        this.progressSpeedEl.textContent = n;
        this.progressSpeedEl.hidden = false;
        this.progressSpeedEl.classList.toggle("is-stalled", Boolean(i));
      } else {
        this.progressSpeedEl.textContent = "";
        this.progressSpeedEl.hidden = true;
        this.progressSpeedEl.classList.remove("is-stalled");
      }
    }
    if (this.progressPctEl)
      this.progressPctEl.textContent = `${s}%`;
    if (this.progressBarEl)
      this.progressBarEl.setAttribute("aria-valuenow", String(s));
    if (this.progressFillEl) {
      this.progressFillEl.style.width = `${s}%`;
      this.progressFillEl.classList.toggle("is-done", a === "done");
      this.progressFillEl.classList.toggle("is-error", a === "error");
    }
    if (this.progressStepsEl) {
      const o = r ? this.UPD_STEP_ORDER.indexOf(r) : -1;
      this.progressStepsEl.querySelectorAll("[data-upd-step]").forEach((c) => {
        const d = this.UPD_STEP_ORDER.indexOf(c.dataset.updStep);
        const h = a === "done" || o >= 0 && d >= 0 && d < o;
        const l = a === "running" && o >= 0 && d === o;
        c.classList.toggle("is-done", h);
        c.classList.toggle("is-active", l);
      });
    }
  }
  resetUpdateProgress() {
    if (!this.progressWrapEl)
      return;
    this.progressWrapEl.hidden = true;
    if (this.progressStageEl)
      this.progressStageEl.textContent = "准备更新…";
    if (this.progressSpeedEl) {
      this.progressSpeedEl.textContent = "";
      this.progressSpeedEl.hidden = true;
      this.progressSpeedEl.classList.remove("is-stalled");
    }
    if (this.progressPctEl)
      this.progressPctEl.textContent = "0%";
    if (this.progressBarEl)
      this.progressBarEl.setAttribute("aria-valuenow", "0");
    if (this.progressFillEl) {
      this.progressFillEl.style.width = "0%";
      this.progressFillEl.classList.remove("is-done", "is-error");
    }
  }
  fmtVer(t) {
    const e = String(t || "2.0.0").trim().replace(/^v/i, "").split("+")[0];
    if (!e)
      return "2.0";
    if (e.includes("-"))
      return e;
    const a = e.split(".");
    return a.length === 3 && a[2] === "0" ? a[0] + "." + a[1] : e || "2.0";
  }
  renderLocalInfo(t, e) {
    if (!t)
      return;
    this.cachedLocal = t;
    const a = t.displayVersion || this.fmtVer(t.version);
    const r = t.channel === "beta" || /-(?:beta|alpha|rc|preview)\b/i.test(String(t.version || ""));
    const n = t.shortSha ? ` · ${t.shortSha}` : "";
    this.localVerEl.textContent = `v${a}${n}`;
    if (this.localChannelBadgeEl) {
      this.localChannelBadgeEl.hidden = !r;
      this.localChannelBadgeEl.textContent = t.branch && t.branch !== "main" ? `Beta · ${t.branch}` : "Beta";
    }
    const i = r && !a.toLowerCase().includes("beta") ? `v${a}·β` : `v${a}`;
    const s = updateNode("brandVerBadge");
    if (s)
      s.textContent = i;
    const o = updateNode("footerVerBadge");
    if (o)
      o.textContent = i;
    const c = [];
    if (t.commitMessage)
      c.push(t.commitMessage);
    if (t.commitDate)
      c.push(new Date(t.commitDate).toLocaleString("zh-CN", { hour12: false }));
    this.localMetaEl.textContent = c.join(" ｜ ") || t.repo || "本地安装";
    if (e) {
      this.dataDirEl.textContent = `📂 独立数据目录（更新期间自动保护）：${e}`;
    }
    if (!this.openBtn.classList.contains("has-update")) {
      this.btnLabel.textContent = i;
    }
  }
  async runUpdateCheck({ silent: t = false, channelOverride: e = "" } = {}) {
    const a = e === "beta" || e === "stable" ? e : "";
    if (!t) {
      this.checkBtn.disabled = true;
      const r = (a || this.activeChannel) === "beta" ? "Beta 尝鲜通道" : "正式版通道";
      this.statusMsgEl.textContent = `⏳ 正在连接 GitHub 检查 ${r} 最新版本…`;
      this.statusMsgEl.className = "meta";
    }
    try {
      const r = a ? `?channel=${encodeURIComponent(a)}` : "";
      const n = await api(`/api/system/update-check${r}`);
      if (!n || !n.ok)
        throw new Error(n?.error || "检查更新失败");
      this.lastUpdateCheckAt = Date.now();
      if (n.updaterConfig) {
        this.syncChannelUi(n.updaterConfig);
      } else if (n.channel) {
        this.activeChannel = n.channel === "beta" ? "beta" : "stable";
        this.syncChannelUi();
      }
      this.renderLocalInfo(n.local);
      if (this.notifyOwnerChk) {
        this.notifyOwnerChk.checked = n.notifyOwnerQQ === true;
      }
      const i = (n.channel || this.activeChannel) === "beta";
      const s = i ? "Beta " : "";
      const o = n.local?.displayVersion || this.fmtVer(n.local?.version);
      if (n.branchExists === false) {
        this.remoteBranchAvailable = false;
        this.currentRemoteUpdateKey = "";
        this.openBtn.classList.remove("has-update");
        this.badgeDot.hidden = true;
        if (this.bannerEl)
          this.bannerEl.hidden = true;
        this.remoteVerEl.textContent = "暂未发布";
        const c = n.branch || this.betaBranchName || "beta";
        this.remoteMetaEl.textContent = `远端仓库尚未推送 ${c} 分支`;
        this.applyBtn.disabled = true;
        this.applyBtn.textContent = `🧪 远端暂无 ${c} 分支`;
        if (!t) {
          this.statusMsgEl.textContent = `🧪 远端仓库暂未开设或推送「${c}」分支；后续将测试更新推送到该分支后即可在此一键尝鲜（随时可切回正式版）。`;
          this.statusMsgEl.className = "meta";
        }
        return;
      }
      this.remoteBranchAvailable = true;
      this.renderAvailable(n, t, i, s, o);
    } catch (r) {
      if (!t) {
        this.statusMsgEl.textContent = "❌ 检查失败：" + (r?.message ?? r);
        this.statusMsgEl.className = "meta err";
      }
    } finally {
      if (!t)
        this.checkBtn.disabled = false;
    }
  }
  renderRemoteVersion(t) {
    const e = t.displayVersion ? t.displayVersion : t.version ? this.fmtVer(t.version) : "";
    const a = e ? `v${e}` : "未知版本";
    this.remoteVerEl.textContent = `${a}${t.shortSha ? " · " + t.shortSha : ""}`;
    const r = [];
    if (t.commitMessage)
      r.push(t.commitMessage);
    if (t.commitDate)
      r.push(new Date(t.commitDate).toLocaleString("zh-CN", { hour12: false }));
    this.remoteMetaEl.textContent = r.join(" ｜ ") || t.repo || "";
    return e;
  }
  renderAvailable(t, e, a, r, n) {
    if (!this.updateInProgress)
      this.applyBtn.disabled = false;
    const i = t.remote || {};
    const s = this.renderRemoteVersion(i);
    if (t.hasUpdate) {
      const o = i.shortSha || "";
      this.currentRemoteUpdateKey = `${a ? "beta" : "stable"}:${s ? `v${s}` : "commit"}@${o}`;
      this.openBtn.classList.add("has-update");
      this.badgeDot.hidden = false;
      this.btnLabel.textContent = s ? a ? `发现 Beta v${s}` : t.versionBump ? `发现新版 v${s}` : `发现更新 v${s}` : `发现${r}更新 (${i.shortSha || "新提交"})`;
      this.applyBtn.textContent = s ? `🚀 立即升级至 ${r}v${s} 并热重启` : `🚀 立即升级至最新 ${r}版本并热重启`;
      const c = (d) => {
        const h = this.readDismissedUpdateKey() === this.currentRemoteUpdateKey;
        if (this.bannerTitleEl) {
          this.bannerTitleEl.textContent = a ? `🧪 发现插件 Beta 尝鲜更新 ${s ? `v${s}` : ""}（${i.shortSha || "最新测试提交"}）` : s ? t.versionBump ? `🚀 发现插件新版本 v${s}（当前本机 v${n}）` : `🔔 发现 v${s} 新补丁（${i.shortSha || "最新提交"}）` : `🔔 发现新提交（${i.shortSha || "最新提交"}）`;
        }
        if (this.bannerDescEl) {
          const l = i.commitMessage ? `更新内容：${i.commitMessage}` : "点击右侧按钮即可一键无损热更新";
          const p = i.commitDate ? ` · ${new Date(i.commitDate).toLocaleString("zh-CN", { hour12: false })}` : "";
          this.bannerDescEl.textContent = `${l}${p}（独立数据目录白名单与猫猫记忆 100% 保留）`;
        }
        d.hidden = h;
        if (!h && this.lastToastedUpdateKey !== this.currentRemoteUpdateKey && typeof showConsoleToast === "function") {
          this.lastToastedUpdateKey = this.currentRemoteUpdateKey;
          showConsoleToast(a ? `🧪 发现 Beta 尝鲜版更新 ${s ? `v${s}` : `(${i.shortSha || "最新"})`}，点击顶部横幅或右上角按钮即可体验！` : s ? `🚀 发现插件新版本 v${s}，点击顶部横幅或右上角按钮即可一键热更新！` : `🚀 发现 GitHub 新提交 (${i.shortSha || "最新"})，点击顶部横幅或右上角按钮即可一键热更新！`);
        }
      };
      if (this.bannerEl) {
        c(this.bannerEl);
      }
      if (!e) {
        const d = i.commitMessage || "点击下方按钮即可一键无损升级";
        this.statusMsgEl.textContent = a ? `🧪 发现 Beta 尝鲜更新 ${s ? `v${s} ` : ""}(${o})：${i.commitMessage || "点击下方按钮即可一键升级尝鲜"}` : s ? t.versionBump ? `🔔 发现新版本 v${s}：${d}` : `🔔 发现 v${s} 新补丁 (${o})：${d}` : `🔔 发现新提交 (${i.shortSha || ""})：${d}`;
        this.statusMsgEl.className = "meta ok";
      }
    } else {
      this.currentRemoteUpdateKey = "";
      this.openBtn.classList.remove("has-update");
      this.badgeDot.hidden = true;
      if (this.bannerEl)
        this.bannerEl.hidden = true;
      const o = this.cachedLocal?.channel === "beta" || /-(?:beta|alpha|rc|preview)\b/i.test(String(this.cachedLocal?.version || ""));
      this.btnLabel.textContent = o && !n.toLowerCase().includes("beta") ? `v${n}·β` : `v${n}`;
      if (t.canSwitchToStable) {
        this.applyBtn.textContent = s ? `↩ 切回正式版 v${s} 并热重启` : "↩ 切回正式版并热重启";
        if (!e) {
          this.statusMsgEl.textContent = `↩ 当前本机运行的是 Beta 测试版（v${n}），点击下方按钮可一键无损切回稳定正式版${s ? ` v${s}` : ""}。`;
          this.statusMsgEl.className = "meta ok";
        }
      } else {
        this.applyBtn.textContent = a ? "🔄 强制从 Beta 分支覆盖重装" : "🔄 强制从 GitHub 覆盖重装";
        if (!e) {
          this.statusMsgEl.textContent = t.aheadOfRemote ? `✨ 当前本机版本 (v${n}) 领先于远端 ${a ? "Beta" : "正式版"} 分支（本地新提交尚未推送）` : `✅ 当前 v${n} 已是 GitHub ${a ? "Beta 尝鲜通道" : "正式版通道"}最新版本！`;
          this.statusMsgEl.className = "meta ok";
        }
      }
    }
  }
  bindChannels() {
    const { betaToggleChk: t, saveBetaBranchBtn: e } = this;
    t?.addEventListener("change", async () => {
      if (this.updateInProgress) {
        t.checked = this.activeChannel === "beta";
        return;
      }
      const a = Boolean(t.checked);
      const r = a ? "beta" : "stable";
      this.activeChannel = r;
      this.syncChannelUi();
      this.resetUpdateProgress();
      t.disabled = true;
      try {
        const n = await api("/api/system/update-channel", "POST", { betaEnabled: a });
        if (n?.ok && n.updaterConfig) {
          this.syncChannelUi(n.updaterConfig);
          if (typeof showConsoleToast === "function") {
            showConsoleToast(a ? `🧪 已开启 Beta 尝鲜版更新（跟踪分支: ${n.updaterConfig.betaBranch}）` : `🛡️ 已关闭 Beta 尝鲜版开关（恢复跟随正式版: ${n.updaterConfig.branch}）`);
          }
        }
      } catch (n) {
        if (typeof showConsoleToast === "function") {
          showConsoleToast("⚠️ 保存 Beta 开关失败：" + (n?.message ?? n));
        }
      } finally {
        t.disabled = false;
      }
      void this.runUpdateCheck({ silent: false, channelOverride: r });
    });
    e?.addEventListener("click", async () => {
      if (this.updateInProgress)
        return;
      const a = String(this.betaBranchInputEl?.value || "").trim() || "beta";
      e.disabled = true;
      try {
        const r = await api("/api/system/update-channel", "POST", {
          betaEnabled: true,
          betaBranch: a
        });
        if (!r?.ok)
          throw new Error(r?.error || "保存分支失败");
        this.syncChannelUi(r.updaterConfig);
        if (typeof showConsoleToast === "function") {
          showConsoleToast(`🧪 Beta 跟踪分支已更新为：${r.updaterConfig?.betaBranch || a}`);
        }
        void this.runUpdateCheck({ silent: false, channelOverride: "beta" });
      } catch (r) {
        this.statusMsgEl.textContent = "❌ " + (r?.message ?? r);
        this.statusMsgEl.className = "meta err";
      } finally {
        e.disabled = false;
      }
    });
  }
  bindActions() {
    this.applyBtn.addEventListener("click", async () => {
      if (!this.remoteBranchAvailable)
        return;
      try {
        const st = await api("/api/status");
        const agy = st?.agy || {};
        const mode = agy.backendMode || "auto";
        const ext = agy.externalApi || {};
        const extOk = (mode === "openai-compat" && ext.openaiReady) || (mode === "gemini-api" && ext.geminiReady) || agy.quotaFallbackActive;
        const cliOk = mode !== "client-ls" && agy.binaryExists;
        const hostOk = agy.clientLsConnected || agy.hostStatus?.configured;
        if (!hostOk && !cliOk && !extOk && typeof window.confirm === "function") {
          const ok = window.confirm("⚠️ 5.0 引擎连接提醒：\n当前未通过 5.0 桌面宿主授权启动，且未检测到可用的 agy CLI 或外部 API。网页在线升级后「客户端内置引擎」无法免 CLI 自动连接，机器人会暂时处于未连接状态。\n\n建议先准备 5.0 桌面宿主或配置 agy CLI / 外部 API。仍要继续在线升级吗？");
          if (!ok)
            return;
        }
      } catch {}
      this.updateInProgress = true;
      this.applyBtn.disabled = true;
      this.checkBtn.disabled = true;
      let t = 6;
      let e = "download";
      let a = 0;
      let r = 0;
      let n = Date.now();
      const i = this.activeChannel === "beta";
      const s = i ? String(this.betaBranchInputEl?.value || "").trim() || this.betaBranchName || "beta" : this.stableBranchName || "main";
      this.setUpdateProgress(t, `正在连接更新服务（${i ? `Beta: ${s}` : `正式版: ${s}`}）…`, { state: "running", step: "download", speedText: "连接测速中…" });
      this.statusMsgEl.textContent = `⏳ 正在从 GitHub (${s}) 下载最新代码、校验完整性并同步插件目录（约需 5~25 秒，请勿关闭）…`;
      this.statusMsgEl.className = "meta";
      let o = false;
      let c = false;
      const d = setInterval(async () => {
        if (o || c || document.hidden)
          return;
        c = true;
        try {
          const h = await api("/api/system/update-progress");
          const l = h?.progress;
          if (!l)
            return;
          const p = Date.now();
          const E = Number(l.percent) || 0;
          const g = this.mapBackendStageToStep(l.stage) || e;
          e = g;
          const m = Number(l.downloadedBytes) || 0;
          const v = Number(l.lastDataAt) || 0;
          if (m > a || v > r) {
            a = Math.max(a, m);
            r = Math.max(r, v);
            n = p;
          }
          const y = l.stage === "remote" || l.stage === "download";
          const C = p - n;
          const b = y && l.stage === "download" && C >= 6e3;
          if (E > t) {
            t = E;
          } else if (l.stage === "download" && !b && t < 58 && Number(l.speedBps) > 0) {
            t += 1;
          }
          let u = "";
          if (y) {
            if (b) {
              u = `0 B/s · 网络疑似停滞 (${Math.floor(C / 1e3)}s)`;
            } else if (Number(l.speedBps) > 0) {
              const B = this.formatUpdBytes(m);
              const S = Number(l.totalBytes) > 0 ? this.formatUpdBytes(l.totalBytes) : "";
              const $ = B ? S ? `${B} / ${S}` : B : "";
              u = $ ? `${this.formatUpdSpeed(l.speedBps)} · ${$}` : this.formatUpdSpeed(l.speedBps);
            } else {
              u = "连接测速中…";
            }
          }
          if (l.stage === "error") {
            this.setUpdateProgress(t, l.detail || "更新失败", { state: "error", step: g });
          } else {
            this.setUpdateProgress(t, l.detail || "正在处理更新…", {
              state: "running",
              step: g,
              speedText: u,
              stalled: b
            });
          }
        } catch {
          globalThis.noteFallback?.("updater-shared:fallback:initPluginSelfUpdater.api");
        }
      }, 350);
      try {
        let h = await api("/api/system/update-apply", "POST", {
          restart: true,
          async: true,
          betaEnabled: this.activeChannel === "beta",
          channel: this.activeChannel,
          branch: s
        });
        if (!h || !h.ok)
          throw new Error(h?.error || "在线更新失败");
        if (h.accepted === true)
          h = await this.waitForUpdate(h);
        o = true;
        clearInterval(d);
        t = Math.max(t, 96);
        this.setUpdateProgress(t, "更新写入完成，正在平滑热重启…", { state: "running", step: "restart" });
        this.statusMsgEl.textContent = `🎉 已更新至 v${h.current?.version || "2.0.0"} (${h.current?.shortSha || ""})！正在等待后台桥接平滑热重启（约 3~5 秒）…`;
        this.statusMsgEl.className = "meta ok";
        await waitForBridgeRestart(this, h, t);
      } catch (h) {
        o = true;
        clearInterval(d);
        this.setUpdateProgress(Math.max(10, t), "更新失败：" + (h?.message ?? h), {
          state: "error",
          step: e
        });
        this.statusMsgEl.textContent = "❌ 更新失败：" + (h?.message ?? h);
        this.statusMsgEl.className = "meta err";
      } finally {
        this.updateInProgress = false;
        this.applyBtn.disabled = !this.remoteBranchAvailable;
        this.checkBtn.disabled = false;
      }
    });
  }
  async waitForUpdate(t) {
    const e = Date.now();
    const a = 3e5;
    const r = String(t.previousBootId || "").trim();
    let n = null;
    while (!n && Date.now() - e < a) {
      await new Promise((i) => setTimeout(i, 500));
      try {
        const i = await api("/api/system/update-progress");
        const s = i?.progress;
        if (s) {
          if (s.stage === "error" || s.ok === false) {
            throw new Error(s.error || s.detail || "在线更新失败");
          }
          if (s.stage === "restart" || s.stage === "done" || s.ok === true) {
            n = {
              ok: true,
              current: s.result?.current || null,
              previousBootId: s.result?.previousBootId || r,
              restarting: s.result?.restarting !== false
            };
            break;
          }
          if (s.running === false && s.stage === "idle" && Date.now() - e > 2500) {
            const o = await api("/api/system/version").catch(() => null);
            const c = String(o?.bootId || "").trim();
            if (o?.ok && r && c && c !== r) {
              n = {
                ok: true,
                current: o.local || null,
                previousBootId: r,
                restarting: true
              };
              break;
            }
          }
        }
      } catch (i) {
        if (i && !i.isMcpChannelError && /在线更新失败|更新失败|校验|解压|拉取/.test(String(i.message || ""))) {
          throw i;
        }
        if (Date.now() - e > 4e3) {
          const s = await api("/api/system/version").catch(() => null);
          const o = String(s?.bootId || "").trim();
          if (s?.ok && r && o && o !== r) {
            n = {
              ok: true,
              current: s.local || null,
              previousBootId: r,
              restarting: true
            };
            break;
          }
        }
      }
    }
    if (!n) {
      throw new Error("在线更新等待超时（超过 5 分钟），请检查网络或手动刷新查看状态");
    }
    return n;
  }
  watch() {
    setTimeout(async () => {
      try {
        const t = await api("/api/status");
        if (t?.pluginVersion)
          this.renderLocalInfo(t.pluginVersion, t.dataDir);
      } catch {
        globalThis.noteFallback?.("updater-shared:fallback:initPluginSelfUpdater.api");
      }
      void this.runUpdateCheck({ silent: true });
    }, 2500);
    setInterval(() => {
      if (document.hidden || this.updateInProgress)
        return;
      void this.runUpdateCheck({ silent: true });
    }, 30 * 60 * 1e3);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !this.updateInProgress && Date.now() - this.lastUpdateCheckAt > 30 * 60 * 1e3) {
        void this.runUpdateCheck({ silent: true });
      }
    });
  }
}
