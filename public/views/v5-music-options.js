function renderMusicConfigStatus(e) {
  if (!e)
    return;
  if (typeof window !== "undefined")
    window.__musicHydratingForm = true;
  try {
    const n = e.enabled !== false;
    const t = document.getElementById("v2MusicMasterSwitch");
    const s = document.getElementById("v2MusicEnabled");
    const i = document.getElementById("v2MusicStatusBadge");
    if (t) {
      t.checked = n;
      t.setAttribute("aria-checked", String(n));
    }
    if (s)
      s.checked = n;
    if (i) {
      i.textContent = n ? "已开启" : "已关闭";
      i.className = "v2-op-badge" + (n ? " is-mid" : "");
    }
    const o = e.config || {};
    const c = document.getElementById("v2MusicClipSec");
    const a = document.getElementById("v2MusicPreferPlatform");
    const l = document.getElementById("v2MusicIncludeCover");
    const m = document.getElementById("v2MusicIncludeComments");
    if (c)
      c.value = String(o.defaultClipSec ?? 0);
    if (a)
      a.value = o.preferPlatform || "auto";
    if (l)
      l.checked = o.includeCover !== false;
    if (m)
      m.checked = o.includeComments !== false;
    const r = e.credentials || {};
    const u = document.getElementById("v2MusicNeMask");
    const d = document.getElementById("v2MusicQqMask");
    if (u) {
      u.textContent = r.hasNeteaseCookie ? `已配置 (${r.neteaseMasked || "MUSIC_U=***"})` : "未配置（免登录模式）";
      u.className = "v2-op-badge" + (r.hasNeteaseCookie ? " is-high" : "");
    }
    if (d) {
      d.textContent = r.hasQqMusicCookie ? `已配置 (${r.qqMasked || "***"})` : "未配置（免登录模式）";
      d.className = "v2-op-badge" + (r.hasQqMusicCookie ? " is-high" : "");
    }
  } finally {
    if (typeof window !== "undefined")
      window.__musicHydratingForm = false;
  }
}
async function fetchMusicConfigStatus() {
  const e = await api("/api/music/status");
  if (!e?.ok)
    throw new Error(e?.error || "读取音乐配置失败");
  renderMusicConfigStatus(e);
  return e;
}
async function openMusicConfigPage() {
  const e = document.getElementById("v2FeatureHub");
  const n = document.getElementById("v2GroupProactivePage");
  const t = document.getElementById("v2OwnerProactivePage");
  const s = document.getElementById("v2MusicConfigPage");
  if (!e || !s)
    return;
  if (n)
    n.hidden = true;
  if (t) {
    stopOwnerProactiveTimers();
    t.hidden = true;
  }
  e.hidden = true;
  s.hidden = false;
  document.getElementById("v2MusicConfigBack")?.focus({ preventScroll: true });
  window.animateSubPanel?.(s);
  try {
    await fetchMusicConfigStatus();
  } catch (i) {
    showConsoleToast("❌ 读取音乐配置失败：" + (i?.message ?? i));
  }
}
function closeMusicConfigPage(e = true) {
  const n = document.getElementById("v2MusicConfigPage");
  const t = document.getElementById("v2FeatureHub");
  if (n)
    n.hidden = true;
  if (t)
    t.hidden = false;
  if (e && t) {
    renderV2FeatureHub();
    window.animateSubPanel?.(t);
    t.querySelector("[data-open-music-config]")?.focus({ preventScroll: true });
  }
}
document.getElementById("v2MusicConfigBack")?.addEventListener("click", () => closeMusicConfigPage());
document.getElementById("v2MusicMasterSwitch")?.addEventListener("change", async (e) => {
  const n = e.target;
  if (n.__lgSaving)
    return;
  const t = n.checked;
  n.__lgSaving = true;
  const s = n.closest("label.v2-switch");
  s?.classList.add("is-toggle-saving");
  try {
    const i = await api("/api/music/config", "POST", { enabled: t });
    if (!i?.ok)
      throw new Error(i?.error || "保存失败");
    renderMusicConfigStatus(i);
    showConsoleToast(t ? "✅ 已开启网易云 / QQ 音乐功能" : "⏸ 已关闭网易云 / QQ 音乐功能");
  } catch (i) {
    n.checked = !t;
    window.__lgToggleEngine?.syncInput?.(n);
    showConsoleToast("❌ 保存失败：" + (i?.message ?? i));
  } finally {
    n.__lgSaving = false;
    s?.classList.remove("is-toggle-saving");
  }
});
let __musicCfgAutoSaveTimer = null;
async function saveMusicConfigFromUi({ silentToast: e = false } = {}) {
  const n = document.getElementById("v2MusicSaveMsg");
  if (n)
    n.textContent = e ? "自动保存中…" : "保存中…";
  try {
    const t = String(document.getElementById("v2MusicClipSec")?.value ?? "").trim();
    const s = t === "" ? 0 : Math.round(Number(t));
    const i = !Number.isFinite(s) || s <= 0 ? 0 : Math.min(1800, Math.max(15, s));
    const o = await api("/api/music/config", "POST", {
      config: {
        defaultClipSec: i,
        preferPlatform: document.getElementById("v2MusicPreferPlatform")?.value || "auto",
        includeCover: document.getElementById("v2MusicIncludeCover")?.checked !== false,
        includeComments: document.getElementById("v2MusicIncludeComments")?.checked !== false
      }
    });
    if (!o?.ok)
      throw new Error(o?.error || "保存失败");
    renderMusicConfigStatus(o);
    if (n)
      n.textContent = "✅ 已自动保存并立即生效";
    if (typeof window !== "undefined" && window.__lgAppleMotion?.showAutoSaveWhisper) {
      window.__lgAppleMotion.showAutoSaveWhisper("section-social-v2");
    }
    if (!e)
      showConsoleToast("✅ 音乐试听与点歌参数已保存");
  } catch (t) {
    if (n)
      n.textContent = "❌ " + (t?.message ?? t);
    showConsoleToast("❌ 保存失败：" + (t?.message ?? t));
  }
}
document.getElementById("v2MusicSaveConfigBtn")?.addEventListener("click", () => {
  if (__musicCfgAutoSaveTimer) {
    clearTimeout(__musicCfgAutoSaveTimer);
    __musicCfgAutoSaveTimer = null;
  }
  void saveMusicConfigFromUi({ silentToast: false });
});
for (const e of ["v2MusicClipSec", "v2MusicPreferPlatform", "v2MusicIncludeCover", "v2MusicIncludeComments"]) {
  document.getElementById(e)?.addEventListener("change", () => {
    if (typeof window !== "undefined" && (window.__musicHydratingForm || window.__v2HydratingForm))
      return;
    if (__musicCfgAutoSaveTimer)
      clearTimeout(__musicCfgAutoSaveTimer);
    __musicCfgAutoSaveTimer = setTimeout(() => {
      __musicCfgAutoSaveTimer = null;
      void saveMusicConfigFromUi({ silentToast: true });
    }, 300);
  });
}
document.getElementById("v2MusicSaveNeBtn")?.addEventListener("click", async () => {
  const e = document.getElementById("v2MusicNeCookie");
  const n = String(e?.value || "").trim();
  if (!n) {
    showConsoleToast("⚠️ 请先粘贴网易云 MUSIC_U 或 Cookie");
    return;
  }
  try {
    const t = await api("/api/music/config", "POST", { neteaseCookie: n });
    if (!t?.ok)
      throw new Error(t?.error || "保存失败");
    if (e)
      e.value = "";
    renderMusicConfigStatus(t);
    showConsoleToast("✅ 网易云音乐 VIP 凭据已加密保存");
  } catch (t) {
    showConsoleToast("❌ 保存失败：" + (t?.message ?? t));
  }
});
document.getElementById("v2MusicClearNeBtn")?.addEventListener("click", async () => {
  try {
    const e = await api("/api/music/config", "POST", { neteaseCookie: "" });
    if (!e?.ok)
      throw new Error(e?.error || "清空失败");
    renderMusicConfigStatus(e);
    showConsoleToast("✅ 已清空网易云音乐凭据");
  } catch (e) {
    showConsoleToast("❌ 清空失败：" + (e?.message ?? e));
  }
});
document.getElementById("v2MusicSaveQqBtn")?.addEventListener("click", async () => {
  const e = document.getElementById("v2MusicQqCookie");
  const n = String(e?.value || "").trim();
  if (!n) {
    showConsoleToast("⚠️ 请先粘贴 QQ 音乐 Cookie");
    return;
  }
  try {
    const t = await api("/api/music/config", "POST", { qqMusicCookie: n });
    if (!t?.ok)
      throw new Error(t?.error || "保存失败");
    if (e)
      e.value = "";
    renderMusicConfigStatus(t);
    showConsoleToast("✅ QQ 音乐 VIP 凭据已加密保存");
  } catch (t) {
    showConsoleToast("❌ 保存失败：" + (t?.message ?? t));
  }
});
document.getElementById("v2MusicClearQqBtn")?.addEventListener("click", async () => {
  try {
    const e = await api("/api/music/config", "POST", { qqMusicCookie: "" });
    if (!e?.ok)
      throw new Error(e?.error || "清空失败");
    renderMusicConfigStatus(e);
    showConsoleToast("✅ 已清空 QQ 音乐凭据");
  } catch (e) {
    showConsoleToast("❌ 清空失败：" + (e?.message ?? e));
  }
});
document.getElementById("v2MusicTestBtn")?.addEventListener("click", async (e) => {
  const n = document.getElementById("v2MusicTestInput");
  const t = document.getElementById("v2MusicTestResult");
  const s = String(n?.value || "").trim();
  if (!s) {
    showConsoleToast("⚠️ 请输入要测试的歌曲链接或关键词");
    return;
  }
  const i = e.currentTarget;
  i.disabled = true;
  if (t)
    t.textContent = "正在解析歌曲详情、歌词与截取试听音轨…";
  try {
    const o = await api("/api/music/test", "POST", { target: s });
    if (!o?.ok)
      throw new Error(o?.error || "测试失败");
    const c = o.song || {};
    const a = o.audio || {};
    const l = [
      `🎵 [${c.platformName || c.platform}] 《${c.title}》 - ${c.artists}${c.album ? `（专辑：${c.album}）` : ""} [${c.durationFormatted || "--"}]${c.isVip ? " [VIP曲目]" : " [免费曲目]"}`,
      `🔗 链接：${c.shareUrl || "--"}`,
      `🎧 音轨状态：${a.available ? `✅ 已生成原生收听 MP3（${Math.round((a.bytes || 0) / 1024)}KB，${a.fullTrack ? "整首完整音轨" : `从 ${a.startSec || 0}s 截取 ${a.clipSec || 0}s`}${a.isTrialClip ? " · 官方试听段" : ""}）` : `⚠️ 无可播音轨（${a.status}）`}`,
      `📝 双语歌词：${o.lyricsPreview?.length ? `已获取（含翻译：${o.hasTranslation ? "是" : "否"}）` : "纯音乐或暂无歌词"} ｜ 热评：${o.hotCommentsCount || 0} 条`,
      ...o.lyricsPreview?.length ? ["--- 歌词前几行预览 ---", ...o.lyricsPreview] : []
    ];
    if (t)
      t.textContent = l.join("\n");
  } catch (o) {
    if (t)
      t.textContent = "❌ 解析失败：" + (o?.message ?? o);
  } finally {
    i.disabled = false;
  }
});
