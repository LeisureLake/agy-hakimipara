import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { compactCssPreservingStrings, compactJsPreservingTemplates } from '../mcp-console-compactor.js';
const require = createRequire(import.meta.url);
// Restore the core sheets synchronously in the existing theme bootstrap, before
// the body is parsed. Keep the theme overrides last and directly inspectable.
export function inlineConsoleStyles(html, codeRoot) {
    const bootstrap = /<script>([\s\S]*?)<\/script>/i;
    if (!bootstrap.test(html))
        throw new Error('Missing console theme bootstrap');
    const link = /<link\s+rel="stylesheet"\s+href="\/styles\/([a-z0-9-]+\.css)(?:\?[^"]*)?"\s*\/?>/gi;
    const packed = [];
    const result = html.replace(link, (_match, name) => {
        const cssText = compactCssPreservingStrings(fs.readFileSync(path.join(codeRoot, 'public', 'styles', name), 'utf8'));
        if (![
            'base.css',
            'components.css',
            'components-market-and-views.css',
            'components-sections.css',
            'liquid-glass.css',
            'liquid-glass-dark.css',
            'qzone-browse-history.css',
        ].includes(name)) {
            return '<style>' + cssText.replace(/<\/style/gi, '<\\/style') + '</style>';
        }
        const cssBytes = Buffer.from(cssText, 'utf8');
        const data = deflateRawSync(cssBytes, { level: 9 }).toString('base64');
        packed.push('<style data-mcp-css="' + data + '" data-size="' + cssBytes.length + '"></style>');
        return '';
    });
    // The pinned CommonJS decoder is self-contained. Scope module.exports to
    // this IIFE and include its license in the distributed single-file app.
    const inflatePath = require.resolve('tiny-inflate');
    const license = fs.readFileSync(path.join(path.dirname(inflatePath), 'LICENSE'), 'utf8');
    const inflate = compactJsPreservingTemplates(fs.readFileSync(inflatePath, 'utf8'));
    const restore = `
/* tiny-inflate: ${license} */
(function(module){
${inflate}
for(const sheet of document.querySelectorAll("style[data-mcp-css]")){
  const bytes = Uint8Array.from(atob(sheet.dataset.mcpCss), c => c.charCodeAt(0));
  const css = module.exports(bytes, new Uint8Array(Number(sheet.dataset.size)));
  sheet.textContent = new TextDecoder().decode(css);
  delete sheet.dataset.mcpCss;
  delete sheet.dataset.size;
  document.head.appendChild(sheet);
}
window.__catTinyInflate = module.exports;
})({});`;
    return result.replace(bootstrap, (_, theme) => packed.join('') + '<script>' + compactJsPreservingTemplates(theme) + '\n' + restore + '</script>');
}
const MCP_SLIM_SECTIONS = [
    'section-reference',
    'section-slang',
    'section-image-studio',
    'ovClientLsSpeedupDrawer',
    'ovStabilityDiagDrawer',
    'section-join-requests',
    'section-v2-trpg',
    'section-v2-tabletop',
    'section-v2-qzone',
    'section-engine',
    'section-v2-idiom',
    'section-v2-factcheck',
    'section-bili-roam',
    'section-ncm-cards',
    'section-ncm-room',
    'section-ncm-stage',
    'section-ncm-account',
    'section-sticker-ops',
    'section-companion-state',
    'section-group-styles',
    'section-shared-memory',
    'section-douyin-social',
    'section-semantic-aux',
    'section-bili-auth',
    'section-bili-config',
    'section-remote-task',
    'section-maintenance',
    'section-media-limits',
    'roleCoCreateDetails',
    'roleBondDiaryDetails',
    'section-usage',
    'section-whitelist-hub',
    'section-discord-bot',
    'section-telegram-bot',
    'section-douyin-now',
    'section-ncm-config',
    'section-generic-channel',
    'section-douyin-browser',
    'section-douyin-config',
    'section-config-migration',
    'section-bot-permissions',
    'section-onboarding-checklist',
    'section-overview-capabilities',
    'section-onboarding-step2',
    'section-onboarding-launcher',
    'affConfigDetails',
    'v2SmartChimeRhythmDetails',
    'v2OpDebugDetails',
    'section-sessions',
    'v2TtsRoleBindingDetails',
    'roleLorebookDetails',
    'v2RemindersDetails',
    'v2ImageSearch',
    'v2MusicConfigPage',
    'memPaneGroups',
    'v2PanelAdvanced',
    'v2Tools',
    'localInstallModalOverlay',
    'modPublishModalOverlay',
];
export function packDeveloperKitJson(jsText) {
    const prefix = 'function getDeveloperKit(){return kit ??= ';
    const idx = jsText.indexOf(prefix);
    if (idx < 0)
        return jsText;
    const jsonStart = idx + prefix.length;
    const endIdx = jsText.indexOf(';}', jsonStart);
    if (endIdx < 0)
        return jsText;
    const rawJson = jsText.slice(jsonStart, endIdx);
    try {
        JSON.parse(rawJson);
    }
    catch {
        return jsText;
    }
    const rawBytes = Buffer.from(rawJson, 'utf8');
    const packed = deflateRawSync(rawBytes, { level: 9 }).toString('base64');
    if (packed.length + 180 >= rawBytes.length)
        return jsText;
    const replacement = `function getDeveloperKit(){return kit ??= JSON.parse(new TextDecoder().decode(window.__catTinyInflate(Uint8Array.from(atob("${packed}"),function(c){return c.charCodeAt(0);}),new Uint8Array(${rawBytes.length}))))`;
    return jsText.slice(0, idx) + replacement + jsText.slice(endIdx);
}
/**
 * 将非首屏面板的容器 innerHTML 使用 deflateRawSync + Base64 无损压缩，
 * 由合并视图 IIFE 首行调用 window.__catTinyInflate 同步还原（零 eval、兼容 default-src 'none' CSP）。
 */
