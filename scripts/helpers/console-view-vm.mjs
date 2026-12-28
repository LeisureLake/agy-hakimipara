/**
 * 前端原生视图脚本 VM 行为测试加载器 (scripts/helpers/console-view-vm.mjs)
 *
 * 供前端 DOM/VM 行为单测按视图逻辑名加载 `public/views/<name>.js`（自动按真实加载顺序合并已拆分子视图），
 * 避免各测试脚本直接耦合 `fs.readFileSync('public/views/...')` 物理单文件路径。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const VIEW_BUNDLES = Object.freeze({
    persona: ['persona.js', 'persona-soul-market.js', 'persona-companion-and-pet.js'],
    memory: [
        'memory-formatters.js',
        'memory-avatars.js',
        'memory.js',
        'memory-starmap.js',
        'memory-growth.js',
        'memory-audit-wiki.js',
    ],
    'social-v2': [
        'social-v2.js',
        'liquid-segmented.js',
        'social-v2-proactive-and-groups.js',
        'social-v2-addons.js',
    ],
    'updater-shared': ['updater-shared.js', 'sticker-manager.js', 'studio-and-shared-ops.js'],
    onboarding: ['onboarding.js', 'onboarding-presets-and-doctor.js', 'onboarding-wechat.js'],
    router: ['overview-dashboard.js', 'navigation-motion.js', 'router.js', 'console-search.js'],
    'liquid-glass': [
        'liquid-glass-optics.js',
        'liquid-glass.js',
        'liquid-glass-toggle.js',
        'liquid-glass-enhancers.js',
    ],
    market: [
        'market-diagnostics.js',
        'market-install.js',
        'market-cards.js',
        'market-panels.js',
        'market-operations.js',
        'market.js',
        'market-publish.js',
    ],
});
export function readConsoleViewSource(viewName, { includeCompanions = true } = {}) {
    const clean = String(viewName || '')
        .trim()
        .replace(/\.js$/i, '');
    if (!/^[a-z0-9_-]+$/i.test(clean))
        throw Error('Invalid view name');
    const files = (includeCompanions ? VIEW_BUNDLES[clean] : undefined) ?? [clean + '.js'];
    return files
        .map((fn) => fs.readFileSync(path.join(ROOT, 'public', 'views', fn), 'utf8'))
        .join('\n');
}
export function evalConsoleViewInVm(viewName, sandbox = {}, options = {}) {
    const code = readConsoleViewSource(viewName, options);
    return vm.runInNewContext(code, sandbox, { filename: `public/views/${viewName}.js` });
}
