function renderMusicConfigStatus(data) {
    if (!data)
        return;
    if (typeof window !== 'undefined')
        window.__musicHydratingForm = true;
    try {
        const enabled = data.enabled !== false;
        const masterSw = document.getElementById('v2MusicMasterSwitch');
        const srcEl = document.getElementById('v2MusicEnabled');
        const badge = document.getElementById('v2MusicStatusBadge');
        if (masterSw) {
            masterSw.checked = enabled;
            masterSw.setAttribute('aria-checked', String(enabled));
        }
        if (srcEl)
            srcEl.checked = enabled;
        if (badge) {
            badge.textContent = enabled ? '已开启' : '已关闭';
            badge.className = 'v2-op-badge' + (enabled ? ' is-mid' : '');
        }
        const cfg = data.config || {};
        const clipEl = document.getElementById('v2MusicClipSec');
        const platEl = document.getElementById('v2MusicPreferPlatform');
        const covEl = document.getElementById('v2MusicIncludeCover');
        const cmEl = document.getElementById('v2MusicIncludeComments');
        if (clipEl)
            clipEl.value = String(cfg.defaultClipSec ?? 0);
        if (platEl)
            platEl.value = cfg.preferPlatform || 'auto';
        if (covEl)
            covEl.checked = cfg.includeCover !== false;
        if (cmEl)
            cmEl.checked = cfg.includeComments !== false;
        const cred = data.credentials || {};
        const neMask = document.getElementById('v2MusicNeMask');
        const qqMask = document.getElementById('v2MusicQqMask');
        if (neMask) {
            neMask.textContent = cred.hasNeteaseCookie
                ? `已配置 (${cred.neteaseMasked || 'MUSIC_U=***'})`
                : '未配置（免登录模式）';
            neMask.className = 'v2-op-badge' + (cred.hasNeteaseCookie ? ' is-high' : '');
        }
        if (qqMask) {
            qqMask.textContent = cred.hasQqMusicCookie ? `已配置 (${cred.qqMasked || '***'})` : '未配置（免登录模式）';
            qqMask.className = 'v2-op-badge' + (cred.hasQqMusicCookie ? ' is-high' : '');
        }
    }
    finally {
        if (typeof window !== 'undefined')
            window.__musicHydratingForm = false;
    }
}
async function fetchMusicConfigStatus() {
    const r = await api('/api/music/status');
    if (!r?.ok)
        throw new Error(r?.error || '读取音乐配置失败');
    renderMusicConfigStatus(r);
    return r;
}
async function openMusicConfigPage() {
    const hub = document.getElementById('v2FeatureHub');
    const gpPage = document.getElementById('v2GroupProactivePage');
    const opPage = document.getElementById('v2OwnerProactivePage');
    const page = document.getElementById('v2MusicConfigPage');
    if (!hub || !page)
        return;
    if (gpPage)
        gpPage.hidden = true;
    if (opPage) {
        stopOwnerProactiveTimers();
        opPage.hidden = true;
    }
    hub.hidden = true;
    page.hidden = false;
    document.getElementById('v2MusicConfigBack')?.focus({ preventScroll: true });
    window.animateSubPanel?.(page);
    try {
        await fetchMusicConfigStatus();
    }
    catch (err) {
        showConsoleToast('❌ 读取音乐配置失败：' + (err?.message ?? err));
    }
}
function closeMusicConfigPage(restoreFocus = true) {
    const page = document.getElementById('v2MusicConfigPage');
    const hub = document.getElementById('v2FeatureHub');
    if (page)
        page.hidden = true;
    if (hub)
        hub.hidden = false;
    if (restoreFocus && hub) {
        renderV2FeatureHub();
        window.animateSubPanel?.(hub);
        hub.querySelector('[data-open-music-config]')?.focus({ preventScroll: true });
    }
}
document.getElementById('v2MusicConfigBack')?.addEventListener('click', () => closeMusicConfigPage());
document.getElementById('v2MusicMasterSwitch')?.addEventListener('change', async (ev) => {
    const input = ev.target;
    if (input.__lgSaving)
        return;
    const on = input.checked;
    input.__lgSaving = true;
    const swWrap = input.closest('label.v2-switch');
    swWrap?.classList.add('is-toggle-saving');
    try {
        const r = await api('/api/music/config', 'POST', { enabled: on });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        renderMusicConfigStatus(r);
        showConsoleToast(on ? '✅ 已开启网易云 / QQ 音乐功能' : '⏸ 已关闭网易云 / QQ 音乐功能');
    }
    catch (err) {
        input.checked = !on;
        window.__lgToggleEngine?.syncInput?.(input);
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
    finally {
        input.__lgSaving = false;
        swWrap?.classList.remove('is-toggle-saving');
    }
});
let __musicCfgAutoSaveTimer = null;
async function saveMusicConfigFromUi({ silentToast = false } = {}) {
    const msg = document.getElementById('v2MusicSaveMsg');
    if (msg)
        msg.textContent = silentToast ? '自动保存中…' : '保存中…';
    try {
        const rawClipStr = String(document.getElementById('v2MusicClipSec')?.value ?? '').trim();
        const parsedClip = rawClipStr === '' ? 0 : Math.round(Number(rawClipStr));
        const clipVal = !Number.isFinite(parsedClip) || parsedClip <= 0 ? 0 : Math.min(1800, Math.max(15, parsedClip));
        const r = await api('/api/music/config', 'POST', {
            config: {
                defaultClipSec: clipVal,
                preferPlatform: document.getElementById('v2MusicPreferPlatform')?.value || 'auto',
                includeCover: document.getElementById('v2MusicIncludeCover')?.checked !== false,
                includeComments: document.getElementById('v2MusicIncludeComments')?.checked !== false,
            },
        });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        renderMusicConfigStatus(r);
        if (msg)
            msg.textContent = '✅ 已自动保存并立即生效';
        if (typeof window !== 'undefined' && window.__lgAppleMotion?.showAutoSaveWhisper) {
            window.__lgAppleMotion.showAutoSaveWhisper('section-social-v2');
        }
        if (!silentToast)
            showConsoleToast('✅ 音乐试听与点歌参数已保存');
    }
    catch (err) {
        if (msg)
            msg.textContent = '❌ ' + (err?.message ?? err);
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
}
document.getElementById('v2MusicSaveConfigBtn')?.addEventListener('click', () => {
    if (__musicCfgAutoSaveTimer) {
        clearTimeout(__musicCfgAutoSaveTimer);
        __musicCfgAutoSaveTimer = null;
    }
    void saveMusicConfigFromUi({ silentToast: false });
});
for (const id of ['v2MusicClipSec', 'v2MusicPreferPlatform', 'v2MusicIncludeCover', 'v2MusicIncludeComments']) {
    document.getElementById(id)?.addEventListener('change', () => {
        if (typeof window !== 'undefined' && (window.__musicHydratingForm || window.__v2HydratingForm))
            return;
        if (__musicCfgAutoSaveTimer)
            clearTimeout(__musicCfgAutoSaveTimer);
        __musicCfgAutoSaveTimer = setTimeout(() => {
            __musicCfgAutoSaveTimer = null;
            void saveMusicConfigFromUi({ silentToast: true });
        }, 300);
    });
}
document.getElementById('v2MusicSaveNeBtn')?.addEventListener('click', async () => {
    const inp = document.getElementById('v2MusicNeCookie');
    const val = String(inp?.value || '').trim();
    if (!val) {
        showConsoleToast('⚠️ 请先粘贴网易云 MUSIC_U 或 Cookie');
        return;
    }
    try {
        const r = await api('/api/music/config', 'POST', { neteaseCookie: val });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        if (inp)
            inp.value = '';
        renderMusicConfigStatus(r);
        showConsoleToast('✅ 网易云音乐 VIP 凭据已加密保存');
    }
    catch (err) {
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2MusicClearNeBtn')?.addEventListener('click', async () => {
    try {
        const r = await api('/api/music/config', 'POST', { neteaseCookie: '' });
        if (!r?.ok)
            throw new Error(r?.error || '清空失败');
        renderMusicConfigStatus(r);
        showConsoleToast('✅ 已清空网易云音乐凭据');
    }
    catch (err) {
        showConsoleToast('❌ 清空失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2MusicSaveQqBtn')?.addEventListener('click', async () => {
    const inp = document.getElementById('v2MusicQqCookie');
    const val = String(inp?.value || '').trim();
    if (!val) {
        showConsoleToast('⚠️ 请先粘贴 QQ 音乐 Cookie');
        return;
    }
    try {
        const r = await api('/api/music/config', 'POST', { qqMusicCookie: val });
        if (!r?.ok)
            throw new Error(r?.error || '保存失败');
        if (inp)
            inp.value = '';
        renderMusicConfigStatus(r);
        showConsoleToast('✅ QQ 音乐 VIP 凭据已加密保存');
    }
    catch (err) {
        showConsoleToast('❌ 保存失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2MusicClearQqBtn')?.addEventListener('click', async () => {
    try {
        const r = await api('/api/music/config', 'POST', { qqMusicCookie: '' });
        if (!r?.ok)
            throw new Error(r?.error || '清空失败');
        renderMusicConfigStatus(r);
        showConsoleToast('✅ 已清空 QQ 音乐凭据');
    }
    catch (err) {
        showConsoleToast('❌ 清空失败：' + (err?.message ?? err));
    }
});
document.getElementById('v2MusicTestBtn')?.addEventListener('click', async (ev) => {
    const inp = document.getElementById('v2MusicTestInput');
    const out = document.getElementById('v2MusicTestResult');
    const target = String(inp?.value || '').trim();
    if (!target) {
        showConsoleToast('⚠️ 请输入要测试的歌曲链接或关键词');
        return;
    }
    const btn = ev.currentTarget;
    btn.disabled = true;
    if (out)
        out.textContent = '正在解析歌曲详情、歌词与截取试听音轨…';
    try {
        const r = await api('/api/music/test', 'POST', { target });
        if (!r?.ok)
            throw new Error(r?.error || '测试失败');
        const s = r.song || {};
        const a = r.audio || {};
        const lines = [
            `🎵 [${s.platformName || s.platform}] 《${s.title}》 - ${s.artists}${s.album ? `（专辑：${s.album}）` : ''} [${s.durationFormatted || '--'}]${s.isVip ? ' [VIP曲目]' : ' [免费曲目]'}`,
            `🔗 链接：${s.shareUrl || '--'}`,
            `🎧 音轨状态：${a.available ? `✅ 已生成原生收听 MP3（${Math.round((a.bytes || 0) / 1024)}KB，${a.fullTrack ? '整首完整音轨' : `从 ${a.startSec || 0}s 截取 ${a.clipSec || 0}s`}${a.isTrialClip ? ' · 官方试听段' : ''}）` : `⚠️ 无可播音轨（${a.status}）`}`,
            `📝 双语歌词：${r.lyricsPreview?.length ? `已获取（含翻译：${r.hasTranslation ? '是' : '否'}）` : '纯音乐或暂无歌词'} ｜ 热评：${r.hotCommentsCount || 0} 条`,
            ...(r.lyricsPreview?.length ? ['--- 歌词前几行预览 ---', ...r.lyricsPreview] : []),
        ];
        if (out)
            out.textContent = lines.join('\n');
    }
    catch (err) {
        if (out)
            out.textContent = '❌ 解析失败：' + (err?.message ?? err);
    }
    finally {
        btn.disabled = false;
    }
});