export function packConsoleSections(html) {
    let out = html;
    for (const id of MCP_SLIM_SECTIONS) {
        const marker = `id="${id}"`;
        const idIdx = out.indexOf(marker);
        if (idIdx < 0)
            continue;
        const openStart = out.lastIndexOf('<', idIdx);
        if (openStart < 0)
            continue;
        const tagMatch = /^<([a-z0-9-]+)/i.exec(out.slice(openStart, idIdx));
        if (!tagMatch)
            continue;
        const tag = tagMatch[1].toLowerCase();
        const openEnd = out.indexOf('>', idIdx);
        if (openEnd < 0)
            continue;
        const openTag = out.slice(openStart, openEnd + 1);
        if (openTag.includes('data-mcp-html='))
            continue;
        // Match nested containers without consuming adjacent controls.
        let depth = 1;
        let cursor = openEnd + 1;
        let closeStart = -1;
        while (depth > 0 && cursor < out.length) {
            const nextOpen = out.indexOf('<' + tag, cursor);
            const nextClose = out.indexOf('</' + tag + '>', cursor);
            if (nextClose < 0)
                break;
            if (nextOpen >= 0 && nextOpen < nextClose) {
                const chAfter = out.charAt(nextOpen + tag.length + 1);
                if (/[\t\n\r >]/.test(chAfter)) {
                    depth += 1;
                }
                cursor = nextOpen + tag.length + 1;
            }
            else {
                depth -= 1;
                if (depth === 0) {
                    closeStart = nextClose;
                    break;
                }
                cursor = nextClose + tag.length + 3;
            }
        }
        if (closeStart < 0)
            continue;
        const inner = out.slice(openEnd + 1, closeStart);
        const innerBytes = Buffer.from(inner, 'utf8');
        if (innerBytes.length < 1536)
            continue;
        const packed = deflateRawSync(innerBytes, { level: 9 }).toString('base64');
        if (packed.length + 64 >= innerBytes.length)
            continue;
        const newOpen = openTag.slice(0, -1) + ` data-mcp-html="${packed}" data-mcp-size="${innerBytes.length}">`;
        out = out.slice(0, openStart) + newOpen + out.slice(closeStart);
    }
    return out;
}
/**
 * 提取高频重复的 <svg class="lg-sf-ico"> 内联图标为 <symbol> 定义注入 #lgSvgDefs，
 * 完整保留原 <svg> 的 stroke/fill/viewBox 属性以确保零视觉差异。
 */
export function deduplicateInlineSvgIcons(html) {
    const defsEnd = html.indexOf('</defs></svg>');
    if (defsEnd < 0)
        return html;
    const svgRe = /<svg\s+([^>]*class="[^"]*\blg-sf-ico\b[^"]*"[^>]*)>([\s\S]*?)<\/svg>/gi;
    const freq = new Map();
    let m;
    while ((m = svgRe.exec(html)) !== null) {
        const attrs = m[1];
        const body = m[2].trim();
        if (/\bid\s*=/.test(attrs) || !body || body.includes('<use '))
            continue;
        const key = body;
        freq.set(key, (freq.get(key) || 0) + 1);
    }
    const symbolIdByBody = new Map();
    const symbols = [];
    let idx = 0;
    for (const [body, count] of freq.entries()) {
        if (count < 3 || body.length < 40)
            continue;
        const symId = `mc-ico-${idx++}`;
        symbolIdByBody.set(body, symId);
        symbols.push(`<symbol id="${symId}" viewBox="0 0 24 24">${body}</symbol>`);
    }
    if (!symbols.length)
        return html;
    let out = html.slice(0, defsEnd) + symbols.join('') + html.slice(defsEnd);
    out = out.replace(svgRe, (full, attrs, bodyRaw) => {
        const body = bodyRaw.trim();
        if (/\bid\s*=/.test(attrs))
            return full;
        const symId = symbolIdByBody.get(body);
        if (!symId)
            return full;
        return `<svg ${attrs}><use href="#${symId}"/></svg>`;
    });
    return out;
}
