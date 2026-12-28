async function saveExtensionFields(btn, containerEl) {
    const id = btn.dataset.extSaveCfg;
    const form = containerEl.querySelector(`[data-ext-form="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    if (!form)
        return;
    const patch = {};
    form.querySelectorAll('[data-ext-field]').forEach((el) => {
        const k = el.dataset.extField;
        const t = el.dataset.extType;
        if (t === 'boolean')
            patch[k] = Boolean(el.checked);
        else if (t === 'number')
            patch[k] = Number(el.value);
        else if (t === 'password') {
            const s = String(el.value || '').trim();
            if (s)
                patch[k] = s;
        }
        else {
            patch[k] = el.value;
        }
    });
    btn.disabled = true;
    try {
        const r = await api('/api/extensions/config', 'POST', { id, config: patch });
        if (r?.ok) {
            if (typeof renderExtensionsTable === 'function')
                renderExtensionsTable(r);
            showConsoleToast(r.hookError ? `设置已保存，但回调报错：${r.hookError}` : `扩展 ${id} 设置已保存并生效`);
        }
        else if (outEl) {
            outEl.textContent = r?.error || '保存失败';
            outEl.className = 'meta err';
        }
    }
    finally {
        btn.disabled = false;
    }
}
async function saveExtensionJson(btn, containerEl) {
    const id = btn.dataset.extSaveJson;
    const ta = containerEl.querySelector(`[data-ext-json-input="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    if (!ta)
        return;
    let parsed;
    try {
        parsed = JSON.parse(ta.value || '{}');
    }
    catch (err) {
        if (outEl) {
            outEl.textContent = 'JSON 格式无效：' + (err?.message ?? err);
            outEl.className = 'meta err';
        }
        return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (outEl) {
            outEl.textContent = '配置顶层必须是 JSON 对象 {...}';
            outEl.className = 'meta err';
        }
        return;
    }
    btn.disabled = true;
    try {
        const r = await api('/api/extensions/config', 'POST', { id, config: parsed, replaceAll: true });
        if (r?.ok) {
            if (typeof renderExtensionsTable === 'function')
                renderExtensionsTable(r);
            showConsoleToast(`扩展 ${id} JSON 配置已保存`);
        }
        else if (outEl) {
            outEl.textContent = r?.error || '保存失败';
            outEl.className = 'meta err';
        }
    }
    finally {
        btn.disabled = false;
    }
}
async function executeExtensionAction(btn, containerEl, onAfterAction) {
    const id = btn.dataset.extAction;
    const action = btn.dataset.extActionId;
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    btn.disabled = true;
    if (outEl) {
        outEl.textContent = `正在执行 ${action}…`;
        outEl.className = 'meta';
    }
    try {
        const r = await api('/api/extensions/action', 'POST', { id, action });
        if (outEl) {
            const resultText = typeof r?.result === 'string' ? r.result : JSON.stringify(r?.result ?? null, null, 2);
            if (r?.ok) {
                outEl.textContent = `动作「${action}」完成 (${r.elapsedMs ?? 0}ms)：\n${resultText}`;
                outEl.className = 'meta ok';
            }
            else {
                outEl.textContent = `动作「${action}」失败：${r?.error || '未知错误'}`;
                outEl.className = 'meta err';
            }
        }
        if (typeof onAfterAction === 'function')
            await onAfterAction(id, action, r);
    }
    finally {
        btn.disabled = false;
    }
}
async function testExtensionCommand(btn, containerEl) {
    const id = btn.dataset.extTestRun;
    const inp = containerEl.querySelector(`[data-ext-test-input="${cssAttrEsc(id)}"]`);
    const outEl = containerEl.querySelector(`[data-ext-debug-out="${cssAttrEsc(id)}"]`);
    const text = inp?.value?.trim() || '';
    if (!text)
        return;
    btn.disabled = true;
    if (outEl) {
        outEl.textContent = `正在试跑 ${text}…`;
        outEl.className = 'meta';
    }
    try {
        const r = await api('/api/extensions/test-command', 'POST', { id, text });
        if (outEl) {
            if (r?.ok) {
                outEl.textContent = `试跑成功 (${r.elapsedMs ?? 0}ms · handled=${Boolean(r.handled)})：\n${r.reply || JSON.stringify(r.rawResult ?? null)}`;
                outEl.className = 'meta ok';
            }
            else {
                outEl.textContent = `试跑失败：${r?.error || '未知错误'}`;
                outEl.className = 'meta err';
            }
        }
    }
    finally {
        btn.disabled = false;
    }
}
function renderExtensionFields(settings, id, idPrefix, cfg, ext) {
    const maskedMap = ext.secretConfigured && typeof ext.secretConfigured === 'object' ? ext.secretConfigured : {};
    const fieldsHtml = settings
        .map((s) => {
        const k = esc(s.key);
        const val = cfg[s.key];
        const fieldId = `${idPrefix}${id}_${k}`;
        const descHtml = s.description ? `<div class="meta u-mt-4">${esc(s.description)}</div>` : '';
        if (s.type === 'boolean') {
            return `<div class="ext-field-row is-bool">
        <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
        <div class="ext-field-ctrl"><label class="v2-switch"><input type="checkbox" id="${fieldId}" data-ext-field="${k}" data-ext-type="boolean"${val === true ? ' checked' : ''}><span class="v2-switch-slider"></span></label></div>
      </div>`;
        }
        if (s.type === 'select') {
            const optsHtml = (Array.isArray(s.options) ? s.options : [])
                .map((o) => {
                const ov = String(o.value ?? '');
                return `<option value="${esc(ov)}"${String(val ?? '') === ov ? ' selected' : ''}>${esc(o.label ?? ov)}</option>`;
            })
                .join('');
            return `<div class="ext-field-row">
        <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
        <div class="ext-field-ctrl"><select id="${fieldId}" data-ext-field="${k}" data-ext-type="select" class="ext-field-input u-flex-1">${optsHtml}</select></div>
      </div>`;
        }
        if (s.type === 'textarea') {
            return `<div class="ext-field-row is-stack">
        <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
        <div class="ext-field-ctrl"><textarea id="${fieldId}" data-ext-field="${k}" data-ext-type="textarea" rows="3" placeholder="${esc(s.placeholder || '')}" class="ext-field-input">${esc(val ?? '')}</textarea></div>
      </div>`;
        }
        if (s.type === 'number') {
            const minAttr = s.min !== undefined ? ` min="${esc(s.min)}"` : '';
            const maxAttr = s.max !== undefined ? ` max="${esc(s.max)}"` : '';
            const stepAttr = s.step !== undefined ? ` step="${esc(s.step)}"` : '';
            return `<div class="ext-field-row">
        <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}</label>${descHtml}</div>
        <div class="ext-field-ctrl"><input type="number" id="${fieldId}" data-ext-field="${k}" data-ext-type="number" value="${esc(val ?? 0)}"${minAttr}${maxAttr}${stepAttr} class="ext-field-input"></div>
      </div>`;
        }
        const isMasked = s.type === 'password' || s.secret === true;
        const inputType = isMasked ? 'password' : 'text';
        const ph = isMasked && maskedMap[s.key]
            ? '已配置（留空则保持不变）'
            : s.placeholder || (isMasked ? '输入凭据…' : '');
        return `<div class="ext-field-row">
      <div class="ext-field-copy"><label for="${fieldId}" class="ext-field-label">${esc(s.label)}${isMasked && maskedMap[s.key] ? ' <span class="pill g">已配</span>' : ''}</label>${descHtml}</div>
      <div class="ext-field-ctrl"><input type="${inputType}" id="${fieldId}" data-ext-field="${k}" data-ext-type="${inputType}" value="${isMasked ? '' : esc(val ?? '')}" placeholder="${esc(ph)}" autocomplete="off" class="ext-field-input"></div>
    </div>`;
    })
        .join('');
    return `<div class="ext-subpanel">
    <div class="ext-subpanel-head">
      <strong>${MKT_ICO.sliders}插件设置（实时生效）</strong>
      <button type="button" class="small primary" data-ext-save-cfg="${id}">保存设置</button>
    </div>
    <div class="ext-field-list" data-ext-form="${id}">${fieldsHtml}</div>
  </div>`;
}
async function toggleCapsule(ev, clean) {
    const btn = ev.currentTarget;
    const enabled = btn.dataset.extNext === '1';
    btn.disabled = true;
    try {
        const r = await api('/api/extensions/toggle', 'POST', { id: btn.dataset.extCapToggle, enabled });
        if (r?.ok) {
            void refreshAfterMarketChange(r, [clean]);
            showConsoleToast(`扩展 ${clean} 已${enabled ? '启用' : '停用'}`);
        }
        else {
            await uiAlert(r?.error || '操作失败');
        }
    }
    finally {
        btn.disabled = false;
    }
}
async function removeCapsule(ev, pageEl) {
    const btn = ev.currentTarget;
    const purgeChk = pageEl.querySelector('[data-ext-cap-purge]');
    await uninstallMarketExtension(btn.dataset.extCapRemove, {
        purge: Boolean(purgeChk?.checked),
        allowLocal: btn.dataset.extLocal === '1',
    });
}
// 卡片渲染、排序与格式化纯辅助函数已拆至 public/views/market-cards.js
function renderMarketPanelsContent(sc) {
    if (!sc)
        return;
    if (!getMarketView().composing &&
        document.activeElement !== sc.searchInput &&
        sc.searchInput.value !== getMarketView().query) {
        sc.searchInput.value = getMarketView().query;
    }
    renderMarketBrowseChips(sc);
    renderMarketBrowseGrid(sc);
    renderMarketInstalledPanel(sc);
    renderMarketSourcePanel(sc);
}
