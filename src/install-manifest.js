/**
 * 本地安装器 (scripts/install-local.mjs) 与在线 OTA 自更新器 (src/self-updater.js)
 * 共享的单一事实源文件同步顺序与运行期完整性校验清单 (src/install-manifest.js)
 */
import fs from 'node:fs';
import path from 'node:path';

/** 在写入触发版本指纹变更的 package.json / plugin.json 之前优先同步的目录与文件 */
export const PRE_MANIFEST_SYNC_ITEMS = Object.freeze([
  'mcp_config.json',
  'hooks.json',
  'LICENSE',
  'NOTICE.md',
  'README.md',
  'RULES.md',
  'SECURITY.md',
  'config.example.json',
  'assets',
  'cat-workspace',
  'desktop',
  'hooks',
  'market-catalog',
  'public',
  'roles',
  'scripts',
  'sidecars',
  'skills',
  'src',
  'package-lock.json',
]);

/** 完整同步顺序：package.json 与 plugin.json 严格最后落盘（Issue #85 防外部守护进程半途误判重启） */
export const ITEMS_TO_SYNC = Object.freeze([
  ...PRE_MANIFEST_SYNC_ITEMS,
  'package.json',
  'plugin.json',
]);

/** 离线最小故障注入夹具（< v4.5.0 模拟目录）核心入口兜底集合 */
export const MINIMAL_CORE_VERIFY_FILES = Object.freeze([
  ['src', 'bridge.js'],
  ['src', 'codex-imagegen.js'],
  ['src', 'mcp-onebot-safe.js'],
  ['src', 'mcp-console-app.js'],
  ['sidecars', 'cat_studio', 'main.mjs'],
  ['public', 'console.html'],
]);

