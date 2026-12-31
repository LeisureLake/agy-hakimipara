function arrayBufferToBase64(t) {
  const i = new Uint8Array(t);
  const n = 32768;
  let a = "";
  for (let e = 0; e < i.length; e += n) {
    const r = i.subarray(e, e + n);
    a += String.fromCharCode.apply(null, Array.from(r));
  }
  return typeof btoa === "function" ? btoa(a) : Buffer.from(i).toString("base64");
}
function shouldSkipBrowserUploadPath(t) {
  const i = String(t || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!i)
    return true;
  const n = i.split("/").filter(Boolean);
  if (!n.length)
    return true;
  for (let e = 0; e < n.length - 1; e += 1) {
    const r = n[e];
    if (r === "node_modules" || r === ".git" || r === "__MACOSX" || r === ".trash" || r.startsWith(".")) {
      return true;
    }
  }
  const a = n[n.length - 1];
  return a === ".DS_Store" || a === "Thumbs.db" || a.startsWith("._");
}
async function buildPayloadFromBrowserFiles(t) {
  if (!Array.isArray(t) || t.length === 0) {
    throw new Error("未选择任何插件文件");
  }
  if (t.length === 1 && /\.zip$/i.test(t[0].file?.name || t[0].relPath || "")) {
    const n = t[0].file;
    const a = await n.arrayBuffer();
    return {
      fileName: n.name,
      zipBase64: arrayBufferToBase64(a)
    };
  }
  const i = [];
  for (const n of t) {
    const a = n.file;
    const e = String(n.relPath || a?.webkitRelativePath || a?.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!a || !e || shouldSkipBrowserUploadPath(e))
      continue;
    const r = await a.arrayBuffer();
    i.push({
      path: e,
      contentBase64: arrayBufferToBase64(r)
    });
  }
  if (!i.length) {
    throw new Error("所选目录中未找到有效的插件源码文件");
  }
  return {
    fileName: t[0].relPath || t[0].file?.name || "",
    files: i
  };
}
async function extractDroppedFileRecords(t) {
  const i = Array.from(t?.items || []);
  const n = i.map((a) => typeof a.webkitGetAsEntry === "function" ? a.webkitGetAsEntry() : null).filter((a) => Boolean(a));
  if (n.some((a) => a.isDirectory)) {
    const a = [];
    const e = async (r, l = "") => {
      if (r.isFile) {
        const s = l ? `${l}/${r.name}` : r.name;
        if (shouldSkipBrowserUploadPath(s))
          return;
        const o = await new Promise((c, u) => r.file(c, u));
        a.push({ relPath: s, file: o });
      } else if (r.isDirectory) {
        if (r.name === "node_modules" || r.name === ".git" || r.name === "__MACOSX" || r.name.startsWith(".")) {
          return;
        }
        const s = l ? `${l}/${r.name}` : r.name;
        const o = r.createReader();
        while (true) {
          const c = await new Promise((u, m) => o.readEntries(u, m));
          if (!c || c.length === 0)
            break;
          for (const u of c) {
            await e(u, s);
          }
        }
      }
    };
    for (const r of n) {
      await e(r, "");
    }
    return a;
  }
  return Array.from(t?.files || []).map((a) => ({
    relPath: a.webkitRelativePath || a.name,
    file: a
  }));
}
function collectLocalInstallModalOverrides() {
  const t = document.getElementById("localInstallOverrideModule")?.value?.trim() || "";
  const i = document.getElementById("localInstallOverrideId")?.value?.trim() || "";
  const n = document.getElementById("localInstallOverrideName")?.value?.trim() || "";
  const a = document.getElementById("localInstallOverrideAuthor")?.value?.trim() || "";
  return {
    ...t ? { overrideModule: t } : {},
    ...i ? { overrideId: i } : {},
    ...n ? { overrideName: n } : {},
    ...a ? { author: a } : {}
  };
}
function setLocalInstallStatus(t, i = false) {
  const n = document.getElementById("localInstallStatusMsg");
  if (!n)
    return;
  n.textContent = String(t || "");
  n.className = i ? "meta err u-mt-8" : "meta u-mt-8";
}
function openLocalInstallModal() {
  const t = document.getElementById("localInstallModalOverlay");
  if (!t)
    return;
  setLocalInstallStatus("");
  upgradeMarketDynamicControls(t);
  t.classList.add("open");
}
function closeLocalInstallModal() {
  document.getElementById("localInstallModalOverlay")?.classList?.remove("open");
}
async function installLocalExtension(t) {
  if (!t || typeof t !== "object")
    return null;
  let i = null;
  await runMarketOperation(async () => {
    setLocalInstallStatus(t.remoteUrl ? "正在拉取并校验远端 / PR 插件包…" : "正在校验并准备本地插件包…");
    let n = false;
    let a = "";
    let e = await postMarketWithProgress("/api/extensions/market/install-local", {
      ...t,
      confirmCapabilities: false,
      overwrite: false
    });
    if (e?.needOverwrite) {
      const r = await uiConfirm(e.message || `本地已存在同名插件「${e.id}」，确认用当前本地包覆盖并保留现有配置吗？`);
      if (!r) {
        setLocalInstallStatus("已取消覆盖安装");
        return;
      }
      n = true;
      a = e.approvalId || "";
      e = await postMarketWithProgress("/api/extensions/market/install-local", {
        approvalId: a,
        overwrite: true,
        confirmCapabilities: false
      });
    }
    if (e?.needConfirm) {
      const r = (e.capabilityDetails || []).map((o) => `• ${o.label || o.id}：${o.description || ""}`).join("\n");
      const l = Array.isArray(e.undeclaredCapabilities) && e.undeclaredCapabilities.length > 0 ? `

（注：静态扫描自动识别并补齐了代码使用的权限：${e.undeclaredCapabilities.join(", ")}）` : "";
      const s = await uiConfirm(`本地插件「${e.name || e.id}」v${e.version || "1.0.0"} 需要以下运行权限：

${r}${l}

确认信任并安装该本地插件吗？`);
      if (!s) {
        setLocalInstallStatus("已取消权限授权");
        return;
      }
      e = await postMarketWithProgress("/api/extensions/market/install-local", {
        approvalId: e.approvalId || a,
        overwrite: n,
        confirmCapabilities: true
      });
    }
    if (!e?.ok) {
      const r = e?.error || e?.message || "本地安装失败";
      setLocalInstallStatus(r, true);
      await uiAlert(r);
      return;
    }
    i = e;
    setLocalInstallStatus("");
    closeLocalInstallModal();
    marketHighlightPluginId = e.id || "";
    if (typeof setConsolePage === "function" && currentConsolePage !== "market") {
      setConsolePage("market", { focus: true });
    }
    await refreshAfterMarketChange(e, e.id ? [e.id] : []);
    setMarketTab("installed", { animate: true, keepHighlight: true });
    showConsoleToast(e.message || `本地插件 ${e.id} 安装成功`);
  });
  return i;
}
async function handleBrowserFileInstall(t) {
  try {
    setLocalInstallStatus("正在读取所选插件文件…");
    const i = await buildPayloadFromBrowserFiles(t);
    const n = collectLocalInstallModalOverrides();
    await installLocalExtension({ ...i, ...n });
  } catch (i) {
    const n = i?.message || String(i);
    setLocalInstallStatus(n, true);
    await uiAlert(n);
  }
}
function isRemoteExtensionSpecClient(t) {
  const i = String(t || "").trim();
  return /^(?:pr\s*[:#]?\s*\d+|#\d+|[a-z]+:\/\/)/i.test(i);
}
window.installLocalExtension = installLocalExtension;
window.openLocalInstallModal = openLocalInstallModal;
window.isRemoteExtensionSpecClient = isRemoteExtensionSpecClient;
