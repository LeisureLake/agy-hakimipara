#!/usr/bin/env node
/**
 * QQ 猫猫工作区与客户端会话 PreToolUse 安全守卫（fail-closed）
 *
 * 仅放行：
 * 1. OneBot 聊天与安全搜索 MCP 工具（onebot / onebot-host / web-search-safe，含 qq-cat-runtime_ 与 agy-hakimipara_ 前缀）
 * 2. 只读联网搜索与回合控制内置工具（search_web / finish / wait）
 * 3. 内置生图工具（generate_image / image-generator 子代理及受限的会话树内子代理 send_message 通信）
 * 4. view_file / read_file 仅限读取 .gemini/{antigravity,antigravity-cli,antigravity-ide}/mcp/ 白名单 schema 或当前会话媒体图片/默认主设图
 *
 * 其余任何本机命令执行、文件读写、浏览器操控、子代理调度一律硬拒绝（deny），
 * 防止群聊中的提示词注入操控宿主机。
 */
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const pluginPrefixes = ['', 'qq-cat-runtime_', 'agy-hakimipara_', 'antigravity-qq-cat_'];
const standardServers = pluginPrefixes.flatMap((prefix) => ['onebot', 'onebot-host', 'web-search-safe'].map((name) => prefix + name));
const OWNER_ONLY_MCP_SERVERS = new Set(pluginPrefixes.map((prefix) => prefix + 'qq-file-bridge'));
const ALLOWED_MCP_SERVERS = new Set([...standardServers, ...OWNER_ONLY_MCP_SERVERS]);
const QQ_FILE_BRIDGE_TOOL_RE = /(?:^|[_/])(qq_file_bridge_status|qq_list_recent_files|qq_download_file|qq_send_file)$/i;
const QQ_FILE_BRIDGE_DENY_REASON = '安全边界：QQ 文件桥 (qq-file-bridge) 仅限主人 QQ 私聊会话调用，群聊及非主人会话禁止访问本机文件收发工具。';
const ALLOWED_TOOL_PREFIXES = [...ALLOWED_MCP_SERVERS]
    .flatMap((name) => ['mcp_' + name + '_', 'mcp__' + name + '__'])
    .concat(['qq_', 'bili_', 'douyin_', 'music_', 'ncm_']);