/** 完整运行期必需代码与视图模块清单（本地安装与 v4.5.0+ 在线更新共用，消除清单漂移） */
export const REQUIRED_RUNTIME_FILES = Object.freeze([
  ['src', 'bridge.js'],
  ['src', 'bridge-lifecycle.js'],
  ['src', 'install-manifest.js'],
  ['src', 'self-updater.js'],
  ['src', 'owner-context.js'],
  ['src', 'bili-client.js'],
  ['src', 'social-video-extractor.js'],
  ['src', 'image-dhash-decoder.js'],
  ['src', 'bili-qr.js'],
  ['src', 'shared-memory.js'],
  ['src', 'bm25-search.js'],
  ['src', 'qq-card-parser.js'],
  ['src', 'generic-adapter.js'],
  ['src', 'whale-wechat-adapter.js'],
  ['src', 'whale-bridge-launcher.js'],
  ['src', 'whale', 'id-store-and-config.js'],
  ['src', 'whale', 'outbox-and-transport.js'],
  ['src', 'empty-promise-guard.js'],
  ['src', 'routes', 'whale-wechat-routes.js'],
  ['src', 'bridge', 'lifecycle-and-whale-wiring.js'],
  ['src', 'bridge', 'mux-pending-and-notices.js'],
  ['src', 'bridge', 'wake-scheduler-runtime.js'],
  ['src', 'extensions', 'loader-helpers.js'],
  ['src', 'group-enhancements.js'],
  ['src', 'trpg-dice.js'],
  ['src', 'trpg', 'store-and-sheets.js'],
  ['src', 'trpg-deck.js'],
  ['src', 'trpg-log.js'],
  ['src', 'trpg-helpdoc.js'],
  ['src', 'trpg-team-and-names.js'],
  ['src', 'trpg-dice-pools-and-copy.js'],
  ['src', 'tabletop-builtin-bank.js'],
  ['src', 'tabletop-games.js'],
  ['src', 'routes', 'tabletop.js'],
  ['src', 'bot-permissions.js'],
  ['src', 'silence-judge.js'],
  ['src', 'memory-sqlite.js'],
  ['src', 'codex-imagegen.js'],
  ['src', 'mcp-onebot-safe.js'],
  ['src', 'onebot-mcp', 'extended-agent-tools.js'],
  ['src', 'bridge', 'aux-runtime-wiring.js'],
  ['src', 'runtime-error-telemetry.js'],
  ['src', 'bridge', 'session-registry.js'],
  ['src', 'bridge', 'outbound-reply-pipeline.js'],
  ['src', 'market-remote-import.js'],
  ['public', 'views', 'market-publish.js'],
  ['src', 'onebot-mcp', 'runtime-config-and-http.js'],
  ['src', 'memory', 'schema-and-migrations.js'],
  ['src', 'memory', 'wiki-dlq-and-relations.js'],
  ['src', 'client-ls', 'model-catalog-and-bootstrap.js'],
  ['src', 'client-ls', 'transcript-and-trajectory.js'],
  ['src', 'client-ls', 'conversation-archiver.js'],
  ['src', 'agy', 'prompt-budget-and-preview.js'],
  ['src', 'agy', 'bot-home-isolation.js'],
  ['src', 'agy', 'cli-turn-executor.js'],
  ['src', 'agy', 'client-ls-and-external-turns.js'],
  ['src', 'memory', 'self-promises-and-history.js'],
  ['src', 'slang-packs.js'],
  ['src', 'routes', 'slang-admin-routes.js'],
  ['src', 'routes', 'console-admin-transports-and-roles.js'],
  ['src', 'console-template-assembler.js'],
  ['src', 'desktop-cursor-backoff.js'],
  ['src', 'memory', 'text-and-member-heuristics.js'],
  ['src', 'memory', 'star-map-and-backfill.js'],
  ['src', 'wallpaper', 'scene-compositor.js'],
  ['src', 'external-chat-tools.js'],
  ['src', 'mcp-console-compactor.js'],
  ['src', 'mcp-console-app.js'],
  ['src', 'desktop-pet.js'],
  ['src', 'douyin-im-dom.js'],
  ['src', 'load-monitor.js'],
  ['src', 'mux-queue.js'],
  ['src', 'extension-modules.js'],
  ['src', 'extension-market.js'],
  ['src', 'wallpaper-engine.js'],
  ['src', 'routes', 'desktop-pet.js'],
  ['src', 'routes', 'image-response.js'],
  ['src', 'routes', 'wallpaper-routes.js'],
  ['src', 'routes', 'social-v2-wechat-file.js'],
  ['desktop', 'main.mjs'],
  ['sidecars', 'cat_studio', 'main.mjs'],
  ['sidecars', 'pet', 'main.mjs'],
  ['scripts', 'run-tests.mjs'],
  ['public', 'console.html'],
  ['public', 'views', 'studio-and-shared-ops.js'],
  ['public', 'views', 'social-v2-proactive-and-groups.js'],
  ['public', 'views', 'liquid-glass-enhancers.js'],
  ['public', 'views', 'liquid-glass-optics.js'],
  ['src', 'onebot', 'presets-and-local-discovery.js'],
  ['src', 'onebot-mcp', 'read-and-history-tools.js'],
  ['src', 'memory', 'sleep-consolidation.js'],
  ['src', 'memory', 'recall-explainer.js'],
  ['src', 'routes', 'social-v2-wait-and-inspect.js'],
  ['src', 'routes', 'social-v2-route-helpers.js'],
  ['public', 'partials', '08-access-ops-market.html'],
  ['public', 'partials', '07-social-engine.html'],
  ['public', 'partials', '06-cat-memory.html'],
  ['public', 'partials', '05-persona-studio.html'],
  ['public', 'partials', '04-live-and-sessions.html'],
  ['public', 'partials', '03-media-platforms.html'],
  ['public', 'partials', '02-onboarding.html'],
  ['public', 'partials', '01-overview-and-doctor.html'],
  ['public', 'views', 'memory-starmap.js'],
  ['public', 'views', 'overview-dashboard.js'],
  ['public', 'views', 'poll-scheduler.js'],
  ['src', 'memory', 'affection-and-profiles.js'],
  ['src', 'routes', 'social-v2-wake-and-wait.js'],
  ['src', 'bridge', 'domain-context-facade.js'],
  ['src', 'tts-short-phrase-cache.js'],
  ['public', 'pet.html'],
  ['public', 'views', 'view-registry.js'],
  ['public', 'views', 'core.js'],
  ['public', 'views', 'external-reasoning.js'],
  ['public', 'views', 'router.js'],
  ['public', 'views', 'memory.js'],
  ['public', 'views', 'memory-audit-wiki.js'],
  ['public', 'views', 'social-v2.js'],
  ['public', 'views', 'social-v2-addons.js'],
  ['public', 'views', 'updater-shared.js'],
  ['public', 'views', 'market.js'],
  ['public', 'views', 'sidebar-nav-logic.js'],
  ['public', 'views', 'sidebar-nav.js'],
  ['public', 'views', 'sticker-manager.js'],
  ['public', 'views', 'liquid-glass.js'],
  ['public', 'views', 'pet-stage.js'],
  ['public', 'views', 'wallpaper-prism.js'],
  ['src', 'client-ls', 'first-output-stall.js'],
  ['src', 'routes', 'console-admin-ui-prefs.js'],
  ['src', 'agy', 'unary-rpc-router.js'],
  ['src', 'external-chat-probe.js'],
  ['public', 'views', 'social-v2-tts.js'],
  ['public', 'views', 'whitelist-form.js'],
]);

/** 生产运行期必需第三方依赖包清单 */
export const REQUIRED_DEP_FILES = Object.freeze([
  ['node_modules', '@modelcontextprotocol', 'sdk', 'package.json'],
  ['node_modules', 'zod', 'package.json'],
  ['node_modules', 'acorn', 'package.json'],
  ['node_modules', 'tiny-inflate', 'package.json'],
]);

export function verifyPluginRuntimeFiles(rootDir, {
  requireFull = true,
  includeDeps = false,
  errorPrefix = '安装完整性校验失败',
} = {}) {
  const list = requireFull ? REQUIRED_RUNTIME_FILES : MINIMAL_CORE_VERIFY_FILES;
  for (const segs of list) {
    const f = path.join(rootDir, ...segs);
    if (!fs.existsSync(f) || fs.statSync(f).size === 0) {
      throw new Error(`${errorPrefix}：缺失或空文件 ${segs.join('/')}`);
    }
  }
  if (includeDeps) {
    for (const segs of REQUIRED_DEP_FILES) {
      const f = path.join(rootDir, ...segs);
      if (!fs.existsSync(f) || fs.statSync(f).size === 0) {
        throw new Error(`${errorPrefix}：缺失或空文件 ${segs.join('/')}`);
      }
    }
  }
}
