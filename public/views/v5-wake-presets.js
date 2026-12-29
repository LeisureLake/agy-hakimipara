async function saveV2CustomPreset({ silent: t = false, id: s = "", name: e = "", createNew: o = false, setActive: i = true } = {}) {
  try {
    if (!t && typeof v2Dirty !== "undefined" && v2Dirty.size > 0 && typeof saveV2Config === "function") {
      await saveV2Config({ preserveActivePreset: true });
    }
    const a = { action: "save", setActive: i };
    if (s)
      a.id = s;
    if (e)
      a.name = e;
    if (o)
      a.createNew = true;
    const r = await api("/api/socialV2/custom-preset", "POST", a);
    if (r && r.ok) {
      if (typeof renderV2CustomPresetsList === "function") {
        renderV2CustomPresetsList(r.customPresets, r.customPreset || null);
      } else if (typeof renderV2CustomPresetCard === "function") {
        renderV2CustomPresetCard(r.customPreset || null, r.customPresets);
      }
      if (typeof syncV2PresetCards === "function" && !t && i) {
        syncV2PresetCards(r.activePreset || (r.preset?.id ? `custom:${r.preset.id}` : "custom"));
      }
      if (!t) {
        const n = r.preset?.name || e || "自定义预设";
        const l = presetNode("v2EcoPresetMsg");
        if (l) {
          l.textContent = o ? `✅ 已新建并启用场景预设「${n}」（日常微调设置不会覆盖它）` : `✅ 已用当前页面设置更新预设「${n}」`;
          l.className = "meta ok";
        }
        showConsoleToast(o ? `✅ 已保存新预设「${n}」` : `✅ 已更新预设「${n}」`);
      }
      return true;
    }
    if (!t)
      showConsoleToast("❌ 保存场景预设失败：" + (r?.error || "未知错误"));
  } catch (a) {
    if (!t)
      showConsoleToast("❌ 保存场景预设失败：" + (a?.message ?? a));
  }
  return false;
}
async function applyV2CustomPresetById(t = "") {
  if (v2PresetApplying)
    return;
  v2PresetApplying = true;
  if (typeof syncV2PresetCards === "function") {
    syncV2PresetCards(t ? `custom:${t}` : "custom");
  }
  try {
    const s = { action: "apply", forceSyncSessions: true };
    if (t)
      s.id = t;
    const e = await api("/api/socialV2/custom-preset", "POST", s);
    if (e && e.ok) {
      if (typeof loadV2Config === "function")
        await loadV2Config();
      if (typeof v2Dirty !== "undefined" && typeof syncV2SaveBar === "function") {
        v2Dirty.clear();
        syncV2SaveBar();
      }
      if (typeof renderV2WakeMonitor === "function")
        void renderV2WakeMonitor();
      if (typeof refreshSlang === "function")
        void Promise.resolve(refreshSlang()).catch((n) => {
          if (n?.name !== "AbortError")
            globalThis.noteFallback?.("v5-wake-presets:refresh:slang");
        });
      if (typeof refreshV2HubSlangCfg === "function")
        void Promise.resolve(refreshV2HubSlangCfg()).catch((n) => {
          if (n?.name !== "AbortError")
            globalThis.noteFallback?.("v5-wake-presets:refresh:slangConfig");
        });
      void Promise.resolve(refresh()).catch((n) => {
        if (n?.name !== "AbortError")
          globalThis.noteFallback?.("v5-wake-presets:refresh:wakePreset");
      });
      const o = e.activePreset || (t ? `custom:${t}` : "custom");
      if (typeof syncV2PresetCards === "function")
        syncV2PresetCards(o);
      if (typeof updateV2PromptOverheadCard === "function")
        updateV2PromptOverheadCard();
      const i = e.preset?.name || "自定义预设";
      const a = e.forceSyncedCount ? `（已刷新 ${e.forceSyncedCount} 个存量会话）` : "";
      const r = presetNode("v2EcoPresetMsg");
      if (r) {
        r.textContent = `✅ 已切换至预设「${i}」${a}`;
        r.className = "meta ok";
      }
      showConsoleToast(`✅ 已切换至「${i}」${a}`);
    } else {
      if (typeof loadV2Config === "function")
        await loadV2Config();
      showConsoleToast("❌ 切换预设失败：" + (e?.error || "未知错误"));
    }
  } catch (s) {
    if (typeof loadV2Config === "function")
      await loadV2Config();
    showConsoleToast("❌ 切换预设失败：" + (s?.message ?? s));
  } finally {
    v2PresetApplying = false;
  }
}
async function renameV2CustomPresetById(t, s) {
  const e = String(s || "").trim();
  if (!t || !e) {
    showConsoleToast("请输入预设名称");
    return false;
  }
  try {
    const o = await api("/api/socialV2/custom-preset", "POST", { action: "rename", id: t, name: e });
    if (o && o.ok) {
      if (typeof renderV2CustomPresetsList === "function") {
        renderV2CustomPresetsList(o.customPresets, o.customPreset || null);
      }
      if (typeof syncV2PresetCards === "function") {
        syncV2PresetCards(o.activePreset || "");
      }
      showConsoleToast(`✅ 已重命名为「${o.preset?.name || e}」`);
      return true;
    }
    showConsoleToast("❌ 重命名失败：" + (o?.error || "未知错误"));
  } catch (o) {
    showConsoleToast("❌ 重命名失败：" + (o?.message ?? o));
  }
  return false;
}
async function deleteV2CustomPresetById(t) {
  if (!t)
    return false;
  try {
    const s = await api("/api/socialV2/custom-preset", "POST", { action: "delete", id: t });
    if (s && s.ok) {
      if (typeof renderV2CustomPresetsList === "function") {
        renderV2CustomPresetsList(s.customPresets, s.customPreset || null);
      }
      if (typeof syncV2PresetCards === "function") {
        syncV2PresetCards(s.activePreset || "");
      }
      const e = presetNode("v2EcoPresetMsg");
      if (e) {
        e.textContent = "🗑️ 已删除该自定义场景预设";
        e.className = "meta";
      }
      showConsoleToast("🗑️ 已删除自定义预设");
      return true;
    }
    showConsoleToast("❌ 删除预设失败：" + (s?.error || "未知错误"));
  } catch (s) {
    showConsoleToast("❌ 删除预设失败：" + (s?.message ?? s));
  }
  return false;
}
async function submitV2PresetEditor() {
  const t = presetNode("v2PresetNameInput");
  const s = String(t?.value || "").trim();
  if (!s) {
    showConsoleToast("请先输入场景预设名称");
    t?.focus();
    return;
  }
  let e = false;
  if (v2PresetEditorState.mode === "rename" && v2PresetEditorState.id) {
    e = await renameV2CustomPresetById(v2PresetEditorState.id, s);
  } else {
    e = await saveV2CustomPreset({ silent: false, name: s, createNew: true, setActive: true });
  }
  if (e)
    closeV2PresetEditor();
}
async function backupWakePreset() {
  let t = false;
  let s = typeof v2CustomPresetsCache !== "undefined" && Array.isArray(v2CustomPresetsCache) && v2CustomPresetsCache.length > 0 || typeof v2CustomPresetCache !== "undefined" && Boolean(v2CustomPresetCache);
  if (!s && (typeof v2ConfigLoadedOnce === "undefined" || !v2ConfigLoadedOnce)) {
    try {
      const e = await api("/api/socialV2/config");
      const o = e?.config?.customPresets;
      if (Array.isArray(o) && o.length > 0 || e?.config?.customPreset) {
        s = true;
        if (typeof renderV2CustomPresetsList === "function") {
          renderV2CustomPresetsList(o, e?.config?.customPreset || null);
        }
      }
    } catch {
      globalThis.noteFallback?.("onboarding-presets-and-doctor:fallback:applyV2WakeEcoPreset.api");
    }
  }
  if (!s) {
    t = await saveV2CustomPreset({
      silent: true,
      name: "初始备份",
      createNew: true,
      setActive: false
    });
  }
  return t;
}
async function applyV2WakeEcoPreset(t) {
  if (v2PresetApplying)
    return;
  if (t === "custom") {
    const o = presetNode("v2CustomPresetCard");
    const i = typeof v2CustomPresetsCache !== "undefined" && Array.isArray(v2CustomPresetsCache) ? v2CustomPresetsCache : [];
    const a = i.length > 0 || typeof v2CustomPresetCache !== "undefined" && Boolean(v2CustomPresetCache);
    if (!a || o?.dataset?.manualTuning === "1") {
      openV2PresetEditor({ mode: "create" });
      return;
    }
    const r = i[0]?.id || "";
    await applyV2CustomPresetById(r);
    return;
  }
  const s = getWakePresets();
  const e = s[t];
  if (!e)
    return;
  cancelWakeEdits();
  v2PresetApplying = true;
  if (typeof syncV2PresetCards === "function") {
    syncV2PresetCards(t);
  }
  try {
    const o = await backupWakePreset();
    if (lastKnownStatus && lastKnownStatus.mode !== "reserved2" && (t === "eco" || t === "full")) {
      await api("/api/mode", "POST", { mode: "reserved2" });
    }
    await applyWakeSlangSettings(e);
    const i = "推荐一步省流收尾：发言时在 qq_send_message 中直接传入 throughSeq（及可选 stickerId）一步完成回复与已读收尾；不发言则直接调用 qq_mark_read(throughSeq) 结束回合。潜水建议设 infinite: true，保留 @/名字/关键词/拍一拍唤醒。";
    const a = {
      enabled: true,
      activePreset: t,
      wake: { ...e.wake, recommendedHint: i },
      proactive: e.proactive,
      forceSyncSessions: true
    };
    if (e.provideRecommendations !== void 0) {
      a.provideRecommendations = e.provideRecommendations;
    }
    if (e.sticker) {
      a.sticker = e.sticker;
    }
    if (e.smartChime) {
      a.smartChime = e.smartChime;
    }
    if (e.send) {
      a.send = e.send;
    }
    if (e.enableAllTools) {
      const n = {};
      document.querySelectorAll("[data-v2-tool]").forEach((l) => {
        const c = l.dataset.v2Tool;
        if (!c)
          return;
        if (c === "setStickerRemark")
          n[c] = false;
        else if (c === "sendVoice")
          n[c] = Boolean(l.checked);
        else
          n[c] = true;
      });
      if (Object.keys(n).length)
        a.tools = n;
    }
    const r = await api("/api/socialV2/config", "POST", a);
    if (r && r.ok) {
      if (typeof loadV2Config === "function")
        await loadV2Config();
      if (typeof v2Dirty !== "undefined" && typeof syncV2SaveBar === "function") {
        v2Dirty.clear();
        syncV2SaveBar();
      }
      if (typeof renderV2WakeMonitor === "function")
        void renderV2WakeMonitor();
      if (typeof refreshSlang === "function")
        void Promise.resolve(refreshSlang()).catch((f) => {
          if (f?.name !== "AbortError")
            globalThis.noteFallback?.("v5-wake-presets:refresh:slang");
        });
      if (typeof refreshV2HubSlangCfg === "function")
        void Promise.resolve(refreshV2HubSlangCfg()).catch((f) => {
          if (f?.name !== "AbortError")
            globalThis.noteFallback?.("v5-wake-presets:refresh:slangConfig");
        });
      void Promise.resolve(refresh()).catch((f) => {
        if (f?.name !== "AbortError")
          globalThis.noteFallback?.("v5-wake-presets:refresh:wakePreset");
      });
      if (typeof syncV2PresetCards === "function") {
        syncV2PresetCards(t);
      } else {
        document.querySelectorAll("[data-v2-eco-preset]").forEach((f) => {
          const u = f.dataset.v2EcoPreset === t;
          f.classList.toggle("primary", u);
          f.classList.toggle("is-active", u);
          const d = f.querySelector(".v2-preset-action");
          if (d)
            d.textContent = u ? "当前生效" : "切换";
        });
      }
      if (typeof updateV2PromptOverheadCard === "function")
        updateV2PromptOverheadCard();
      const n = e.enableSlang ? "已开启全套工具、5 分钟蹲守与后台黑话" : e.disableSlang ? "已同步关闭 5 分钟蹲守、后台黑话" : "已同步关闭 5 分钟蹲守";
      const l = r.forceSyncedCount ? `（${n}，并刷新 ${r.forceSyncedCount} 个存量会话${o ? "；原配置已自动备份至自定义" : ""}）` : `（${n}${o ? "；原配置已自动备份至自定义" : ""}）`;
      const c = presetNode("v2EcoPresetMsg");
      if (c) {
        c.textContent = `✅ 已切换至 ${e.label}${l}`;
        c.className = "meta ok";
      }
      showConsoleToast(`✅ 已启用 ${e.label}${l}`);
    } else {
      if (typeof loadV2Config === "function")
        await loadV2Config();
      showConsoleToast("❌ 应用预设失败：" + (r?.error || "未知错误"));
    }
  } catch (o) {
    if (typeof loadV2Config === "function")
      await loadV2Config();
    showConsoleToast("❌ 应用预设失败：" + (o?.message ?? o));
  } finally {
    v2PresetApplying = false;
  }
}
