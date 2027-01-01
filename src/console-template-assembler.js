/**
 * 控制台 HTML 分片模板递归组装器 (src/console-template-assembler.js)
 *
 * 支持 `<!-- @include partials/xxx.html -->` 指令递归展开，
 * 内置目录越界防护、URL/file:// 参数自动转换与全分片 `mtimeMs:size` 零读盘指纹缓存。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// HTTP and embedded MCP consoles share classic scripts and cannot use module imports.
// Each row is a startup group, in dependency order. Preserve unknown extension slots,
// and never move a view across inline code or a different (non-deferred) script.
const viewOrder = [
    'view-registry poll-scheduler store core',
    'persona v5-role-editor v5-role-composition v5-role-sharing persona-soul-market persona-companion-and-pet v5-companion-calendar v5-pet-console',
    'external-reasoning v5-model-engine models v5-effort-control v5-model-scopes small-model-hub',
    'sessions v5-session-list v5-session-details v5-session-editors v5-session-actions',
    'social-v2 v5-social-form v5-social-hub v5-social-activity liquid-segmented',
    'v5-proactive-groups v5-owner-status v5-owner-settings social-v2-proactive-and-groups v5-reply-speed social-v2-tts qzone-browse-history',
    'v5-music-options v5-trpg-options v5-fact-check-options social-v2-addons v5-tabletop-options',
    'slang-security v5-slang-catalog v5-access-requests',
    'v5-overview-metrics v5-overview-cards v5-overview-preview overview-dashboard stability-observability hakimi-heart-panel',
    'navigation-motion v5-navigation-overlays v5-route-layout v5-route-status router v5-route-actions console-search',
    'v5-usage-chart usage live v5-live-sessions v5-live-blocks v5-live-stream',
    'v5-connection-guide v5-channel-setup onboarding v5-external-models onboarding-presets-and-doctor',
    'v5-wake-presets v5-wake-cards v5-console-doctor bot-chat onboarding-wechat v5-whale-launcher',
    'memory-growth memory-formatters memory-avatars memory v5-memory-admin v5-memory-profile',
    'v5-starmap-controls memory-starmap v5-memory-groups v5-memory-records v5-memory-recall v5-memory-links memory-audit-wiki',
    'v5-range-motion v5-update-dialog v5-wake-settings updater-shared whitelist-form',
    'studio-and-shared-ops v5-extension-table v5-studio-editor v5-media-archive market-diagnostics market-install market-cards market-panels market-operations',
    'market-developer v5-extension-capsule v5-market-browser v5-market-library market market-publish v5-sticker-cards sticker-manager',
    'v5-bili-accounts v5-wallpaper-storage v5-appearance bilibili v5-wallpaper-gallery wallpaper-prism',
    'v5-douyin-playback douyin v5-douyin-controls ncm',
    'sidebar-nav-logic v5-sidebar-reorder sidebar-nav sidebar-customizer',
    'liquid-glass-optics v5-glass-controls v5-glass-droplets v5-glass-springs v5-glass-surface',
    'liquid-glass liquid-glass-toggle v5-glass-selects v5-glass-popovers liquid-glass-enhancers',
    'v5-owner-control v5-ops-panels ops-hub',
].flatMap(group => group.split(' '));
const viewRank = new Map(viewOrder.map((name, index) => [name, index]));
const deferredView = /<script src="\/views\/([a-z0-9-]+)\.js" defer><\/script>/g;
export function orderConsoleViews(html) {
    return html.replace(/(?:<script src="\/views\/[a-z0-9-]+\.js" defer><\/script>\s*)+/g, block => {
        const views = [...block.matchAll(deferredView)]
            .filter(match => viewRank.has(match[1]))
            .sort((a, b) => viewRank.get(a[1]) - viewRank.get(b[1]));
        let next = 0;
        return block.replace(deferredView, (tag, name) => viewRank.has(name) ? views[next++][0] : tag);
    });
}
const ASSEMBLED_CACHE = new Map();
const INCLUDE_DIRECTIVE_RE = /<!--\s*@include\s+([A-Za-z0-9_./-]+\.html)\s*-->/g;
export function clearConsoleTemplateCache() {
    ASSEMBLED_CACHE.clear();
}
function assembleInternal(entryFilePath, { rootDir = '', maxDepth = 6 } = {}) {
    const normalizedEntry = entryFilePath instanceof URL ||
        (typeof entryFilePath === 'string' && entryFilePath.startsWith('file://'))
        ? fileURLToPath(entryFilePath)
        : String(entryFilePath || '');
    const entryAbs = path.resolve(normalizedEntry);
    const baseRoot = path.resolve(rootDir || path.dirname(entryAbs));
    const baseRootWithSep = baseRoot.endsWith(path.sep) ? baseRoot : baseRoot + path.sep;
    const cached = ASSEMBLED_CACHE.get(entryAbs);
    if (cached && cached.baseRoot === baseRoot) {
        let allFresh = true;
        for (const [depPath, expectedSig] of cached.deps) {
            try {
                const st = fs.statSync(depPath);
                if (`${st.mtimeMs}:${st.size}` !== expectedSig) {
                    allFresh = false;
                    break;
                }
            }
            catch {
                allFresh = false;
                break;
            }
        }
        if (allFresh) {
            return { html: cached.html, files: [...cached.deps.keys()] };
        }
    }
    const deps = new Map();
    function expandFile(absFile, depth, stack) {
        if (depth > maxDepth) {
            throw new Error(`模板分片嵌套超过最大深度 (${maxDepth}): ${absFile}`);
        }
        if (absFile !== baseRoot && !absFile.startsWith(baseRootWithSep)) {
            throw new Error(`模板分片路径越界被拦截 (escaped root directory): ${absFile}`);
        }
        if (stack.has(absFile)) {
            throw new Error(`检测到循环模板分片引用: ${absFile}`);
        }
        const st = fs.statSync(absFile);
        deps.set(absFile, `${st.mtimeMs}:${st.size}`);
        const raw = fs.readFileSync(absFile, 'utf8');
        if (!raw.includes('@include'))
            return raw;
        const nextStack = new Set(stack);
        nextStack.add(absFile);
        return raw.replace(INCLUDE_DIRECTIVE_RE, (_full, relTarget) => {
            const targetAbs = path.resolve(baseRoot, String(relTarget || '').trim());
            return expandFile(targetAbs, depth + 1, nextStack);
        });
    }
    const expanded = expandFile(entryAbs, 0, new Set());
    const html = path.basename(entryAbs) === 'console.html' ? orderConsoleViews(expanded) : expanded;
    ASSEMBLED_CACHE.set(entryAbs, { html, deps, baseRoot });
    return { html, files: [...deps.keys()] };
}
export function assembleConsoleTemplate(entryFilePath, options) {
    const result = assembleInternal(entryFilePath, options || {});
    if (options && typeof options === 'object') {
        return result;
    }
    return result.html;
}
export function readConsoleHtmlCached(codeRoot) {
    const publicDir = path.join(codeRoot, 'public');
    const entry = path.join(publicDir, 'console.html');
    return assembleInternal(entry, { rootDir: publicDir }).html;
}
