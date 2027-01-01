var StudioMedia138;
(function(F) {
  const I = "/api/socialV2/config";
  const G = "/api/socialV2/generated-image-archive/";
  const l = 1048576;
  const g = (e) => document.getElementById(e);
  const v = (e) => g(e);
  const a = "studioGenArchive", i = "stickerCollect", s = "v2Media";
  const p = /* @__PURE__ */ new Map();
  let w = 0, M = 0, b = false, S = false, k = false;
  function f(e, t) {
    const n = g(e);
    if (n)
      n.textContent = t;
  }
  function x(e) {
    for (const t of ["studioGenArchiveSaveBtn", "studioGenArchivePruneBtn", "stickerCollectQualitySaveBtn", "v2MediaLimitsSaveBtn"]) {
      const n = g(t);
      if (n)
        n.disabled = e;
    }
    for (const t of y())
      t.disabled = e;
  }
  function y() {
    return Array.from(document.querySelectorAll("#studioGenImgArchiveDetails input,#stickerCollectQualityBox input,#section-media-limits input"));
  }
  function c(e, t, n, o = false) {
    const r = v(e);
    if (!r)
      return;
    const u = Number(t) > 0 ? Number(t) : n;
    r.value = o ? String(Number((u / l).toFixed(4))) : String(u);
    if (o)
      p.set(e, { display: r.value, bytes: u });
  }
  function d(e, t = false) {
    const n = v(e), o = p.get(e);
    if (o && n.value === o.display)
      return o.bytes;
    const r = n.valueAsNumber;
    if (!Number.isFinite(r) || r < Number(n.min) || r > Number(n.max) || !t && !Number.isInteger(r)) {
      throw new Error("请输入允许范围内的数值（" + n.min + " 至 " + n.max + "）");
    }
    return t ? Math.round(r * l) : r;
  }
  function E(e, t) {
    if (e === a) {
      const n = v(a + "Enabled");
      if (n)
        n.checked = t.enabled === true;
      c(a + "Days", t.retentionDays, 30);
      c(a + "IntervalH", t.cleanupIntervalHours, 24);
    } else if (e === i) {
      c(i + "MaxEdge", t.maxEdge, 1280);
      c(i + "MaxBytesMb", t.maxBytes, 2 * l, true);
      c(i + "GifMaxEdge", t.gifMaxEdge, 480);
      c(i + "GifMaxBytesMb", t.gifMaxBytes, Number(t.maxBytes) || 2 * l, true);
      f(i + "EffectiveLine", "静图和动图独立设置。压缩失败或 ffmpeg 不可用时可能保留超限原图。");
    } else {
      c(s + "MaxBytesMb", t.maxBytes, 8 * l, true);
      c(s + "MaxLongEdge", t.maxLongEdge, 1280);
      c(s + "GifFrames", t.gifFrames, 6);
    }
  }
  function N(e) {
    const t = e.lastCleanupAt ? new Date(e.lastCleanupAt).toLocaleString() : "尚未执行";
    f(a + "Stats", "已归档 " + (Number(e.count) || 0) + " 张 · " + ((Number(e.totalBytes) || 0) / l).toFixed(2) + " MiB · 上次清理 " + t);
  }
  async function h() {
    if (!g(a + "Stats"))
      return;
    const e = ++M;
    try {
      const t = await api(G + "status");
      if (!t?.ok)
        throw new Error("读取失败");
      if (e === M)
        N(t);
    } catch {
      if (e === M)
        f(a + "Stats", "归档统计暂不可用");
    }
  }
  const m = [a + "Msg", i + "QualityMsg", s + "LimitsMsg"];
  function D(e) {
    return Boolean(e?.ok && e.config && typeof e.config === "object" && !Array.isArray(e.config));
  }
  async function A() {
    if (b || k || !y().length)
      return;
    const e = ++w;
    S = false;
    x(true);
    try {
      const t = await api(I);
      if (e !== w)
        return;
      if (!D(t))
        throw new Error("配置不可用");
      E(a, t.config.media?.generatedImageArchive ?? {});
      E(i, t.config.sticker?.collect ?? {});
      E(s, t.config.media ?? {});
      for (const n of m)
        f(n, "已读取当前设置");
      S = true;
      x(false);
      void h();
    } catch {
      if (e === w)
        for (const t of m)
          f(t, "配置读取失败，已禁用保存。请重新打开此页重试。");
    }
  }
  function B(e, t, n) {
    g(e)?.addEventListener("click", async () => {
      if (b || !S)
        return;
      b = true;
      x(true);
      f(t, "处理中…");
      try {
        f(t, await n());
      } catch (o) {
        f(t, o instanceof Error ? o.message : "操作失败");
      } finally {
        b = false;
        x(false);
      }
    });
  }
  async function L(e, t) {
    const n = e === i ? { sticker: { collect: t } } : { media: e === a ? { generatedImageArchive: t } : t };
    const o = await api(I, "POST", n);
    if (!o?.ok)
      throw new Error(o?.error || "保存失败");
    const r = e === i ? o.config?.sticker?.collect : e === a ? o.config?.media?.generatedImageArchive : o.config?.media;
    E(e, { ...t, ...r });
    for (const u of y())
      if (u.id.startsWith(e))
        delete u.dataset.pending;
    k = Array.from(y()).some((u) => u.dataset.pending);
    if (e === a)
      void h();
    return "设置已保存";
  }
  function C() {
    for (const e of y())
      e.addEventListener("input", () => {
        k = true;
        e.dataset.pending = "1";
        p.delete(e.id);
      });
    B(a + "SaveBtn", m[0], () => L(a, {
      enabled: v(a + "Enabled").checked,
      retentionDays: d(a + "Days"),
      cleanupIntervalHours: d(a + "IntervalH")
    }));
    B(i + "QualitySaveBtn", m[1], () => L(i, {
      maxEdge: d(i + "MaxEdge"),
      maxBytes: d(i + "MaxBytesMb", true),
      gifMaxEdge: d(i + "GifMaxEdge"),
      gifMaxBytes: d(i + "GifMaxBytesMb", true)
    }));
    B(s + "LimitsSaveBtn", m[2], () => L(s, {
      maxBytes: d(s + "MaxBytesMb", true),
      maxLongEdge: d(s + "MaxLongEdge"),
      gifFrames: d(s + "GifFrames")
    }));
    B(a + "PruneBtn", m[0], async () => {
      ++M;
      const e = await api(G + "prune", "POST", {});
      if (!e?.ok)
        throw new Error(e?.error || "清理失败");
      if (e.stats)
        N(e.stats);
      else
        void h();
      return "已清理过期图片 " + ((e.removed || 0) + (e.removedOrphans || 0)) + " 张";
    });
    Object.assign(window, { loadMediaAndStickerQualityConfig: A, loadGenImgArchiveStatus: h });
    document.addEventListener("click", (e) => {
      if (e.target instanceof Element && e.target.closest('[data-view="operations"],[data-persona-tab="studio"],[data-persona-tab="stickers"],[data-jump-target="section-maintenance"]'))
        void A();
    });
    void A();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", C);
  else
    C();
})(StudioMedia138 || (StudioMedia138 = {}));