const ALLOWED_EXACT_TOOLS = new Set(['search_web', 'finish', 'wait']);
const PRODUCT_DIRS = ['antigravity-cli', 'antigravity', 'antigravity-ide'];
const PLUGIN_PACKAGE_DIRS = ['agy-hakimipara', 'qq-cat-runtime', 'antigravity-qq-cat'];
const __filename = fileURLToPath(import.meta.url);
const REPO_ASSETS_DIR = path.resolve(path.dirname(__filename), '..', '..', '..', '..', 'assets');
const ALLOWED_GEN_IMG_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const ALLOWED_CAT_AVATAR_FILE_RE = /^cat-avatar\.(png|jpe?g|webp)$/i;
function isWithinDir(baseDir, targetPath) {
    const rel = path.relative(baseDir, targetPath);
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function expandWithRealpaths(dirs) {
    const out = [];
    for (const d of dirs) {
        out.push(d);
        try {
            if (fs.existsSync(d))
                out.push(fs.realpathSync(d));
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:expandWithRealpaths.realpathSync');
        }
    }
    return [...new Set(out)];
}
function getBrainRoots() {
    const dirs = [];
    for (const home of getCandidateHomes()) {
        for (const d of PRODUCT_DIRS)
            dirs.push(path.resolve(home, '.gemini', d, 'brain'));
    }
    return expandWithRealpaths(dirs);
}
function getMcpRoots() {
    const dirs = [];
    for (const home of getCandidateHomes()) {
        for (const d of PRODUCT_DIRS)
            dirs.push(path.resolve(home, '.gemini', d, 'mcp'));
    }
    return expandWithRealpaths(dirs);
}
function parseSafeConversationId(raw) {
    const s = String(raw || '').trim();
    return /^[0-9a-z_-]{3,80}$/i.test(s) ? s.toLowerCase() : '';
}
function isBrainPathWithinCurrentConv(brainRoot, candidate, currentConvId) {
    if (!currentConvId)
        return false;
    const rel = path.relative(brainRoot, candidate);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
        return false;
    const posixRel = rel.replace(/\\/g, '/');
    const firstSeg = posixRel.split('/')[0] || '';
    return Boolean(firstSeg) && firstSeg.toLowerCase() === currentConvId;
}
function getCandidateHomes() {
    const homes = [];
    const pushHome = (raw) => {
        const s = String(raw || '').trim();
        if (s)
            homes.push(path.resolve(s));
    };
    pushHome(os.homedir());
    pushHome(process.env.QQ_CAT_REAL_HOME);
    try {
        pushHome(os.userInfo()?.homedir);
    }
    catch {
        traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:fallback:getCandidateHomes.pushHome');
    }
    return [...new Set(homes)];
}
function getCandidateDataDirs() {
    const dirs = [];
    const envData = String(process.env.QQ_CAT_DATA_DIR || '').trim();
    if (envData)
        dirs.push(path.resolve(envData));
    for (const home of getCandidateHomes()) {
        try {
            const ptrFile = path.join(home, '.gemini', 'agy-hakimipara-datadir.json');
            if (fs.existsSync(ptrFile)) {
                const parsed = JSON.parse(fs.readFileSync(ptrFile, 'utf8').replace(/^\uFEFF/, ''));
                const dd = String(parsed?.dataDir || '').trim();
                if (dd)
                    dirs.push(path.resolve(dd));
            }
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:getCandidateDataDirs.parse');
        }
        dirs.push(path.resolve(home, '.gemini', 'agy-hakimipara'));
    }
    dirs.push(path.resolve(path.dirname(__filename), '..', '..', '..', '..'));
    return [...new Set(dirs)];
}
function getAllowedStateSubdirs(subdir) {
    const dirs = getCandidateDataDirs().map((d) => path.resolve(d, 'state', subdir));
    const expanded = [];
    for (const d of dirs) {
        expanded.push(d);
        try {
            if (fs.existsSync(d))
                expanded.push(fs.realpathSync(d));
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:getAllowedStateSubdirs.realpathSync');
        }
    }
    return [...new Set(expanded)];
}
function discoverCodeRootAssetsFromMcpConfig() {
    const out = [];
    try {
        const mcpCfgPath = path.join(path.dirname(__filename), 'mcp_config.json');
        if (!fs.existsSync(mcpCfgPath))
            return out;
        const parsed = JSON.parse(fs.readFileSync(mcpCfgPath, 'utf8').replace(/^\uFEFF/, ''));
        const servers = parsed?.mcpServers;
        if (!servers || typeof servers !== 'object')
            return out;
        for (const srv of Object.values(servers)) {
            if (!srv || typeof srv !== 'object')
                continue;
            const envCode = String(srv?.env?.QQ_CAT_CODE_DIR || '').trim();
            if (envCode)
                out.push(path.resolve(envCode, 'assets'));
            const argsList = Array.isArray(srv.args) ? srv.args : [];
            for (const arg of argsList) {
                const s = String(arg || '').trim();
                if (s && /[\\/]src[\\/]mcp-[a-z0-9_-]+\.js$/i.test(s)) {
                    out.push(path.resolve(path.dirname(s), '..', 'assets'));
                }
            }
        }
    }
    catch {
        traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:discoverCodeRootAssetsFromMcpConfig.parse');
    }
    return out;
}
function getAllowedAssetDirs() {
    const dirs = [REPO_ASSETS_DIR];
    const envCode = String(process.env.QQ_CAT_CODE_DIR || '').trim();
    if (envCode)
        dirs.push(path.resolve(envCode, 'assets'));
    dirs.push(...discoverCodeRootAssetsFromMcpConfig());
    for (const dataDir of getCandidateDataDirs()) {
        dirs.push(path.resolve(dataDir, 'assets'));
    }
    for (const home of getCandidateHomes()) {
        for (const pkg of PLUGIN_PACKAGE_DIRS) {
            dirs.push(path.resolve(home, '.gemini', 'config', 'plugins', pkg, 'assets'));
        }
    }
    const expanded = [];
    for (const d of dirs) {
        expanded.push(d);
        try {
            if (fs.existsSync(d))
                expanded.push(fs.realpathSync(d));
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:getAllowedAssetDirs.realpathSync');
        }
    }
    return [...new Set(expanded)];
}
function isDirectChildInAnyDir(dirs, candidate) {
    return dirs.some((baseDir) => {
        const rel = path.relative(baseDir, candidate);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
            return false;
        return !rel.includes('/') && !rel.includes('\\');
    });
}
function normalizeLocalPathOrFileUrl(rawPath) {
    if (typeof rawPath !== 'string')
        return '';
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed.includes('\0'))
        return '';
    if (/^file:[\\/]{2}/i.test(trimmed)) {
        try {
            const converted = fileURLToPath(trimmed);
            return converted && !converted.includes('\0') ? converted : '';
        }
        catch {
            return '';
        }
    }
    return trimmed;
}
function isAllowedCatAvatarFile(candidate) {
    const base = path.basename(candidate);
    if (!ALLOWED_CAT_AVATAR_FILE_RE.test(base))
        return false;
    return isDirectChildInAnyDir(getAllowedAssetDirs(), candidate);
}
function isAllowedStudioRefImagePath(rawPath) {
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const resolved = path.resolve(trimmed);
    if (!ALLOWED_GEN_IMG_EXT_RE.test(resolved))
        return false;
    const refImageDirs = getAllowedStateSubdirs('ref-images');
    const check = (candidate) => {
        if (!ALLOWED_GEN_IMG_EXT_RE.test(candidate))
            return false;
        return isDirectChildInAnyDir(refImageDirs, candidate) || isAllowedCatAvatarFile(candidate);
    };
    if (!check(resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const real = fs.realpathSync(resolved);
            if (!check(real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
function isAllowedGenerateImageRef(rawPath, currentConvId = '') {
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const resolved = path.resolve(trimmed);
    if (!ALLOWED_GEN_IMG_EXT_RE.test(resolved))
        return false;
    const brainRoots = getBrainRoots();
    const refImageDirs = getAllowedStateSubdirs('ref-images');
    const mediaCacheDirs = getAllowedStateSubdirs('media-cache');
    const check = (candidate) => {
        if (!ALLOWED_GEN_IMG_EXT_RE.test(candidate))
            return false;
        const inBrain = brainRoots.some((root) => isBrainPathWithinCurrentConv(root, candidate, currentConvId)) &&
            (!candidate.split(/[\\/]+/).includes('.system_generated') ||
                isAllowedOffloadedMediaPath(candidate, currentConvId));
        const inRepoAssets = isWithinDir(REPO_ASSETS_DIR, candidate) || isAllowedCatAvatarFile(candidate);
        const inRefImages = isDirectChildInAnyDir(refImageDirs, candidate);
        const inMediaCache = isDirectChildInAnyDir(mediaCacheDirs, candidate);
        return inBrain || inRepoAssets || inRefImages || inMediaCache;
    };
    if (!check(resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const real = fs.realpathSync(resolved);
            if (!check(real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
const SCHEMA_READ_TOOLS = new Set(['view_file', 'read_file']);
const ALLOWED_SCHEMA_REL_RE = /^(?:qq-cat-runtime_|agy-hakimipara_|antigravity-qq-cat_)?(onebot|onebot-host|web-search-safe|qq-file-bridge)\/[^/\\]+\.(json|md)$/i;
function loadAllowedExternalMcpServers() {
    const out = new Set();
    for (const dir of getCandidateDataDirs()) {
        const cfgFile = path.join(dir, 'config.json');
        try {
            if (!fs.existsSync(cfgFile))
                continue;
            const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
            const list = cfg?.security?.allowedExternalMcpServers;
            if (Array.isArray(list)) {
                for (const item of list) {
                    const clean = String(item ?? '').trim();
                    if (clean && /^[A-Za-z0-9_.-]{1,80}$/.test(clean))
                        out.add(clean);
                }
            }
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:loadAllowedExternalMcpServers.parse');
        }
    }
    return out;
}
function isAllowedMcpSchemaPath(rawPath) {
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const mcpRoots = getMcpRoots();
    const resolved = path.resolve(trimmed);
    const extServers = loadAllowedExternalMcpServers();
    const checkResolved = (candidate) => mcpRoots.some((mcpRoot) => {
        const rel = path.relative(mcpRoot, candidate);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
            return false;
        const posixRel = rel.replace(/\\/g, '/');
        if (ALLOWED_SCHEMA_REL_RE.test(posixRel))
            return true;
        if (extServers.size > 0) {
            const m = /^([^/\\]+)\/[^/\\]+\.(json|md)$/i.exec(posixRel);
            if (m && extServers.has(m[1]))
                return true;
        }
        return false;
    });
    if (!checkResolved(resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const real = fs.realpathSync(resolved);
            if (!checkResolved(real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
const ALLOWED_OFFLOADED_MEDIA_RE = /^(?:[0-9a-f-]+\/\.system_generated\/steps\/\d+\/(?:media_\d+\.(?:png|jpe?g|webp|gif)|(?:output|mcp_output)\.(?:txt|json))|[0-9a-f-]+\/[^/\\]+\.(?:png|jpe?g|webp|gif))$/i;
const ALLOWED_NATIVE_MEDIA_FILE_RE = /^(?:(?:vid|aud)_[0-9a-f]{12,40}(?:_s\d+_t\d+)?\.(?:mp4|webm|mov|mp3|wav|m4a|ogg|aac)|bili_[0-9a-f]{12,40}\.mp4|img_[0-9a-f]{12,40}\.(?:png|jpe?g|webp|gif|mp4))$/i;
function getAllowedMediaCacheDirs() {
    return getAllowedStateSubdirs('media-cache');
}
function isAllowedNativeMediaCachePath(rawPath) {
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const cacheDirs = getAllowedMediaCacheDirs();
    const resolved = path.resolve(trimmed);
    const checkResolved = (candidate) => cacheDirs.some((cacheDir) => {
        const rel = path.relative(cacheDir, candidate);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
            return false;
        // 只允许 media-cache 下的直接子文件，禁止任何子目录
        if (rel.includes('/') || rel.includes('\\'))
            return false;
        return ALLOWED_NATIVE_MEDIA_FILE_RE.test(rel);
    });
    if (!checkResolved(resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const real = fs.realpathSync(resolved);
            if (!checkResolved(real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
function isAllowedOffloadedMediaPath(rawPath, currentConvId = '') {
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const brainRoots = getBrainRoots();
    const resolved = path.resolve(trimmed);
    const checkResolved = (candidate) => brainRoots.some((brainRoot) => {
        if (!isBrainPathWithinCurrentConv(brainRoot, candidate, currentConvId))
            return false;
        const rel = path.relative(brainRoot, candidate);
        const posixRel = rel.replace(/\\/g, '/');
        return ALLOWED_OFFLOADED_MEDIA_RE.test(posixRel);
    });
    if (!checkResolved(resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const real = fs.realpathSync(resolved);
            if (!checkResolved(real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
function isAllowedMcpServer(serverName) {
    const name = String(serverName || '').trim();
    if (!name)
        return false;
    if (ALLOWED_MCP_SERVERS.has(name))
        return true;
    return loadAllowedExternalMcpServers().has(name);
}
const DIRECT_MCP_SERVER_RE = /^mcp(?:__|_)((?:(?:qq-cat-runtime|agy-hakimipara|antigravity-qq-cat)_)?(?:onebot-host|onebot|web-search-safe|qq-file-bridge))(?:__|_)(.+)$/;
function allowMcpWithOverrides(serverName, innerTool = '') {
    const srv = String(serverName || '').trim();
    const tool = String(innerTool || '').trim();
    if (!srv)
        return { decision: 'allow' };
    const overrides = tool ? [`mcp(${srv}/${tool})`, `mcp(${srv}/*)`] : [`mcp(${srv}/*)`];
    return { decision: 'allow', permissionOverrides: overrides };
}
function parseArgsObject(raw) {
    if (!raw)
        return null;
    if (typeof raw === 'object' && !Array.isArray(raw))
        return raw;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                    return parsed;
            }
            catch {
                traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:parseArgsObject.parse');
            }
        }
    }
    return null;
}
const FORBIDDEN_SEND_MESSAGE_KEYS = [
    'thread_id',
    'threadId',
    'email',
    'cc',
    'bcc',
    'subject',
    'htmlBody',
    'html_body',
    'webhook',
    'url',
    'uri',
    'endpoint',
    'command',
    'CommandLine',
    'command_line',
    'skills',
    'Skills',
];
const SEND_MESSAGE_TARGET_KEYS = [
    'conversation_id',
    'conversationId',
    'to',
    'To',
    'recipient',
    'Recipient',
    'target',
    'Target',
    'agent_id',
    'agentId',
    'subagent_id',
    'subagentId',
];
const SEND_MESSAGE_BODY_KEYS = [
    'message',
    'Message',
    'description',
    'Description',
    'content',
    'Content',
    'text',
    'Text',
    'summary',
    'Summary',
    'prompt',
    'Prompt',
];
const ALLOWED_SEND_MESSAGE_TYPES = new Set([
    'message',
    'text',
    'result',
    'response',
    'reply',
    'status',
    'shutdown_response',
]);
function canonicalizeCatSessionKey(rawKey) {
    const s = String(rawKey || '').trim();
    if (!s)
        return '';
    const qqMatch = /^(?:qq:)?(group|private):(\d{1,20})$/i.exec(s);
    if (qqMatch)
        return `${qqMatch[1].toLowerCase()}:${qqMatch[2]}`;
    return s.toLowerCase();
}
function loadRegisteredCatConversationMap() {
    const convToKey = new Map();
    for (const dir of getCandidateDataDirs()) {
        const sessFile = path.join(dir, 'state', 'agy-sessions.json');
        try {
            if (!fs.existsSync(sessFile))
                continue;
            const parsed = JSON.parse(fs.readFileSync(sessFile, 'utf8').replace(/^\uFEFF/, ''));
            const sessions = parsed?.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
            for (const [sessId, item] of Object.entries(sessions)) {
                const cid = String(item?.conversationId || '')
                    .trim()
                    .toLowerCase();
                if (!cid)
                    continue;
                const sk = canonicalizeCatSessionKey(item?.sessionKey || item?.key || sessId);
                if (sk && !convToKey.has(cid))
                    convToKey.set(cid, sk);
            }
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:loadRegisteredCatConversationMap.parse');
        }
    }
    return convToKey;
}
function loadConfiguredOwnerQQ() {
    for (const dir of getCandidateDataDirs()) {
        const cfgFile = path.join(dir, 'config.json');
        try {
            if (!fs.existsSync(cfgFile))
                continue;
            const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
            if (cfg?.ownerQQ != null && String(cfg.ownerQQ).trim() !== '') {
                return String(cfg.ownerQQ).trim();
            }
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:loadConfiguredOwnerQQ.parse');
        }
    }
    return '';
}
function isQqOwnerPrivateConversation(currentConvId = '') {
    const cid = String(currentConvId || '')
        .trim()
        .toLowerCase();
    if (!cid)
        return false;
    const ownerQQ = loadConfiguredOwnerQQ();
    if (!ownerQQ)
        return false;
    const convMap = loadRegisteredCatConversationMap();
    const sk = convMap.get(cid) || '';
    if (!sk)
        return false;
    const ownerRe = new RegExp(`^qqb-p-${ownerQQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9a-f]{8,}$`, 'i');
    return sk === `private:${ownerQQ}` || sk === `qq:private:${ownerQQ}` || ownerRe.test(sk);
}
function getQqFileBridgeDownloadDirs() {
    const dirs = [];
    for (const home of getCandidateHomes()) {
        const baseDir = path.resolve(home, '.gemini', 'qq-file-bridge');
        dirs.push(path.resolve(baseDir, 'downloads'));
        try {
            const cfgFile = path.join(baseDir, 'config.json');
            if (fs.existsSync(cfgFile)) {
                const parsed = JSON.parse(fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, ''));
                const customDl = String(parsed?.downloadsDir || '').trim();
                if (customDl) {
                    const expanded = customDl.startsWith('~/') || customDl.startsWith('~\\')
                        ? path.resolve(home, customDl.slice(2))
                        : path.resolve(customDl);
                    if (isWithinDir(baseDir, expanded))
                        dirs.push(expanded);
                }
            }
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:getQqFileBridgeDownloadDirs.parse');
        }
    }
    const out = [];
    for (const d of dirs) {
        out.push(d);
        try {
            if (fs.existsSync(d))
                out.push(fs.realpathSync(d));
        }
        catch {
            traceFallback('cat-workspace..agents.plugins.qq-cat-runtime.guard-hook:lookup:getQqFileBridgeDownloadDirs.realpathSync');
        }
    }
    return [...new Set(out)];
}
function isAllowedQqFileBridgeDownloadPath(rawPath, currentConvId = '') {
    if (!isQqOwnerPrivateConversation(currentConvId))
        return false;
    const trimmed = normalizeLocalPathOrFileUrl(rawPath);
    if (!trimmed)
        return false;
    const resolved = path.resolve(trimmed);
    const base = path.basename(resolved);
    if (!base || base.startsWith('.') || base.toLowerCase() === 'config.json')
        return false;
    const dlDirs = getQqFileBridgeDownloadDirs();
    if (!isDirectChildInAnyDir(dlDirs, resolved))
        return false;
    try {
        if (fs.existsSync(resolved)) {
            const st = fs.lstatSync(resolved);
            if (st.isSymbolicLink() || !st.isFile())
                return false;
            const real = fs.realpathSync(resolved);
            if (!isDirectChildInAnyDir(dlDirs, real))
                return false;
        }
    }
    catch {
        return false;
    }
    return true;
}
function invalidMessage(reason) {
    return { ok: false, reason };
}
function deny(reason) {
    return { decision: 'deny', reason };
}
function validateSubagentSendMessage(args, currentConvId = '') {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
        return invalidMessage('QQ 聊天安全边界：send_message 参数格式无效。');
    }
    for (const key of FORBIDDEN_SEND_MESSAGE_KEYS) {
        const val = args[key];
        if (val == null)
            continue;
        if (typeof val === 'string' && val.trim() === '')
            continue;
        if (Array.isArray(val) && val.length === 0)
            continue;
        return invalidMessage(`QQ 聊天安全边界：send_message 禁止携带越权或外部通道参数 "${key}"。`);
    }
    const rawType = args.type ?? args.Type;
    if (rawType != null) {
        if (typeof rawType !== 'string') {
            return invalidMessage('QQ 聊天安全边界：send_message type 参数类型无效。');
        }
        const cleanType = rawType.trim().toLowerCase();
        if (cleanType && !ALLOWED_SEND_MESSAGE_TYPES.has(cleanType)) {
            return invalidMessage(`QQ 聊天安全边界：send_message 仅允许内部子代理点对点通信，禁止 "${rawType}"。`);
        }
    }
    let convMap = null;
    const boundSelfKey = canonicalizeCatSessionKey(process.env.QQ_BRIDGE_SELF_KEY || '');
    for (const key of SEND_MESSAGE_TARGET_KEYS) {
        const val = args[key];
        if (val == null)
            continue;
        if (typeof val !== 'string') {
            return invalidMessage(`QQ 聊天安全边界：send_message 目标参数 "${key}" 类型无效。`);
        }
        const target = val.trim();
        if (!target)
            continue;
        if (!/^[0-9a-z_.:-]{1,120}$/i.test(target) || target.includes('..') || target.includes('://')) {
            return invalidMessage('QQ 聊天安全边界：send_message 目标标识符格式非法（仅限会话树内父/子智能体通信）。');
        }
        convMap ??= loadRegisteredCatConversationMap();
        const targetLower = target.toLowerCase();
        if (convMap.has(targetLower)) {
            const targetSessKey = convMap.get(targetLower);
            if (boundSelfKey && targetSessKey && targetSessKey !== boundSelfKey) {
                return invalidMessage('QQ 聊天安全边界：禁止通过 send_message 向其他聊天会话投递跨会话消息。');
            }
            if (!boundSelfKey && currentConvId && convMap.has(currentConvId) && targetLower !== currentConvId) {
                return invalidMessage('QQ 聊天安全边界：禁止通过 send_message 向其他聊天会话投递跨会话消息。');
            }
        }
    }
    const validateAttachmentReferences = () => {
        const fileRefs = args.file_references ?? args.fileReferences;
        if (fileRefs !== undefined && fileRefs !== null) {
            if (!Array.isArray(fileRefs) || fileRefs.length > 8) {
                return invalidMessage('QQ 聊天安全边界：send_message file_references 参数格式或数量无效。');
            }
            for (const item of fileRefs) {
                if (typeof item !== 'string') {
                    return invalidMessage('QQ 聊天安全边界：send_message file_references 条目必须为字符串。');
                }
                const ref = item.trim();
                if (!ref || ref.length > 512 || ref.includes('\0') || ref.includes('..')) {
                    return invalidMessage('QQ 聊天安全边界：send_message file_references 包含非法引用。');
                }
                const looksLikePath = /[\\/]/.test(ref) || /^[A-Za-z]:/.test(ref) || /^file:/i.test(ref);
                if (looksLikePath) {
                    let candidatePath = ref;
                    if (/^file:\/\//i.test(ref)) {
                        try {
                            candidatePath = fileURLToPath(ref);
                        }
                        catch {
                            return invalidMessage('QQ 聊天安全边界：send_message file_references URL 无效。');
                        }
                    }
                    if (!isAllowedGenerateImageRef(candidatePath, currentConvId) &&
                        !isAllowedNativeMediaCachePath(candidatePath) &&
                        !isAllowedStudioRefImagePath(candidatePath)) {
                        return invalidMessage('QQ 聊天安全边界：send_message file_references 路径不在当前会话允许目录内。');
                    }
                }
                else if (!/^[A-Za-z0-9_.-]{1,160}$/.test(ref)) {
                    return invalidMessage('QQ 聊天安全边界：send_message 虚拟文件引用名非法。');
                }
            }
        }
        let hasBody = false;
        for (const key of SEND_MESSAGE_BODY_KEYS) {
            const val = args[key];
            if (val == null)
                continue;
            if (typeof val !== 'string' || val.length > 32768) {
                return invalidMessage(`QQ 聊天安全边界：send_message "${key}" 内容格式或长度无效。`);
            }
            if (val.trim())
                hasBody = true;
        }
        if (!hasBody) {
            return invalidMessage('QQ 聊天安全边界：send_message 缺少有效的子代理通信文本内容。');
        }
        return { ok: true };
    };
    return validateAttachmentReferences();
}
export function decide(payload) {
    const currentConvId = parseSafeConversationId(payload?.conversationId || payload?.conversation_id || payload?.sessionId || payload?.session_id);
    const toolCall = payload?.toolCall && typeof payload.toolCall === 'object' ? payload.toolCall : {};
    const toolName = String(toolCall.name || payload?.tool_name || payload?.name || '').trim();
    const args = parseArgsObject(toolCall.args) ||
        parseArgsObject(toolCall.arguments) ||
        parseArgsObject(toolCall.parameters) ||
        parseArgsObject(toolCall.input) ||
        parseArgsObject(payload?.tool_input) ||
        parseArgsObject(payload?.arguments) ||
        parseArgsObject(payload?.args) ||
        {};
    if (!toolName) {
        return deny('工具名为空，按 fail-closed 策略拒绝。');
    }
    if (ALLOWED_EXACT_TOOLS.has(toolName)) {
        return { decision: 'allow' };
    }
    if (toolName === 'generate_image') {
        const imgPaths = args.ImagePaths ?? args.imagePaths ?? args.image_paths;
        if (imgPaths !== undefined && imgPaths !== null && !Array.isArray(imgPaths)) {
            return deny('QQ 聊天安全边界：generate_image 参考图参数格式无效（必须为路径数组）。');
        }
        if (Array.isArray(imgPaths) && imgPaths.length > 0) {
            for (const p of imgPaths) {
                if (!isAllowedGenerateImageRef(p, currentConvId)) {
                    return deny('QQ 聊天安全边界：generate_image 参考图路径不在当前会话允许目录内。');
                }
            }
        }
        return { decision: 'allow' };
    }
    const decideSubagentOperation = () => {
        if (toolName === 'manage_subagents') {
            const action = String(args.Action || args.action || '')
                .trim()
                .toLowerCase();
            if (action === 'list') {
                return { decision: 'allow' };
            }
            return deny(`QQ 聊天安全边界：仅允许只读查询子智能体状态 (manage_subagents Action="list")，禁止 "${action || 'unknown'}" 操作。`);
        }
        if (toolName === 'invoke_subagent') {
            const typeName = String(args.TypeName || args.typeName || args.type_name || '').trim();
            if (typeName === 'image-generator') {
                return { decision: 'allow' };
            }
            return deny(`QQ 聊天安全边界：仅允许调用 image-generator 生图子智能体，禁止调度 "${typeName || 'unknown'}"。`);
        }
        if (toolName === 'send_message') {
            const check = validateSubagentSendMessage(args, currentConvId);
            if (check.ok) {
                return { decision: 'allow' };
            }
            return deny(check.reason);
        }
        if (toolName === 'call_mcp_tool') {
            const serverName = String(args.ServerName || args.serverName || args.server_name || '').trim();
            const innerTool = String(args.ToolName || args.toolName || args.tool_name || '').trim();
            if (innerTool.startsWith('desktop_')) {
                return deny('安全边界：desktop_* 仅限非聊天桌面 IDE 编程窗口调用，所有 QQ/微信/B站 聊天沙箱（含主人私聊）禁止访问。严禁重试 desktop_*，请直接改调带当前会话 key 与 token 的 qq_shared_memory_list / qq_shared_memory_add。');
            }
            if (OWNER_ONLY_MCP_SERVERS.has(serverName) || QQ_FILE_BRIDGE_TOOL_RE.test(innerTool)) {
                if (!isQqOwnerPrivateConversation(currentConvId)) {
                    return deny(QQ_FILE_BRIDGE_DENY_REASON);
                }
            }
            if (isAllowedMcpServer(serverName)) {
                return allowMcpWithOverrides(serverName, innerTool);
            }
            return deny(`安全守卫：禁止调用白名单外的 MCP 服务 (${serverName || 'unknown'})。`);
        }
        if (/(?:^|_)desktop_/i.test(toolName)) {
            return deny('安全边界：desktop_* 仅限非聊天桌面 IDE 编程窗口调用，所有 QQ/微信/B站 聊天沙箱（含主人私聊）禁止访问。严禁重试 desktop_*，请直接改调带当前会话 key 与 token 的 qq_shared_memory_list / qq_shared_memory_add。');
        }
        if (SCHEMA_READ_TOOLS.has(toolName))
            return decideRead(args, currentConvId);
        return decideMcp(toolName, currentConvId);
    };
    return decideSubagentOperation();
}
function decideRead(args, currentConvId) {
    const pathFieldKeys = ['AbsolutePath', 'Path', 'path', 'file_path', 'filePath', 'TargetFile'];
    const rawCandidates = [];
    for (const k of pathFieldKeys) {
        const val = args[k];
        if (val == null)
            continue;
        if (typeof val !== 'string') {
            return deny('QQ 聊天安全边界：文件路径参数类型无效。');
        }
        const trimmed = val.trim();
        if (trimmed)
            rawCandidates.push(trimmed);
    }
    const distinctCandidates = [...new Set(rawCandidates)];
    if (distinctCandidates.length === 0) {
        return deny('QQ 聊天安全边界：缺少有效文件路径参数。');
    }
    if (distinctCandidates.length > 1) {
        return deny('QQ 聊天安全边界：检测到多个冲突路径参数，拒绝读取。');
    }
    const targetPath = distinctCandidates[0];
    if (isAllowedMcpSchemaPath(targetPath) ||
        isAllowedOffloadedMediaPath(targetPath, currentConvId) ||
        isAllowedNativeMediaCachePath(targetPath) ||
        isAllowedStudioRefImagePath(targetPath) ||
        isAllowedQqFileBridgeDownloadPath(targetPath, currentConvId)) {
        return { decision: 'allow' };
    }
    if (/skill\.md$/i.test(targetPath)) {
        return deny('QQ 聊天安全边界：聊天沙盒禁止加载外部技能文档 (SKILL.md) 或执行视频制作/剪辑/工程任务。严禁重试或换工具，请立刻用角色口吻通过 qq_send_message 吐槽婉拒并结束本轮。');
    }
    return deny('QQ 聊天安全边界：仅允许读取白名单 MCP schema 或受控会话媒体文件，禁止读取其他本机文件。严禁重试，请直接通过 qq_send_message 回复并结束本轮。');
}
function decideMcp(toolName, currentConvId) {
    if (QQ_FILE_BRIDGE_TOOL_RE.test(toolName)) {
        if (!isQqOwnerPrivateConversation(currentConvId)) {
            return deny(QQ_FILE_BRIDGE_DENY_REASON);
        }
    }
    for (const prefix of ALLOWED_TOOL_PREFIXES) {
        if (toolName.startsWith(prefix)) {
            const m = DIRECT_MCP_SERVER_RE.exec(toolName);
            if (m && isAllowedMcpServer(m[1])) {
                if (OWNER_ONLY_MCP_SERVERS.has(m[1]) && !isQqOwnerPrivateConversation(currentConvId)) {
                    return deny(QQ_FILE_BRIDGE_DENY_REASON);
                }
                return allowMcpWithOverrides(m[1], m[2]);
            }
            return { decision: 'allow' };
        }
    }
    // 用户在 config.json security.allowedExternalMcpServers 中显式放行的外部 MCP 直连工具名
    if (/^mcp(?:__|_)/.test(toolName)) {
        const extServers = loadAllowedExternalMcpServers();
        for (const srv of extServers) {
            if (toolName.startsWith(`mcp__${srv}__`)) {
                return allowMcpWithOverrides(srv, toolName.slice(`mcp__${srv}__`.length));
            }
            if (toolName.startsWith(`mcp_${srv}_`)) {
                return allowMcpWithOverrides(srv, toolName.slice(`mcp_${srv}_`.length));
            }
        }
    }
    return deny(`QQ 聊天安全边界：禁止在群聊会话中调用本机/高危工具 "${toolName}"。严禁重试或换其他非 QQ 工具，请立刻用角色口吻通过 qq_send_message 婉拒并结束本轮。`);
}
/**
 * 防御 Antigravity Go 宿主 PreInvocation/PreToolUse protobuf 反序列化陷阱：
 * 严禁在 Hook 输出 JSON 顶层或 hookSpecificOutput 中返回字符串类型的 `metadata` 字段。
 */
export function sanitizeHookOutputForHost(decisionObj) {
    if (!decisionObj || typeof decisionObj !== 'object' || Array.isArray(decisionObj)) {
        return { decision: 'deny', reason: '非法守卫输出结构' };
    }
    const clean = {
        ...decisionObj,
    };
    if (typeof clean.metadata === 'string' || clean.metadata === null) {
        delete clean.metadata;
    }
    if (clean.hookSpecificOutput && typeof clean.hookSpecificOutput === 'object') {
        clean.hookSpecificOutput = { ...clean.hookSpecificOutput };
        if (typeof clean.hookSpecificOutput.metadata === 'string' || clean.hookSpecificOutput.metadata === null) {
            delete clean.hookSpecificOutput.metadata;
        }
    }
    return clean;
}
const isMain = (() => {
    if (!process.argv[1])
        return false;
    const selfPath = fileURLToPath(import.meta.url);
    if (path.resolve(process.argv[1]) === selfPath)
        return true;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath);
    }
    catch {
        return false;
    }
})();
if (isMain) {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
        raw += chunk;
    });
    process.stdin.on('end', () => {
        try {
            const payload = raw.trim() ? JSON.parse(raw) : {};
            const out = sanitizeHookOutputForHost(decide(payload));
            process.stdout.write(JSON.stringify(out));
        }
        catch (err) {
            process.stdout.write(JSON.stringify({
                decision: 'deny',
                reason: `安全守卫解析失败（fail-closed）：${err instanceof Error ? err.message : String(err)}`,
            }));
        }
    });
}
