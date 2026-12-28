/**
 * 测试辅助：当历史回归测试静态读取被拆分的父模块源码（或直接用 vm.runInNewContext 执行单文件前端脚本）时，
 * 按真实加载顺序自动拼接其前置/后置无环子模块源码（check-all.mjs 仍严格检查真实单文件物理行数）。
 * 注意：当调用方来自 src/ 生产模块（如 mcp-console-app.js 或 console-template-assembler.js）
 * 或全量按 console.html <script> 标签顺序加载视图的沙箱（如 createLiquidGlassBatchHarness）时，
 * 必须原样返回真实单文件，避免重复拼接子模块。
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const COMPANION_MODULES = Object.freeze({
    'src/client-ls-runner.js': {
        before: ['src/client-ls/model-catalog-and-bootstrap.js'],
    },
    'src/whale-wechat-adapter.js': {
        before: [
            'src/whale/id-store-and-config.js',
            'src/whale/outbox-and-transport.js',
            'src/whale/extension-and-admin-dispatch.js',
            'src/whale/send-permission-and-status.js',
        ],
    },
    'src/trpg-dice.js': {
        before: ['src/trpg/store-and-sheets.js'],
    },
    'src/bili-client.js': {
        before: ['src/bili/helpers-and-wbi.js'],
    },
    'src/douyin-cdp.js': {
        before: ['src/douyin/cdp-helpers-and-capture.js'],
    },
    'src/remote-task-runner.js': {
        before: ['src/remote-task/command-and-prompt.js'],
    },
    'src/extensions-loader.js': {
        after: ['src/extensions/loader-helpers.js'],
    },
    'src/bridge/mux-and-notice-runtime.js': {
        after: ['src/bridge/mux-pending-and-notices.js'],
    },
    'src/bridge/wake-prompt-and-scheduler.js': {
        after: ['src/bridge/wake-scheduler-runtime.js'],
    },
    'src/memory-sqlite.js': {
        after: [
            'src/memory/affection-and-profiles.js',
            'src/memory/recall-scope.js',
            'src/memory/lexical-recall.js',
            'src/memory/hybrid-recall.js',
            'src/memory/self-promises-and-history.js',
            'src/memory/schema-and-migrations.js',
            'src/memory/wiki-dlq-and-relations.js',
            'src/memory/text-and-member-heuristics.js',
            'src/memory/star-map-and-backfill.js',
            'src/memory/recall-explainer.js',
            'src/memory/sleep-consolidation.js',
            'src/memory/linked-groups.js',
            'src/memory/embedding-sync.js',
            'src/memory/prompt-injection.js',
        ],
    },
    'src/mcp-onebot-safe.js': {
        after: [
            'src/onebot-mcp/read-and-history-tools.js',
            'src/onebot-mcp/extended-agent-tools.js',
            'src/onebot-mcp/runtime-config-and-http.js',
        ],
    },
    'src/onebot-client.js': {
        after: ['src/onebot/presets-and-local-discovery.js'],
    },
    'src/routes/console-admin.js': {
        after: ['src/routes/slang-admin-routes.js'],
    },
    'src/routes/social-v2-core.js': {
        after: ['src/routes/social-v2-route-helpers.js', 'src/routes/social-v2-wake-and-wait.js'],
    },
    'src/routes/social-v2-media.js': {
        after: ['src/routes/social-v2-wechat-file.js', 'src/routes/social-v2-wait-and-inspect.js'],
    },
    'scripts/install-local.mjs': {
        before: ['src/install-manifest.js'],
    },
    'public/views/liquid-glass.js': {
        before: ['public/views/liquid-glass-optics.js'],
        after: ['public/views/liquid-glass-enhancers.js'],
    },
    'public/views/social-v2.js': {
        after: ['public/views/social-v2-proactive-and-groups.js', 'public/views/social-v2-addons.js'],
    },
    'public/views/updater-shared.js': {
        after: ['public/views/sticker-manager.js', 'public/views/studio-and-shared-ops.js'],
    },
    'public/views/memory.js': {
        after: [
            'public/views/memory-starmap.js',
            'public/views/memory-growth.js',
            'public/views/memory-audit-wiki.js',
        ],
    },
    'public/views/persona.js': {
        after: ['public/views/persona-soul-market.js', 'public/views/persona-companion-and-pet.js'],
    },
    'public/views/router.js': {
        before: ['public/views/overview-dashboard.js', 'public/views/navigation-motion.js'],
        after: ['public/views/console-search.js'],
    },
    'public/views/onboarding.js': {
        after: ['public/views/onboarding-presets-and-doctor.js', 'public/views/onboarding-wechat.js'],
    },
    'public/styles/components.css': {
        after: [
            'public/styles/components-market-and-views.css',
            'public/styles/components-sections.css',
        ],
    },
    'public/styles/liquid-glass.css': {
        after: ['public/styles/liquid-glass-dark.css'],
    },
});
const read = fs.readFileSync;
let installed = false;
export function installSplitSourceTestShim(repoRoot) {
    if (installed)
        return;
    const root = path.resolve(repoRoot);
    function companions(names = []) {
        return names.flatMap((name) => {
            try {
                return [read(path.join(root, name), 'utf8')];
            }
            catch {
                return [];
            }
        });
    }
    // Preserve the overloaded Node API including binary reads and file descriptors.
    fs.readFileSync = new Proxy(read, {
        apply(target, receiver, args) {
            const raw = Reflect.apply(target, receiver, args);
            const [file] = args;
            if (typeof raw !== 'string' || !(typeof file === 'string' || file instanceof URL))
                return raw;
            let name;
            try {
                name = path
                    .relative(root, file instanceof URL ? fileURLToPath(file) : file)
                    .split(path.sep)
                    .join('/');
            }
            catch {
                return raw;
            }
            if (!Object.hasOwn(COMPANION_MODULES, name))
                return raw;
            const spec = COMPANION_MODULES[name];
            const stack = String(new Error().stack).replaceAll('\\', '/');
            if (stack.includes('/src/') || stack.includes('createLiquidGlassBatchHarness'))
                return raw;
            return [...companions(spec.before), raw, ...companions(spec.after)].join('\n');
        },
    });
    installed = true;
    syncBuiltinESMExports();
}
