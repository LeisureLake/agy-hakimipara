#!/usr/bin/env node
/**
 * 命令行一键在线检查更新与升级插件 (scripts/update-plugin.mjs)
 *
 * 用法：
 *   npm run update:check         检查是否有新版本（自动跟随升级控制页 Beta 开关，也支持 -- --beta / -- --stable）
 *   npm run update               拉取最新代码并无损更新已安装插件（自动跟随升级控制页 Beta 开关）
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import path from 'node:path';
import { checkPluginUpdate, getInstalledPluginDir, isSafeGitBranchName, normalizeUpdaterConfig, performOnlineUpdate, resolveUpdaterTarget, } from '../src/self-updater.js';
import { resolveDataDir } from '../src/runtime-paths.js';
import { discoverClientLanguageServer, callClientLsRpc } from '../src/client-ls-runner.js';
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const forceBeta = args.includes('--beta') || args.includes('--channel=beta');
const forceStable = args.includes('--stable') || args.includes('--channel=stable');
const branchArg = args.find((a) => a.startsWith('--branch='));
const explicitBranch = branchArg ? branchArg.slice('--branch='.length).trim() : '';
if (explicitBranch && !isSafeGitBranchName(explicitBranch)) {
    console.error(`[update] ❌ 非法的分支名称: ${explicitBranch}`);
    process.exit(1);
}
let savedUpdaterCfg = normalizeUpdaterConfig({});
try {
    const cfgPath = path.join(resolveDataDir(), 'config.json');
    if (fs.existsSync(cfgPath)) {
        const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
        savedUpdaterCfg = normalizeUpdaterConfig(raw?.updater);
    }
}
catch {
    traceFallback('scripts.update-plugin:lookup:parse');
}
const target = resolveUpdaterTarget(savedUpdaterCfg, {
    channel: forceBeta ? 'beta' : forceStable ? 'stable' : '',
    branch: explicitBranch,
});
const channelLabel = target.channel === 'beta' ? `🧪 Beta 尝鲜版 (${target.branch})` : `🛡️ 正式版 (${target.branch})`;
const targetPluginDir = getInstalledPluginDir();
try {
    const status = await checkPluginUpdate({
        codeRoot: targetPluginDir,
        repo: target.repo,
        channel: target.channel,
        branch: target.branch,
        betaBranch: savedUpdaterCfg.betaBranch,
    });
    const localChanTag = status.local.channel === 'beta' ? ' [Beta]' : '';
    console.log(`[update] 目标更新通道: ${channelLabel}`);
    console.log(`[update] 当前本地版本: v${status.local.version}${localChanTag} (${status.local.shortSha || '未记录 SHA'})`);
    if (status.branchExists === false) {
        console.log(`[update] 🧪 远端仓库暂未发布独立 Beta 测试分支 (${target.branch})，当前无需更新。`);
        process.exit(0);
    }
    const remoteSuffix = status.remote.commitMessage ? ` - ${status.remote.commitMessage}` : '';
    console.log(`[update] 远端最新版本: v${status.remote.version || '未知'} (${status.remote.shortSha})${remoteSuffix}`);
    if (checkOnly) {
        if (status.hasUpdate) {
            console.log('[update] 🔔 发现新版本可用！运行 `npm run update` 即可一键升级。');
        }
        else if (status.canSwitchToStable) {
            console.log('[update] ↩ 当前运行 Beta 版，运行 `npm run update -- --stable` 可切回正式版。');
        }
        else {
            console.log('[update] ✅ 当前已是该通道最新版本。');
        }
        process.exit(0);
    }
    console.log(`[update] 正在从 GitHub (${channelLabel}) 拉取最新代码并无损更新插件目录...`);
    const res = await performOnlineUpdate({
        codeRoot: targetPluginDir,
        targetPluginDir,
        repo: target.repo,
        channel: target.channel,
        branch: target.branch,
        betaBranch: savedUpdaterCfg.betaBranch,
    });
    const curChanTag = res.current.channel === 'beta' ? ' [Beta]' : '';
    console.log(`[update] ✅ 插件已更新至 v${res.current.version}${curChanTag} (${res.current.shortSha}) [分支: ${res.current.branch} · 方式: ${res.method}]`);
    try {
        const ep = await discoverClientLanguageServer({ force: true });
        if (ep) {
            for (const name of [
                'agy-hakimipara_console',
                'agy-hakimipara_onebot',
                'agy-hakimipara_onebot-host',
                'agy-hakimipara_web-search-safe',
            ]) {
                await callClientLsRpc(ep, 'exa.language_server_pb.LanguageServerService/RefreshMcpServers', { serverName: name });
            }
            console.log('[update] ✅ 已通知正在运行的 Antigravity 客户端热刷新 MCP 服务');
        }
    }
    catch {
        traceFallback('scripts.update-plugin:fallback:discoverClientLanguageServer');
    }
}
catch (err) {
    console.error(`[update] ❌ 更新失败: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
}
