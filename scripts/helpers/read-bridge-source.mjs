import fs from 'node:fs';
import path from 'node:path';
const PRE_ENTRY_BRIDGE_MODULES = ['aux-runtime-wiring.js'];
const CANONICAL_BRIDGE_MODULES = [
    'bootstrap-fs-and-lock.js',
    'role-preset-files.js',
    'config-and-token-guard.js',
    'sticker-library-runtime.js',
    'voice-and-music-runtime.js',
    'v2-media-and-voice-actions.js',
    'sticker-collect-and-notes.js',
    'slang-runtime.js',
    'delivery-cursors.js',
    'companion-and-slow-runtime.js',
    'session-registry.js',
    'outbound-reply-pipeline.js',
    'bili-poll-runtime.js',
    'bili-and-reminder-scheduler.js',
    'token-and-mode-lifecycle.js',
    'contacts-and-session-runner.js',
    'console-shell.js',
    'console-server-runtime.js',
    'burst-and-v2-sender.js',
    'media-pipeline.js',
    'social-v1-engine.js',
    'social-v2-wake-and-role-helpers.js',
    'simple-question-budget.js',
    'owner-proactive-scheduler.js',
    'social-v2-persistence.js',
    'qq-send-chain-and-prompt-queue.js',
    'group-member-reply-resolver.js',
    'audit-and-tool-log.js',
    'social-v2-snapshot-and-notices.js',
    'wake-scheduler-runtime.js',
    'wake-prompt-and-scheduler.js',
    'incoming-command-and-chat-handler.js',
    'incoming-extensions.js',
    'incoming-tabletop.js',
    'mux-pending-and-notices.js',
    'mux-and-notice-runtime.js',
    'lifecycle-and-whale-wiring.js',
];
export function readBridgeSourceTree(rootDir = process.cwd()) {
    const srcDir = path.join(rootDir, 'src');
    const bridgeEntry = fs.readFileSync(path.join(srcDir, 'bridge.js'), 'utf8');
    const bridgeModDir = path.join(srcDir, 'bridge');
    if (!fs.existsSync(bridgeModDir))
        return bridgeEntry;
    const source = (name) => path.join(bridgeModDir, name);
    const files = new Set(fs
        .readdirSync(bridgeModDir)
        .filter((name) => name.endsWith('.js'))
        .sort());
    const take = (names) => names.filter((name) => files.delete(name)).map((name) => fs.readFileSync(source(name), 'utf8'));
    const before = take(PRE_ENTRY_BRIDGE_MODULES);
    const after = take(CANONICAL_BRIDGE_MODULES);
    return [...before, bridgeEntry, ...after, ...take([...files])].join('\n');
}
