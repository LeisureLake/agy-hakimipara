import fs from 'node:fs';
import path from 'node:path';
import { fallbackChannel } from '../runtime-error-telemetry.js';
import { execFileSync, spawn } from 'node:child_process';
export { fallbackChannel };
export function validateExternalHttpUrl(rawUrl) {
    const raw = String(rawUrl ?? '').trim();
    if (!raw) {
        return { ok: false, error: '外部链接不能为空' };
    }
    if (/[\u0000-\u001f\u007f]/.test(raw)) {
        return { ok: false, error: '外部链接包含非法控制字符' };
    }
    let parsed;
    try {
        parsed = new URL(raw);
    }
    catch {
        return { ok: false, error: '外部链接格式无效' };
    }
    if (parsed.protocol !== 'https:') {
        return { ok: false, error: '仅允许打开 https:// 外部链接' };
    }
    const host = String(parsed.hostname || '')
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
    if (!host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === '0.0.0.0' ||
        host === '::' ||
        host === '::1' ||
        /^127\./.test(host)) {
        return { ok: false, error: '禁止通过外链工具访问本地或回环地址' };
    }
    return { ok: true, url: parsed.href };
}
export function resolveWindowsDefaultBrowserExe() {
    if (process.platform !== 'win32')
        return '';
    const expandWinEnv = (s) => String(s || '').replace(/%([^%]+)%/g, (_m, k) => process.env[k] || '');
    const regKeys = [
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoiceLatest\\ProgId',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoiceLatest\\ProgId',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice',
        'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice',
    ];
    for (const regKey of regKeys) {
        try {
            const q1 = execFileSync('reg.exe', ['query', regKey, '/v', 'ProgId'], {
                encoding: 'utf8',
                windowsHide: true,
                timeout: 1500,
            });
            const m1 = /\bProgId\s+REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i.exec(q1);
            const progId = String(m1?.[1] || '').trim();
            if (progId && !/[\s\\/]/.test(progId)) {
                const q2 = execFileSync('reg.exe', ['query', `HKCR\\${progId}\\shell\\open\\command`, '/ve'], {
                    encoding: 'utf8',
                    windowsHide: true,
                    timeout: 1500,
                });
                const m2 = /REG_(?:SZ|EXPAND_SZ)\s+([^\r\n]+)/i.exec(q2);
                const cmdRaw = String(m2?.[1] || '').trim();
                const exeMatch = /"([^"]+?\.exe)"/i.exec(cmdRaw) || /^([^\s"]+?\.exe)\b/i.exec(cmdRaw);
                const exePath = expandWinEnv(exeMatch?.[1] || '').trim();
                if (exePath && fs.existsSync(exePath))
                    return exePath;
            }
        }
        catch (cause) {
            fallbackChannel.publish('mcp-console-app:fallback:resolveWindowsDefaultBrowserExe.execFileSync', cause);
        }
    }
    const fallbacks = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        process.env.LOCALAPPDATA
            ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
            : '',
    ].filter(Boolean);
    for (const p of fallbacks) {
        try {
            if (fs.existsSync(p))
                return p;
        }
        catch (cause) {
            fallbackChannel.publish('mcp-console-app:fallback:resolveWindowsDefaultBrowserExe.access', cause);
        }
    }
    return '';
}
export function launchSystemBrowserUrl(url) {
    const target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target) || /[\u0000-\u001f\u007f]/.test(target))
        return false;
    if (process.platform === 'win32') {
        // 严禁使用 rundll32（截断 ?token= 参数）或 explorer.exe（Windows 11 会误开文件管理器）；
        // 直接从注册表读取系统默认浏览器 .exe 拉起，失败回退 PowerShell Start-Process。
        const launchPsFallback = () => {
            try {
                spawn('powershell.exe', [
                    '-NoProfile',
                    '-NonInteractive',
                    '-WindowStyle',
                    'Hidden',
                    '-Command',
                    'Start-Process -FilePath $env:HAKIMI_OPEN_URL',
                ], {
                    detached: true,
                    stdio: 'ignore',
                    windowsHide: true,
                    env: { ...process.env, HAKIMI_OPEN_URL: target },
                }).unref();
            }
            catch (cause) {
                fallbackChannel.publish('mcp-console-app:cleanup:launchPsFallback.unref', cause);
            }
        };
        const browserExe = resolveWindowsDefaultBrowserExe();
        if (browserExe) {
            try {
                const bChild = spawn(browserExe, [target], { detached: true, stdio: 'ignore' });
                bChild.on('error', launchPsFallback);
                bChild.unref();
            }
            catch {
                launchPsFallback();
            }
        }
        else {
            launchPsFallback();
        }
    }
    else if (process.platform === 'darwin') {
        spawn('open', [target], { detached: true, stdio: 'ignore' }).unref();
    }
    else {
        spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
    }
    return true;
}
