async function saveExtensionFields(s, n) {
  const i = s.dataset.extSaveCfg;
  const r = n.querySelector(`[data-ext-form="${cssAttrEsc(i)}"]`);
  const e = n.querySelector(`[data-ext-debug-out="${cssAttrEsc(i)}"]`);
  if (!r)
    return;
  const l = {};
  r.querySelectorAll("[data-ext-field]").forEach((t) => {
    const a = t.dataset.extField;
    const o = t.dataset.extType;
    if (o === "boolean")
      l[a] = Boolean(t.checked);
    else if (o === "number")
      l[a] = Number(t.value);
    else if (o === "password") {
      const d = String(t.value || "").trim();
      if (d)
        l[a] = d;
    } else {
      l[a] = t.value;
    }
  });
  s.disabled = true;
  try {
    const t = await api("/api/extensions/config", "POST", { id: i, config: l });
    if (t?.ok) {
      if (typeof renderExtensionsTable === "function")
        renderExtensionsTable(t);
      showConsoleToast(t.hookError ? `设置已保存，但回调报错：${t.hookError}` : `扩展 ${i} 设置已保存并生效`);
    } else if (e) {
      e.textContent = t?.error || "保存失败";
      e.className = "meta err";
    }
  } finally {
    s.disabled = false;
  }
}
async function saveExtensionJson(s, n) {
  const i = s.dataset.extSaveJson;
  const r = n.querySelector(`[data-ext-json-input="${cssAttrEsc(i)}"]`);
  const e = n.querySelector(`[data-ext-debug-out="${cssAttrEsc(i)}"]`);
  if (!r)
    return;
  let l;
  try {
    l = JSON.parse(r.value || "{}");
  } catch (t) {
    if (e) {
      e.textContent = "JSON 格式无效：" + (t?.message ?? t);
      e.className = "meta err";
    }
    return;
  }
  if (!l || typeof l !== "object" || Array.isArray(l)) {
    if (e) {
      e.textContent = "配置顶层必须是 JSON 对象 {...}";
      e.className = "meta err";
    }
    return;
  }
  s.disabled = true;
  try {
    const t = await api("/api/extensions/config", "POST", { id: i, config: l, replaceAll: true });
    if (t?.ok) {
      if (typeof renderExtensionsTable === "function")
        renderExtensionsTable(t);
      showConsoleToast(`扩展 ${i} JSON 配置已保存`);
    } else if (e) {
      e.textContent = t?.error || "保存失败";
      e.className = "meta err";
    }
  } finally {
    s.disabled = false;
  }
}
async function executeExtensionAction(s, n, i) {
  const r = s.dataset.extAction;
  const e = s.dataset.extActionId;
  const l = n.querySelector(`[data-ext-debug-out="${cssAttrEsc(r)}"]`);
  s.disabled = true;
  if (l) {
    l.textContent = `正在执行 ${e}…`;
    l.className = "meta";
  }
  try {
    const t = await api("/api/extensions/action", "POST", { id: r, action: e });
    if (l) {
      const a = typeof t?.result === "string" ? t.result : JSON.stringify(t?.result ?? null, null, 2);
      if (t?.ok) {
        l.textContent = `动作「${e}」完成 (${t.elapsedMs ?? 0}ms)：
${a}`;
        l.className = "meta ok";
      } else {
        l.textContent = `动作「${e}」失败：${t?.error || "未知错误"}`;
        l.className = "meta err";
      }
    }
    if (typeof i === "function")
      await i(r, e, t);
  } finally {
    s.disabled = false;
  }
}
async function testExtensionCommand(s, n) {
  const i = s.dataset.extTestRun;
  const r = n.querySelector(`[data-ext-test-input="${cssAttrEsc(i)}"]`);
  const e = n.querySelector(`[data-ext-debug-out="${cssAttrEsc(i)}"]`);
  const l = r?.value?.trim() || "";
  if (!l)
    return;
  s.disabled = true;
  if (e) {
    e.textContent = `正在试跑 ${l}…`;
    e.className = "meta";
  }
  try {
    const t = await api("/api/extensions/test-command", "POST", { id: i, text: l });
    if (e) {
      if (t?.ok) {
        e.textContent = `试跑成功 (${t.elapsedMs ?? 0}ms · handled=${Boolean(t.handled)})：
${t.reply || JSON.stringify(t.rawResult ?? null)}`;
        e.className = "meta ok";
      } else {
        e.textContent = `试跑失败：${t?.error || "未知错误"}`;
        e.className = "meta err";
      }
    }
  } finally {
    s.disabled = false;
  }
}
function renderExtensionFields(s, n, i, r, e) {
  const l = e.secretConfigured && typeof e.secretConfigured === "object" ? e.secretConfigured : {};
  const t = s.map((a) => {
    const o = esc(a.key);
    const d = r[a.key];
    const c = `${i}${n}_${o}`;
    const u = a.description ? `<div class="meta u-mt-4">${esc(a.description)}</div>` : "";
    if (a.type === "boolean") {
      return `<div class="ext-field-row is-bool">
        <div class="ext-field-copy"><label for="${c}" class="ext-field-label">${esc(a.label)}</label>${u}</div>
        <div class="ext-field-ctrl"><label class="v2-switch"><input type="checkbox" id="${c}" data-ext-field="${o}" data-ext-type="boolean"${d === true ? " checked" : ""}><span class="v2-switch-slider"></span></label></div>
      </div>`;
    }
    if (a.type === "select") {
      const $ = (Array.isArray(a.options) ? a.options : []).map((x) => {
        const p = String(x.value ?? "");
        return `<option value="${esc(p)}"${String(d ?? "") === p ? " selected" : ""}>${esc(x.label ?? p)}</option>`;
      }).join("");
      return `<div class="ext-field-row">
        <div class="ext-field-copy"><label for="${c}" class="ext-field-label">${esc(a.label)}</label>${u}</div>
        <div class="ext-field-ctrl"><select id="${c}" data-ext-field="${o}" data-ext-type="select" class="ext-field-input u-flex-1">${$}</select></div>
      </div>`;
    }
    if (a.type === "textarea") {
      return `<div class="ext-field-row is-stack">
        <div class="ext-field-copy"><label for="${c}" class="ext-field-label">${esc(a.label)}</label>${u}</div>
        <div class="ext-field-ctrl"><textarea id="${c}" data-ext-field="${o}" data-ext-type="textarea" rows="3" placeholder="${esc(a.placeholder || "")}" class="ext-field-input">${esc(d ?? "")}</textarea></div>
      </div>`;
    }
    if (a.type === "number") {
      const $ = a.min !== void 0 ? ` min="${esc(a.min)}"` : "";
      const x = a.max !== void 0 ? ` max="${esc(a.max)}"` : "";
      const p = a.step !== void 0 ? ` step="${esc(a.step)}"` : "";
      return `<div class="ext-field-row">
        <div class="ext-field-copy"><label for="${c}" class="ext-field-label">${esc(a.label)}</label>${u}</div>
        <div class="ext-field-ctrl"><input type="number" id="${c}" data-ext-field="${o}" data-ext-type="number" value="${esc(d ?? 0)}"${$}${x}${p} class="ext-field-input"></div>
      </div>`;
    }
    const f = a.type === "password" || a.secret === true;
    const y = f ? "password" : "text";
    const v = f && l[a.key] ? "已配置（留空则保持不变）" : a.placeholder || (f ? "输入凭据…" : "");
    return `<div class="ext-field-row">
      <div class="ext-field-copy"><label for="${c}" class="ext-field-label">${esc(a.label)}${f && l[a.key] ? ' <span class="pill g">已配</span>' : ""}</label>${u}</div>
      <div class="ext-field-ctrl"><input type="${y}" id="${c}" data-ext-field="${o}" data-ext-type="${y}" value="${f ? "" : esc(d ?? "")}" placeholder="${esc(v)}" autocomplete="off" class="ext-field-input"></div>
    </div>`;
  }).join("");
  return `<div class="ext-subpanel">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.sliders}插件设置（实时生效）</strong>
      <button type="button" class="small primary" data-ext-save-cfg="${n}">保存设置</button>
    </div>
    <div class="ext-field-list" data-ext-form="${n}">${t}</div>
  </div>`;
}
async function toggleCapsule(s, n) {
  const i = s.currentTarget;
  const r = i.dataset.extNext === "1";
  i.disabled = true;
  try {
    const e = await api("/api/extensions/toggle", "POST", { id: i.dataset.extCapToggle, enabled: r });
    if (e?.ok) {
      void refreshAfterMarketChange(e, [n]);
      showConsoleToast(`扩展 ${n} 已${r ? "启用" : "停用"}`);
    } else {
      await uiAlert(e?.error || "操作失败");
    }
  } finally {
    i.disabled = false;
  }
}
async function removeCapsule(s, n) {
  const i = s.currentTarget;
  const r = n.querySelector("[data-ext-cap-purge]");
  await uninstallMarketExtension(i.dataset.extCapRemove, {
    purge: Boolean(r?.checked),
    allowLocal: i.dataset.extLocal === "1"
  });
}
function renderMarketPanelsContent(s) {
  if (!s)
    return;
  if (!getMarketView().composing && document.activeElement !== s.searchInput && s.searchInput.value !== getMarketView().query) {
    s.searchInput.value = getMarketView().query;
  }
  renderMarketBrowseChips(s);
  renderMarketBrowseGrid(s);
  renderMarketInstalledPanel(s);
  renderMarketSourcePanel(s);
}
