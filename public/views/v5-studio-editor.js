function buildRefImageSrc(e) {
  const t = typeof window !== "undefined" ? window.__CAT_SIDECAR__ || null : null;
  const a = t && t.consoleToken || (typeof safeStorageGet === "function" ? safeStorageGet("consoleToken") : "") || "";
  const i = new URLSearchParams({ id: String(e || "") });
  if (a)
    i.set("token", a);
  return `/api/ref-images/image?${i.toString()}`;
}
function attachRefImageThumb(e, t) {
  if (!e || !t)
    return;
  e.dataset.refId = String(t);
  const a = refImageDataUrlCache.get(t);
  if (a) {
    e.src = a;
    return;
  }
  const i = () => {
    if (e.dataset.fallbackTried === "1")
      return;
    e.dataset.fallbackTried = "1";
    let o = refImageInflightMap.get(t);
    if (!o) {
      o = fetchChunkedImageDataUrl(`/api/ref-images/image?id=${encodeURIComponent(t)}&format=json`).finally(() => {
        refImageInflightMap.delete(t);
      });
      refImageInflightMap.set(t, o);
    }
    void o.then((n) => {
      if (n?.ok && n.dataUrl) {
        if (refImageDataUrlCache.size >= 120) {
          const s = refImageDataUrlCache.keys().next().value;
          if (s !== void 0)
            refImageDataUrlCache.delete(s);
        }
        refImageDataUrlCache.set(t, n.dataUrl);
        if (e.dataset.refId === String(t)) {
          e.src = n.dataUrl;
        }
      }
    }).catch((n) => {
      if (n?.name !== "AbortError")
        globalThis.noteFallback?.("v5-studio-editor:preview:studioImage");
    });
  };
  if (window.__CAT_MCP_APP__) {
    i();
    return;
  }
  e.addEventListener("error", i, { once: true });
  e.src = buildRefImageSrc(t);
}
function createStudioActions(e, t) {
  const a = document.createElement("div");
  a.className = "row ref-img-ops";
  if ((e.category || "character") === "character" && !t && !e.missing) {
    const s = document.createElement("button");
    s.type = "button";
    s.className = "small";
    s.textContent = "⭐ 设为主角";
    s.title = "设为猫猫本人主设图，看图秒认与自拍均使用此图";
    s.addEventListener("click", async () => {
      s.disabled = true;
      try {
        const d = await api("/api/ref-images/set-self", "POST", { id: e.id });
        if (d?.ok) {
          showConsoleToast(`⭐ 已将「${e.name}」设为猫猫本人主设图`);
          void loadRefImages();
        } else {
          showConsoleToast("❌ " + (d?.error || "设置失败"));
        }
      } finally {
        s.disabled = false;
      }
    });
    a.appendChild(s);
  }
  if ((e.category || "character") !== "outfit" && !e.missing) {
    const s = document.createElement("button");
    s.type = "button";
    s.className = "small";
    s.textContent = studioOutfitAction.label;
    s.title = "从这张图中剥离人物与背景，单独提取纯白底服饰参考图";
    s.addEventListener("click", () => {
      refOutfitSourceRefId = e.id;
      refOutfitPendingDataUrl = "";
      refOutfitPendingFileName = "";
      const d = studioNode("refOutfitSourceLabel");
      const f = studioNode("refOutfitClearSourceBtn");
      const u = studioNode("refOutfitName");
      const l = studioNode("refOutfitTags");
      const r = studioNode("refOutfitExtractDetails");
      if (d)
        d.textContent = `📚 库内原图：${e.name || e.id}`;
      if (f)
        f.hidden = false;
      if (u && !u.value.trim())
        u.value = `${e.name || "同款"}·套装`;
      if (l && !l.value.trim())
        l.value = Array.isArray(e.tags) && e.tags.length ? e.tags.slice(0, 3).join(", ") : "";
      if (r) {
        r.open = true;
        r.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
    a.appendChild(s);
  }
  const i = document.createElement("button");
  i.type = "button";
  i.className = "small";
  i.textContent = e.enabled !== false ? "⏸ 停用" : "▶ 启用";
  i.addEventListener("click", async () => {
    i.disabled = true;
    try {
      const s = await api("/api/ref-images/update", "POST", { id: e.id, enabled: e.enabled === false });
      if (s?.ok)
        void loadRefImages();
      else
        showConsoleToast("❌ " + (s?.error || "操作失败"));
    } finally {
      i.disabled = false;
    }
  });
  const o = document.createElement("button");
  o.type = "button";
  o.className = "small";
  o.textContent = "✎ 改标签";
  o.addEventListener("click", async () => {
    const s = await uiPrompt(`修改「${e.name}」的触发标签（逗号或空格分隔）：`, Array.isArray(e.tags) ? e.tags.join(", ") : "");
    if (s === null)
      return;
    const d = await uiPrompt(`修改「${e.name}」的参考说明（可留空）：`, e.note || "");
    if (d === null)
      return;
    const f = await api("/api/ref-images/update", "POST", { id: e.id, tags: s, note: d });
    if (f?.ok) {
      showConsoleToast("✅ 参考图信息已更新");
      void loadRefImages();
    } else {
      showConsoleToast("❌ " + (f?.error || "更新失败"));
    }
  });
  const n = document.createElement("button");
  n.type = "button";
  n.className = "small is-subtle-danger";
  n.textContent = "删除";
  n.title = "删除此参考图";
  n.addEventListener("click", async () => {
    if (!await uiConfirm(`确定删除画图参考图「${e.name || e.id}」吗？`))
      return;
    n.disabled = true;
    try {
      const s = await api("/api/ref-images/delete", "POST", { id: e.id });
      if (s?.ok) {
        refImageDataUrlCache.delete(e.id);
        showConsoleToast("🗑 已删除参考图");
        void loadRefImages();
      } else {
        showConsoleToast("❌ " + (s?.error || "删除失败"));
      }
    } finally {
      n.disabled = false;
    }
  });
  a.append(i, o, n);
  return a;
}
async function loadRefImages() {
  const e = studioNode("refImageGrid");
  if (!e)
    return;
  void loadAgyStudioConfig();
  try {
    const t = await api("/api/ref-images");
    if (t?.ok) {
      renderRefImages(t.items, { total: t.total, enabledCount: t.enabledCount });
    } else {
      e.innerHTML = `<div class="meta err">加载参考图失败：${esc(t?.error || "未知错误")}</div>`;
    }
  } catch (t) {
    e.innerHTML = `<div class="meta err">加载参考图失败：${esc(t?.message ?? t)}</div>`;
  }
}
studioNode("refImageCatTabs")?.addEventListener("click", (e) => {
  const t = e.target?.closest?.("[data-ref-cat]");
  if (!t)
    return;
  refImageCurrentFilterCat = t.dataset.refCat || "all";
  renderRefImages(refImageLastPayload.items, refImageLastPayload);
});
studioNode("refImageResetSelfBtn")?.addEventListener("click", async function() {
  this.disabled = true;
  try {
    const e = await api("/api/ref-images/set-self", "POST", { id: "" });
    if (e?.ok) {
      showConsoleToast("✅ 已恢复插件内置默认猫猫形象");
      await loadRefImages();
    } else {
      showConsoleToast("❌ " + (e?.error || "恢复失败"));
    }
  } finally {
    this.disabled = false;
  }
});
studioNode("studioIgSavingsBtn")?.addEventListener("click", () => {
  const e = { CooldownSec: 180, HourlyLimit: 3, MemberDailyLimit: 2, GlobalDailyLimit: 10 };
  for (const [t, a] of Object.entries(e)) {
    const i = studioNode(`studioIg${t}`);
    if (!i)
      continue;
    const o = Number(i.value);
    const n = t === "CooldownSec" ? o > a : o > 0 && o < a;
    if (!n)
      i.value = String(a);
  }
  showConsoleToast("已填入节省预设，点击「保存工作室设置」后生效");
});
studioNode("studioBackgroundDrawing")?.addEventListener("change", function() {
  this.dataset.edited = "1";
});
studioNode("studioSaveCfgBtn")?.addEventListener("click", async function() {
  const e = studioNode("studioCfgMsg");
  this.disabled = true;
  if (e) {
    e.textContent = "保存中…";
    e.className = "meta";
  }
  try {
    const t = {
      autoSelfRefInImages: studioNode("studioAutoSelfRef")?.checked !== false,
      backgroundDrawing: studioNode("studioBackgroundDrawing")?.checked === true,
      fallbackCli: studioNode("studioFallbackCli")?.checked === true,
      fallbackApi: studioNode("studioFallbackApi")?.checked === true,
      provider: studioNode("studioProvider")?.value || "agy-native",
      proactiveStrategy: studioNode("studioProactiveStrategy")?.value || "on_request",
      apiBaseUrl: studioNode("studioApiBaseUrl")?.value?.trim() || "",
      model: studioNode("studioModel")?.value?.trim() || "gpt-image-2.6-flare",
      comfyuiBaseUrl: studioNode("studioComfyBaseUrl")?.value?.trim() || "http://127.0.0.1:8188",
      comfyuiCheckpoint: studioNode("studioComfyCheckpoint")?.value?.trim() || "",
      comfyuiSteps: Number(studioNode("studioComfySteps")?.value || 20),
      comfyuiCfg: Number(studioNode("studioComfyCfg")?.value || 7),
      comfyuiNegativePrompt: studioNode("studioComfyNegPrompt")?.value?.trim() ?? "",
      comfyuiWorkflowJson: studioNode("studioComfyWorkflowJson")?.value?.trim() || "",
      imagegenGuard: {
        whitelistEnabled: studioNode("studioIgWhitelistEnabled")?.checked === true,
        ownerExempt: studioNode("studioIgOwnerExempt")?.checked !== false,
        allowGroups: studioNode("studioIgAllowGroups")?.value || "",
        allowPrivate: studioNode("studioIgAllowPrivate")?.value || "",
        sessionCooldownSec: Number(studioNode("studioIgCooldownSec")?.value || 0),
        sessionHourlyLimit: Number(studioNode("studioIgHourlyLimit")?.value || 0),
        globalDailyLimit: Number(studioNode("studioIgGlobalDailyLimit")?.value || 0),
        groupMemberDailyLimit: Number(studioNode("studioIgMemberDailyLimit")?.value || 0),
        perGroupUserLimits: studioNode("studioIgPerGroupUserLimits")?.value || ""
      }
    };
    if (t.provider === "vertex-gemini") {
      t.vertexModel = studioNode("studioVertexModel")?.value?.trim() || "gemini-3.1-flash-image";
    }
    const a = studioNode("studioApiKey")?.value?.trim() || "";
    if (a)
      t.apiKey = a;
    const i = await api("/api/ref-images/studio-config", "POST", t);
    if (i?.ok) {
      if (e) {
        e.textContent = "✅ 工作室设置已保存并生效";
        e.className = "meta ok";
      }
      const background = studioNode("studioBackgroundDrawing");
      if (background && background.checked === t.backgroundDrawing)
        delete background.dataset.edited;
      showConsoleToast("✅ AGY 生图工作室设置已保存");
      await loadAgyStudioConfig();
    } else if (e) {
      e.textContent = "❌ " + (i?.error || "保存失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
studioNode("refImageRefreshBtn")?.addEventListener("click", () => void loadRefImages());
studioNode("refImagePickBtn")?.addEventListener("click", () => {
  studioNode("refImageFileInput")?.click();
});
studioNode("refImageFileInput")?.addEventListener("change", async (e) => {
  const t = e.target?.files?.[0];
  if (!t)
    return;
  const a = studioNode("refImageMsg");
  const i = studioNode("refImagePickedName");
  try {
    if (t.size > 8 * 1024 * 1024) {
      if (a) {
        a.textContent = "❌ 单张参考图不能超过 8MB";
        a.className = "meta err";
      }
      return;
    }
    refImagePendingDataUrl = await readFileAsDataUrl(t);
    refImagePendingFileName = t.name || "ref.png";
    if (i)
      i.textContent = `${refImagePendingFileName} (${Math.max(1, Math.round(t.size / 1024))}KB)`;
    const o = studioNode("refImageName");
    if (o && !o.value.trim()) {
      o.value = refImagePendingFileName.replace(/\.[^.]+$/, "").slice(0, 40);
    }
    if (a) {
      a.textContent = "";
      a.className = "meta";
    }
  } catch (o) {
    if (a) {
      a.textContent = "❌ 读取图片失败：" + (o?.message ?? o);
      a.className = "meta err";
    }
  }
});
studioNode("refImageAddBtn")?.addEventListener("click", async function() {
  const e = studioNode("refImageMsg");
  const t = studioNode("refImageName");
  const a = studioNode("refImageTags");
  const i = studioNode("refImageNote");
  const o = studioNode("refImageCategory");
  const n = studioNode("refImageIsSelf");
  const s = studioNode("refImagePickedName");
  const d = studioNode("refImageFileInput");
  if (!refImagePendingDataUrl) {
    if (e) {
      e.textContent = "⚠ 请先点击「选择图片」选一张 PNG/JPG/WEBP 参考图";
      e.className = "meta err";
    }
    return;
  }
  const f = a?.value?.trim() || "";
  const u = t?.value?.trim() || "";
  if (!f && !u) {
    if (e) {
      e.textContent = "⚠ 请至少填写名称或一个触发标签";
      e.className = "meta err";
    }
    return;
  }
  this.disabled = true;
  if (e) {
    e.textContent = "上传中…";
    e.className = "meta";
  }
  try {
    const l = await api("/api/ref-images", "POST", {
      name: u,
      category: o?.value || "character",
      isSelf: n?.checked === true,
      tags: f,
      note: i?.value?.trim() || "",
      dataBase64: refImagePendingDataUrl,
      fileName: refImagePendingFileName
    });
    if (l?.ok) {
      refImagePendingDataUrl = "";
      refImagePendingFileName = "";
      if (d)
        d.value = "";
      if (s)
        s.textContent = "未选文件";
      if (t)
        t.value = "";
      if (a)
        a.value = "";
      if (i)
        i.value = "";
      if (n)
        n.checked = false;
      if (e) {
        e.textContent = `✅ 已添加参考图「${l.item?.name || ""}」`;
        e.className = "meta ok";
      }
      showConsoleToast("🎨 已添加到 AGY 生图工作室");
      await loadRefImages();
    } else if (e) {
      e.textContent = "❌ " + (l?.error || "上传失败");
      e.className = "meta err";
    }
  } catch (l) {
    if (e) {
      e.textContent = "❌ " + (l?.message ?? l);
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
studioNode("refImageTestBtn")?.addEventListener("click", async function() {
  const e = studioNode("refImageTestInput")?.value?.trim() || "";
  const t = studioNode("refImageTestResult");
  if (!e) {
    if (t)
      t.textContent = "请输入测试描述词";
    return;
  }
  this.disabled = true;
  try {
    const a = await api("/api/ref-images/test-match", "POST", { text: e });
    if (a?.ok) {
      const i = Array.isArray(a.items) ? a.items : [];
      if (t) {
        t.textContent = i.length ? "✅ 将自动参考：" + i.map((o) => `${o.name}(${(o.matchedTags || []).join("/")})`).join("、") : "未命中任何已启用的参考图";
      }
    } else if (t) {
      t.textContent = "❌ " + (a?.error || "试测失败");
    }
  } finally {
    this.disabled = false;
  }
});
function clearRefOutfitSourceSelection() {
  refOutfitSourceRefId = "";
  refOutfitPendingDataUrl = "";
  refOutfitPendingFileName = "";
  const e = studioNode("refOutfitFileInput");
  const t = studioNode("refOutfitSourceLabel");
  const a = studioNode("refOutfitClearSourceBtn");
  if (e)
    e.value = "";
  if (t)
    t.textContent = "未选择源图";
  if (a)
    a.hidden = true;
}
studioNode("refOutfitPickBtn")?.addEventListener("click", () => {
  studioNode("refOutfitFileInput")?.click();
});
studioNode("refOutfitClearSourceBtn")?.addEventListener("click", clearRefOutfitSourceSelection);
studioNode("refOutfitFileInput")?.addEventListener("change", async (e) => {
  const t = e.target?.files?.[0];
  if (!t)
    return;
  const a = studioNode("refOutfitMsg");
  const i = studioNode("refOutfitSourceLabel");
  const o = studioNode("refOutfitClearSourceBtn");
  try {
    if (t.size > 10 * 1024 * 1024) {
      if (a) {
        a.textContent = "❌ 原图不能超过 10MB";
        a.className = "meta err";
      }
      return;
    }
    refOutfitPendingDataUrl = await readFileAsDataUrl(t);
    refOutfitPendingFileName = t.name || "outfit-src.png";
    refOutfitSourceRefId = "";
    if (i)
      i.textContent = `${refOutfitPendingFileName} (${Math.max(1, Math.round(t.size / 1024))}KB)`;
    if (o)
      o.hidden = false;
    const n = studioNode("refOutfitName");
    if (n && !n.value.trim()) {
      n.value = `${refOutfitPendingFileName.replace(/\.[^.]+$/, "").slice(0, 32)}·套装`;
    }
    if (a) {
      a.textContent = "";
      a.className = "meta";
    }
  } catch (n) {
    if (a) {
      a.textContent = "❌ 读取图片失败：" + (n?.message ?? n);
      a.className = "meta err";
    }
  }
});
studioNode("refOutfitExtractBtn")?.addEventListener("click", async function() {
  const e = studioNode("refOutfitMsg");
  const t = studioNode("refOutfitResultWrap");
  const a = studioNode("refOutfitPreviewImg");
  const i = studioNode("refOutfitResultInfo");
  const o = studioNode("refOutfitSaveBtn");
  if (!refOutfitSourceRefId && !refOutfitPendingDataUrl) {
    if (e) {
      e.textContent = "⚠ 请先选择一张人物穿搭图，或点击下方卡片上的「👗 扒衣」";
      e.className = "meta err";
    }
    return;
  }
  const n = studioNode("refOutfitStyle")?.value || "flatlay";
  const s = studioNode("refOutfitName")?.value?.trim() || "";
  const d = studioNode("refOutfitTags")?.value?.trim() || "";
  const f = studioNode("refOutfitExtraHint")?.value?.trim() || "";
  const u = studioNode("refOutfitIncludeAcc")?.checked !== false;
  const l = studioNode("refOutfitAutoSave")?.checked !== false;
  this.disabled = true;
  if (e) {
    e.textContent = "⏳ 正在剥离人物背景并生成纯白底服饰参考图…";
    e.className = "meta";
  }
  try {
    const r = await api(studioOutfitAction.endpoint, "POST", {
      ...refOutfitSourceRefId ? { sourceRefId: refOutfitSourceRefId } : { dataBase64: refOutfitPendingDataUrl, fileName: refOutfitPendingFileName },
      style: n,
      name: s,
      tags: d,
      extraHint: f,
      includeAccessories: u,
      autoSave: l,
      omitLargeInlinePreview: Boolean(window.__CAT_MCP_APP__ && l)
    });
    if (!r?.ok) {
      if (e) {
        e.textContent = "❌ " + (r?.error || "提取失败");
        e.className = "meta err";
      }
      return;
    }
    if (t)
      t.hidden = false;
    if (a) {
      if (r.previewDataUrl) {
        a.src = r.previewDataUrl;
      } else if (r.item?.id) {
        a.dataset.fallbackTried = "";
        attachRefImageThumb(a, r.item.id);
      }
    }
    const c = r.engineLabel || "";
    if (r.saved) {
      refOutfitPreviewPayload = null;
      if (o)
        o.hidden = true;
      const m = Array.isArray(r.item?.tags) ? r.item.tags.join(", ") : "";
      if (i)
        i.textContent = `✅ 已存进「👗 服饰」库：${r.item?.name || ""} · 触发标签：${m || "无"} · 引擎：${c}`;
      if (e) {
        e.textContent = `✅ 提取并入库完成（${c}），生图时提到标签即可直接换装调用！`;
        e.className = "meta ok";
      }
      showConsoleToast("👗 服饰提取完成并已入库");
      clearRefOutfitSourceSelection();
      await loadRefImages();
    } else {
      refOutfitPreviewPayload = {
        dataBase64: r.previewDataUrl,
        name: r.suggestedName || s || "提取服饰",
        tags: Array.isArray(r.suggestedTags) ? r.suggestedTags.join(", ") : d,
        note: r.suggestedNote || ""
      };
      if (o)
        o.hidden = false;
      if (i)
        i.textContent = `已生成纯白底服饰预览（引擎：${c}），确认无误可点右侧按钮存进「👗 服饰」库。`;
      if (e) {
        e.textContent = "✅ 预览已生成，可检查效果后点击保存入库";
        e.className = "meta ok";
      }
    }
  } catch (r) {
    if (e) {
      e.textContent = "❌ " + (r?.message ?? r);
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
studioNode("refOutfitSaveBtn")?.addEventListener("click", async function() {
  if (!refOutfitPreviewPayload?.dataBase64)
    return;
  const e = studioNode("refOutfitMsg");
  const t = studioNode("refOutfitResultInfo");
  const a = studioNode("refOutfitName")?.value?.trim() || refOutfitPreviewPayload.name;
  const i = studioNode("refOutfitTags")?.value?.trim() || refOutfitPreviewPayload.tags;
  this.disabled = true;
  try {
    const o = await api("/api/ref-images", "POST", {
      name: a,
      category: "outfit",
      isSelf: false,
      tags: i,
      note: refOutfitPreviewPayload.note,
      dataBase64: refOutfitPreviewPayload.dataBase64,
      fileName: "outfit-extracted.png"
    });
    if (o?.ok) {
      refOutfitPreviewPayload = null;
      this.hidden = true;
      if (t)
        t.textContent = `✅ 已保存为「👗 服饰」：${o.item?.name || ""}`;
      if (e) {
        e.textContent = "✅ 已存入「👗 服饰」库，后续生图提到对应标签即可调用";
        e.className = "meta ok";
      }
      showConsoleToast("👗 已存入服饰库");
      clearRefOutfitSourceSelection();
      await loadRefImages();
    } else if (e) {
      e.textContent = "❌ " + (o?.error || "保存失败");
      e.className = "meta err";
    }
  } finally {
    this.disabled = false;
  }
});
