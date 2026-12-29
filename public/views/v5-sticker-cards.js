function stickerStatusBadge(e) {
  if (e.hiddenReason)
    return e.hiddenReason === "dedup" ? "去重隐藏" : "手动隐藏";
  return e.packDisabled ? "组禁" : e.effectiveDisabled ? "已禁" : "启用";
}
function stickerGridCard(e) {
  const o = document.createElement("div");
  const c = e.effectiveDisabled === true;
  const a = stickerMgrSelectedIds.has(e.id);
  o.className = `sticker-mgr-card${a ? " is-selected" : ""}`;
  o.dataset.stickerId = String(e.id || "");
  o.style.cssText = `display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:12px;border:1px solid var(--border-subtle);background:var(--surface-sunken);opacity:${c ? "0.62" : "1"}`;
  const s = document.createElement("div");
  s.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:6px";
  const n = document.createElement("label");
  n.style.cssText = "display:inline-flex;align-items:center;gap:6px;margin:0;cursor:pointer;font-size:11.5px";
  const t = document.createElement("input");
  t.type = "checkbox";
  t.className = "sticker-select-check";
  t.dataset.stickerSelect = "1";
  t.title = "勾选以批量操作";
  t.setAttribute("aria-label", `勾选表情 ${e.desc || e.id}`);
  t.checked = a;
  t.addEventListener("change", () => {
    if (t.checked)
      stickerMgrSelectedIds.add(e.id);
    else
      stickerMgrSelectedIds.delete(e.id);
    o.classList.toggle("is-selected", t.checked);
    updateStickerSelBadge();
  });
  const i = e.origin === "builtin" ? "内置" : e.origin === "user" ? "导入" : "QQ";
  n.append(t, document.createTextNode(`${i} · ${e.pack || "-"}`));
  const l = document.createElement("span");
  l.className = `pill ${c ? "" : "g"}`;
  l.style.fontSize = "11px";
  l.textContent = stickerStatusBadge(e);
  s.append(n, l);
  const f = document.createElement("div");
  f.style.cssText = "height:92px;display:flex;align-items:center;justify-content:center;background:var(--surface);border-radius:8px;overflow:hidden;cursor:pointer";
  f.title = "点击编辑此表情";
  f.addEventListener("click", () => openStickerEditModal(e));
  const u = document.createElement("img");
  u.loading = "lazy";
  u.decoding = "async";
  attachStickerImageThumb(u, e.id);
  u.alt = e.desc || e.id;
  u.style.cssText = "max-width:100%;max-height:88px;object-fit:contain";
  f.appendChild(u);
  const g = document.createElement("div");
  g.style.cssText = "font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  g.title = e.desc || e.localNote || e.id;
  g.textContent = e.desc || e.localNote || e.id;
  const m = document.createElement("div");
  m.className = "meta";
  m.style.cssText = "font-size:11px;min-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis";
  const y = Array.isArray(e.tags) && e.tags.length ? e.tags.slice(0, 4).join(" / ") : "无标签";
  m.textContent = `${y} · 用${Number(e.useCount) || 0}次`;
  const k = document.createElement("div");
  k.className = "row";
  k.style.cssText = "gap:4px;margin-top:auto";
  const d = document.createElement("button");
  d.type = "button";
  d.className = "small";
  d.textContent = e.hiddenReason ? "恢复" : e.disabled ? "▶ 启用" : "⏸ 禁用";
  d.addEventListener("click", async () => {
    if (e.hiddenReason && !await uiConfirm("确认恢复这张已隐藏的表情并允许再次调用？"))
      return;
    d.disabled = true;
    try {
      const x = await api("/api/stickers/update", "POST", { id: e.id, disabled: !e.disabled, restoreHidden: Boolean(e.hiddenReason) });
      if (x?.ok)
        void loadStickerManager();
      else
        showConsoleToast("❌ " + (x?.error || "操作失败"));
    } finally {
      d.disabled = false;
    }
  });
  const p = document.createElement("button");
  p.type = "button";
  p.className = "small";
  p.textContent = "✎ 编辑";
  p.addEventListener("click", () => openStickerEditModal(e));
  const r = document.createElement("button");
  r.type = "button";
  r.className = "small is-subtle-danger";
  r.textContent = e.origin !== "user" ? "隐藏" : "删除";
  r.title = e.origin !== "user" ? "仅禁用隐藏，不删除源文件或 QQ 收藏" : "删除此表情";
  r.addEventListener("click", async () => {
    const x = e.origin !== "user" ? `确定隐藏表情「${e.desc || e.id}」吗？可在已禁用列表随时恢复，热更新不会丢失。` : `确定删除表情「${e.desc || e.id}」吗？`;
    if (!await uiConfirm(x))
      return;
    r.disabled = true;
    try {
      const b = await api("/api/stickers/delete", "POST", { id: e.id });
      if (b?.ok) {
        stickerMgrSelectedIds.delete(e.id);
        showConsoleToast(b.message || "已处理该表情");
        void loadStickerManager();
      } else {
        showConsoleToast("❌ " + (b?.error || "删除失败"));
      }
    } finally {
      r.disabled = false;
    }
  });
  k.append(d, p, r);
  o.append(s, f, g, m, k);
  return o;
}
function officialPackActions(e, o) {
  const c = document.createElement("div");
  c.className = "row";
  c.style.cssText = "gap:8px;margin-top:auto;flex-wrap:wrap;align-items:center";
  const a = document.createElement("button");
  a.type = "button";
  a.className = e.installed && !e.hasUpdate ? "small" : "small primary";
  a.disabled = o;
  a.textContent = o ? "⏳ 正在下载解压…" : e.installed ? e.hasUpdate ? `⬆ 更新至 v${e.version}` : "🔄 重新下载覆盖" : `⬇ 一键下载安装 (${e.count || 0}张)`;
  a.addEventListener("click", async () => {
    const s = stickerControl("officialStickerPacksMsg");
    a.disabled = true;
    const n = a.textContent;
    a.textContent = "⏳ 正在从 GitHub 下载并校验解压…";
    if (s) {
      s.textContent = `⏳ 正在下载官方扩展表情包「${e.name}」（约 ${formatOfficialPackBytes(e.archiveBytes) || "数 MB"}，受系统代理自动加速），请稍候…`;
      s.className = "meta";
    }
    try {
      const t = await api("/api/stickers/official-packs/install", "POST", { packId: e.id });
      if (t?.ok) {
        if (s) {
          s.textContent = `✅ 已安装「${t.name || e.name}」共 ${t.installedCount} 张表情（含精修情绪标签），已存入独立数据目录永久保留！`;
          s.className = "meta ok";
        }
        showConsoleToast(`🎉 已安装「${t.name || e.name}」（${t.installedCount} 张）`);
        if (Array.isArray(t.packs))
          renderOfficialStickerPacks({ packs: t.packs });
        else
          void loadOfficialStickerPacks();
        await loadStickerManager({ page: 1 });
      } else {
        if (s) {
          s.textContent = `❌ 安装「${e.name}」失败：${t?.error || "未知错误"}`;
          s.className = "meta err";
        }
        showConsoleToast("❌ " + (t?.error || "下载安装失败"));
        a.disabled = false;
        a.textContent = n;
      }
    } catch (t) {
      if (s) {
        s.textContent = `❌ 安装「${e.name}」失败：${t?.message ?? t}`;
        s.className = "meta err";
      }
      showConsoleToast("❌ " + (t?.message ?? t));
      a.disabled = false;
      a.textContent = n;
    }
  });
  c.appendChild(a);
  if (e.installed) {
    const s = document.createElement("button");
    s.type = "button";
    s.className = "small";
    s.textContent = "🔍 查看此包表情";
    s.addEventListener("click", () => {
      const t = stickerControl("stickerFilterPack");
      const i = stickerControl("stickerFilterSource");
      if (i)
        i.value = "all";
      if (t && Array.from(t.options).some((l) => l.value === e.id)) {
        t.value = e.id;
      }
      void loadStickerManager({ page: 1 });
    });
    c.appendChild(s);
    const n = document.createElement("button");
    n.type = "button";
    n.className = "small is-subtle-danger";
    n.disabled = o;
    n.textContent = "卸载扩展包";
    n.addEventListener("click", async () => {
      if (!await uiConfirm(`确定从本地独立数据目录卸载扩展表情包「${e.name} (${e.installedCount} 张)」吗？卸载后随时可重新一键下载。`))
        return;
      n.disabled = true;
      const t = stickerControl("officialStickerPacksMsg");
      try {
        const i = await api("/api/stickers/official-packs/uninstall", "POST", { packId: e.id });
        if (i?.ok) {
          const l = stickerControl("stickerFilterPack");
          if (l && l.value === e.id)
            l.value = "all";
          if (t) {
            t.textContent = `🗑 已卸载「${e.name}」，释放本地空间 ${formatOfficialPackBytes(i.freedBytes) || "0 B"}`;
            t.className = "meta ok";
          }
          showConsoleToast(`🗑 已卸载扩展包「${e.name}」`);
          if (Array.isArray(i.packs))
            renderOfficialStickerPacks({ packs: i.packs });
          else
            void loadOfficialStickerPacks();
          await loadStickerManager({ page: 1 });
        } else {
          if (t) {
            t.textContent = "❌ " + (i?.error || "卸载失败");
            t.className = "meta err";
          }
          showConsoleToast("❌ " + (i?.error || "卸载失败"));
        }
      } finally {
        n.disabled = false;
      }
    });
    c.appendChild(n);
  }
  return c;
}
