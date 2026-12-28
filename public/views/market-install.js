function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, Array.from(sub));
    }
    return typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
}
function shouldSkipBrowserUploadPath(relPath) {
    const norm = String(relPath || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
    if (!norm)
        return true;
    const segs = norm.split('/').filter(Boolean);
    if (!segs.length)
        return true;
    for (let i = 0; i < segs.length - 1; i += 1) {
        const s = segs[i];
        if (s === 'node_modules' || s === '.git' || s === '__MACOSX' || s === '.trash' || s.startsWith('.')) {
            return true;
        }
    }
    const base = segs[segs.length - 1];
    return base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._');
}
async function buildPayloadFromBrowserFiles(fileRecords) {
    if (!Array.isArray(fileRecords) || fileRecords.length === 0) {
        throw new Error('未选择任何插件文件');
    }
    if (fileRecords.length === 1 && /\.zip$/i.test(fileRecords[0].file?.name || fileRecords[0].relPath || '')) {
        const f = fileRecords[0].file;
        const buf = await f.arrayBuffer();
        return {
            fileName: f.name,
            zipBase64: arrayBufferToBase64(buf),
        };
    }
    const files = [];
    for (const rec of fileRecords) {
        const f = rec.file;
        const rel = String(rec.relPath || f?.webkitRelativePath || f?.name || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '');
        if (!f || !rel || shouldSkipBrowserUploadPath(rel))
            continue;
        const buf = await f.arrayBuffer();
        files.push({
            path: rel,
            contentBase64: arrayBufferToBase64(buf),
        });
    }
    if (!files.length) {
        throw new Error('所选目录中未找到有效的插件源码文件');
    }
    return {
        fileName: fileRecords[0].relPath || fileRecords[0].file?.name || '',
        files,
    };
}
async function extractDroppedFileRecords(dataTransfer) {
    const items = Array.from(dataTransfer?.items || []);
    const webkitEntries = items
        .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
        .filter((e) => Boolean(e));
    if (webkitEntries.some((e) => e.isDirectory)) {
        const collected = [];
        const readEntry = async (entry, prefix = '') => {
            if (entry.isFile) {
                const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
                if (shouldSkipBrowserUploadPath(relPath))
                    return;
                const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
                collected.push({ relPath, file });
            }
            else if (entry.isDirectory) {
                if (entry.name === 'node_modules' ||
                    entry.name === '.git' ||
                    entry.name === '__MACOSX' ||
                    entry.name.startsWith('.')) {
                    return;
                }
                const dirPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
                const reader = entry.createReader();
                while (true) {
                    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
                    if (!batch || batch.length === 0)
                        break;
                    for (const child of batch) {
                        await readEntry(child, dirPrefix);
                    }
                }
            }
        };
        for (const rootEntry of webkitEntries) {
            await readEntry(rootEntry, '');
        }
        return collected;
    }
    return Array.from(dataTransfer?.files || []).map((file) => ({
        relPath: file.webkitRelativePath || file.name,
        file,
    }));
}
function collectLocalInstallModalOverrides() {
    const overrideModule = document.getElementById('localInstallOverrideModule')?.value?.trim() || '';
    const overrideId = document.getElementById('localInstallOverrideId')?.value?.trim() || '';
    const overrideName = document.getElementById('localInstallOverrideName')?.value?.trim() || '';
    const author = document.getElementById('localInstallOverrideAuthor')?.value?.trim() || '';
    return {
        ...(overrideModule ? { overrideModule } : {}),
        ...(overrideId ? { overrideId } : {}),
        ...(overrideName ? { overrideName } : {}),
        ...(author ? { author } : {}),
    };
}
function setLocalInstallStatus(text, isErr = false) {
    const el = document.getElementById('localInstallStatusMsg');
    if (!el)
        return;
    el.textContent = String(text || '');
    el.className = isErr ? 'meta err u-mt-8' : 'meta u-mt-8';
}
function openLocalInstallModal() {
    const ov = document.getElementById('localInstallModalOverlay');
    if (!ov)
        return;
    setLocalInstallStatus('');
    upgradeMarketDynamicControls(ov);
    ov.classList.add('open');
}
function closeLocalInstallModal() {
    document.getElementById('localInstallModalOverlay')?.classList?.remove('open');
}
async function installLocalExtension(payload) {
    if (!payload || typeof payload !== 'object')
        return null;
    let finalResult = null;
    await runMarketOperation(async () => {
        setLocalInstallStatus(payload.remoteUrl ? '正在拉取并校验远端 / PR 插件包…' : '正在校验并准备本地插件包…');
        let overwrite = false;
        let approvalId = '';
        let r = await postMarketWithProgress('/api/extensions/market/install-local', {
            ...payload,
            confirmCapabilities: false,
            overwrite: false,
        });
        if (r?.needOverwrite) {
            const okOverwrite = await uiConfirm(r.message || `本地已存在同名插件「${r.id}」，确认用当前本地包覆盖并保留现有配置吗？`);
            if (!okOverwrite) {
                setLocalInstallStatus('已取消覆盖安装');
                return;
            }
            overwrite = true;
            approvalId = r.approvalId || '';
            r = await postMarketWithProgress('/api/extensions/market/install-local', {
                approvalId,
                overwrite: true,
                confirmCapabilities: false,
            });
        }
        if (r?.needConfirm) {
            const caps = (r.capabilityDetails || [])
                .map((c) => `• ${c.label || c.id}：${c.description || ''}`)
                .join('\n');
            const undeclaredHint = Array.isArray(r.undeclaredCapabilities) && r.undeclaredCapabilities.length > 0
                ? `\n\n（注：静态扫描自动识别并补齐了代码使用的权限：${r.undeclaredCapabilities.join(', ')}）`
                : '';
            const okCap = await uiConfirm(`本地插件「${r.name || r.id}」v${r.version || '1.0.0'} 需要以下运行权限：\n\n${caps}${undeclaredHint}\n\n确认信任并安装该本地插件吗？`);
            if (!okCap) {
                setLocalInstallStatus('已取消权限授权');
                return;
            }
            r = await postMarketWithProgress('/api/extensions/market/install-local', {
                approvalId: r.approvalId || approvalId,
                overwrite,
                confirmCapabilities: true,
            });
        }
        if (!r?.ok) {
            const errMsg = r?.error || r?.message || '本地安装失败';
            setLocalInstallStatus(errMsg, true);
            await uiAlert(errMsg);
            return;
        }
        finalResult = r;
        setLocalInstallStatus('');
        closeLocalInstallModal();
        marketHighlightPluginId = r.id || '';
        if (typeof setConsolePage === 'function' && currentConsolePage !== 'market') {
            setConsolePage('market', { focus: true });
        }
        await refreshAfterMarketChange(r, r.id ? [r.id] : []);
        setMarketTab('installed', { animate: true, keepHighlight: true });
        showConsoleToast(r.message || `本地插件 ${r.id} 安装成功`);
    });
    return finalResult;
}
async function handleBrowserFileInstall(fileRecords) {
    try {
        setLocalInstallStatus('正在读取所选插件文件…');
        const filePayload = await buildPayloadFromBrowserFiles(fileRecords);
        const overrides = collectLocalInstallModalOverrides();
        await installLocalExtension({ ...filePayload, ...overrides });
    }
    catch (err) {
        const msg = err?.message || String(err);
        setLocalInstallStatus(msg, true);
        await uiAlert(msg);
    }
}
function isRemoteExtensionSpecClient(raw) {
    const txt = String(raw || '').trim();
    return /^(?:pr\s*[:#]?\s*\d+|#\d+|[a-z]+:\/\/)/i.test(txt);
}
window.installLocalExtension = installLocalExtension;
window.openLocalInstallModal = openLocalInstallModal;
window.isRemoteExtensionSpecClient = isRemoteExtensionSpecClient;
