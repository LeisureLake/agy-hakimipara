#!/usr/bin/env node
/**
 * QQ 文件桥 (qq-file-bridge) 宿主内置 MCP 兼容垫片与自动注册同步器
 * (src/mcp-qq-file-bridge-shim.mjs)
 *
 * 解决插件商店安装 qq-file-bridge 后的两项开箱即用断层：
 * 1. 聊天沙盒内禁止调用 write_to_file 落盘，当猫猫向 qq_send_file 直接传 content + file_name
 *    （或 content_base64 + file_name）时，在此安全暂存至 ~/.gemini/qq-file-bridge/outbox/ 后转交发送并立即清理；
 * 2. 在扩展安装、更新、启停、卸载与宿主启动时自动同步 mcp_config.json 中的 qq-file-bridge 服务条目。
 */
import { channel as diagnosticChannel } from 'node:diagnostics_channel';
const fallbackChannel = diagnosticChannel('hakimi.fallback');
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CODE_ROOT, resolveDataDir, resolveNodeRuntimeExecutable } from './runtime-paths.js';
const __filename = fileURLToPath(import.meta.url);
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'qq-file-bridge', version: '0.3.2-shim' };
export function isQqFileBridgeEnabledInDataDir(dataDir) {
    if (!dataDir)
        return false;
    const mcpEntry = path.join(dataDir, 'extensions', 'qq-file-bridge', 'mcp', 'mcp-server.mjs');
    if (!fs.existsSync(mcpEntry))
        return false;
    const stateFile = path.join(dataDir, 'state', 'extensions-state.json');
    try {
        if (fs.existsSync(stateFile)) {
            const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''));
            const rec = parsed?.extensions?.['qq-file-bridge'] ?? parsed?.['qq-file-bridge'];
            if (rec && rec.enabled === false)
                return false;
        }
    }
    catch {
        fallbackChannel.publish('mcp-qq-file-bridge-shim:lookup:isQqFileBridgeEnabledInDataDir.parse');
    }
    return true;
}
export function syncQqFileBridgeMcpRegistration({ dataDir = resolveDataDir(), codeRoot = CODE_ROOT, homeDir = os.homedir(), enabled = undefined, extraMcpConfigPaths = [], runtimeOpts = {}, log = null, } = {}) {
    const isActive = typeof enabled === 'boolean' ? enabled : isQqFileBridgeEnabledInDataDir(dataDir);
    const shimPath = path.join(codeRoot, 'src', 'mcp-qq-file-bridge-shim.mjs');
    const nodeRuntime = resolveNodeRuntimeExecutable(runtimeOpts);
    const mcpEnv = {
        QQ_CAT_DATA_DIR: dataDir,
        ...nodeRuntime.env,
    };
    const desiredEntry = {
        command: nodeRuntime.command,
        args: [shimPath],
        env: mcpEnv,
    };
    const candidates = new Set();
    if (dataDir && path.resolve(dataDir) !== path.resolve(codeRoot)) {
        candidates.add(path.join(dataDir, 'cat-workspace', '.agents', 'plugins', 'qq-cat-runtime', 'mcp_config.json'));
    }
    if (homeDir) {
        candidates.add(path.join(homeDir, '.gemini', 'config', 'plugins', 'agy-hakimipara', 'mcp_config.json'));
        for (const prod of ['antigravity', 'antigravity-cli', 'antigravity-ide']) {
            candidates.add(path.join(homeDir, '.gemini', prod, 'mcp_config.json'));
        }
    }
    for (const p of extraMcpConfigPaths) {
        if (p && typeof p === 'string')
            candidates.add(path.resolve(p));
    }
    const updatedPaths = [];
    for (const cfgPath of candidates) {
        try {
            if (!fs.existsSync(cfgPath))
                continue;
            const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                continue;
            if (!parsed.mcpServers ||
                typeof parsed.mcpServers !== 'object' ||
                Array.isArray(parsed.mcpServers)) {
                parsed.mcpServers = {};
            }
            const cur = parsed.mcpServers['qq-file-bridge'];
            let dirty = false;
            if (isActive) {
                const curJson = cur ? JSON.stringify(cur) : '';
                const nextJson = JSON.stringify(desiredEntry);
                if (curJson !== nextJson) {
                    parsed.mcpServers['qq-file-bridge'] = desiredEntry;
                    dirty = true;
                }
            }
            else if (cur && typeof cur === 'object') {
                const argsList = Array.isArray(cur.args) ? cur.args.map(String) : [];
                const isManaged = argsList.some((a) => /mcp-qq-file-bridge-shim\.mjs$/i.test(a) ||
                    /qq-file-bridge[\\/]mcp[\\/]mcp-server\.mjs$/i.test(a));
                if (isManaged) {
                    delete parsed.mcpServers['qq-file-bridge'];
                    dirty = true;
                }
            }
            if (dirty) {
                const tmp = `${cfgPath}.qqfb-${process.pid}.tmp`;
                fs.writeFileSync(tmp, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
                fs.renameSync(tmp, cfgPath);
                updatedPaths.push(cfgPath);
            }
        }
        catch (err) {
            log?.(`[qq-file-bridge] 同步 MCP 配置警告 (${cfgPath}): ${err?.message ?? err}`);
        }
    }
    return { active: isActive, updatedPaths };
}
function resolveInstalledBridgeMcpDir(explicitDataDir = '') {
    const dirs = [];
    if (explicitDataDir)
        dirs.push(path.resolve(explicitDataDir));
    if (process.env.QQ_CAT_DATA_DIR)
        dirs.push(path.resolve(process.env.QQ_CAT_DATA_DIR));
    try {
        const resolved = resolveDataDir();
        if (resolved)
            dirs.push(resolved);
    }
    catch {
        fallbackChannel.publish('mcp-qq-file-bridge-shim:fallback:resolveInstalledBridgeMcpDir.resolveDataDir');
    }
    dirs.push(path.join(os.homedir(), '.gemini', 'agy-hakimipara'));
    for (const d of [...new Set(dirs)]) {
        const mcpDir = path.join(d, 'extensions', 'qq-file-bridge', 'mcp');
        if (fs.existsSync(path.join(mcpDir, 'mcp-server.mjs'))) {
            return mcpDir;
        }
    }
    return '';
}
const SHIM_TOOLS = [
    {
        name: 'qq_file_bridge_status',
        description: '检测本机 OneBot v11 HTTP 连通性、后端版本信息、在线状态与默认主人 QQ（仅限主人私聊，绝不返回 Token）。',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'qq_list_recent_files',
        description: '查询主人私聊或指定群聊最近收到的 QQ 文件消息列表（支持 chat_type、user_id、group_id、count、include_group_root_files）。',
        inputSchema: {
            type: 'object',
            properties: {
                chat_type: { type: 'string', enum: ['private', 'group'] },
                user_id: { type: 'string' },
                group_id: { type: 'string' },
                count: { type: 'integer', minimum: 1, maximum: 100 },
                include_group_root_files: { type: 'boolean' },
            },
            additionalProperties: true,
        },
    },
    {
        name: 'qq_download_file',
        description: '按 file_id、message_id 或 latest=true 下载 QQ 文件至 ~/.gemini/qq-file-bridge/downloads/，返回 local_path、file_name、file_size、sha256 及纯文本 preview（主人私聊亦可紧接着用 read_file 读取该 local_path）。',
        inputSchema: {
            type: 'object',
            properties: {
                file_id: { type: 'string' },
                file: { type: 'string' },
                message_id: { type: ['string', 'integer'] },
                latest: { type: 'boolean' },
                chat_type: { type: 'string', enum: ['private', 'group'] },
                user_id: { type: 'string' },
                group_id: { type: 'string' },
                busid: { type: ['string', 'integer'] },
                file_name: { type: 'string' },
                include_preview: { type: 'boolean' },
            },
            additionalProperties: true,
        },
    },
    {
        name: 'qq_send_file',
        description: '向 QQ 私聊（默认主人）或群聊发送文件：既可传本机已有文件路径 file_path，也可直接传 content（纯文本内容）+ file_name（如 "小纸条.txt"）或 content_base64 + file_name 免落盘直发文件。',
        inputSchema: {
            type: 'object',
            properties: {
                file_path: {
                    type: 'string',
                    description: '本机已有文件绝对或相对路径（与 content / content_base64 二选一）。',
                },
                content: {
                    type: 'string',
                    description: '直接生成并发送 UTF-8 文本文件内容（聊天沙盒免调 write_to_file 直发）。',
                },
                content_base64: { type: 'string', description: '直接发送 Base64 编码的二进制文件内容。' },
                file_name: {
                    type: 'string',
                    description: '在 QQ 中显示的文件名（直发文本时默认 cat-note.txt）。',
                },
                chat_type: { type: 'string', enum: ['private', 'group'] },
                user_id: { type: 'string' },
                group_id: { type: 'string' },
                folder: { type: 'string' },
            },
            additionalProperties: true,
        },
    },
];
function sanitizeSimpleFilename(rawName, fallback = 'cat-note.txt') {
    let s = String(rawName ?? '').replace(/[\x00-\x1f\x7f]/g, '');
    const parts = s.split(/[\\/]+/).filter(Boolean);
    s = parts.length > 0 ? parts[parts.length - 1] : '';
    s = s.replace(/[<>:"/\\|?*]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '');
    if (!s || s === '.' || s === '..')
        s = fallback;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s))
        s = `_${s}`;
    return s.slice(0, 160);
}
function normalizeShimArgs(toolName, rawArgs = {}) {
    const src = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const out = { ...src };
    if (out.chat_type === undefined && out.chatType !== undefined)
        out.chat_type = out.chatType;
    if (out.user_id === undefined && out.userId !== undefined)
        out.user_id = String(out.userId);
    if (out.group_id === undefined && out.groupId !== undefined)
        out.group_id = String(out.groupId);
    if (out.file_name === undefined && (out.fileName !== undefined || out.name !== undefined)) {
        out.file_name = String(out.fileName ?? out.name);
    }
    if (toolName === 'qq_download_file') {
        if (out.file_id === undefined && out.fileId !== undefined)
            out.file_id = String(out.fileId);
        if (out.message_id === undefined && out.messageId !== undefined)
            out.message_id = out.messageId;
        if (out.include_preview === undefined && out.includePreview !== undefined) {
            out.include_preview = Boolean(out.includePreview);
        }
    }
    else if (toolName === 'qq_send_file') {
        if (out.file_path === undefined && (out.filePath !== undefined || out.path !== undefined)) {
            out.file_path = String(out.filePath ?? out.path);
        }
        if (out.content === undefined && typeof out.text === 'string') {
            out.content = out.text;
        }
        if (out.content_base64 === undefined && typeof out.base64 === 'string') {
            out.content_base64 = out.base64;
        }
    }
    return out;
}
export async function handleShimToolCall(name, rawArgs = {}, options = {}) {
    const mcpDir = options.mcpDir || resolveInstalledBridgeMcpDir(options.dataDir || '');
    if (!mcpDir) {
        throw new Error('未检测到已安装的 qq-file-bridge 扩展，请先在控制台「插件商店」安装并启用「QQ 文件桥」。');
    }
    const serverMod = await import(pathToFileURL(path.join(mcpDir, 'mcp-server.mjs')).href);
    const args = normalizeShimArgs(name, rawArgs);
    if (name === 'qq_send_file') {
        const hasFilePath = typeof args.file_path === 'string' && args.file_path.trim() !== '';
        const { content, content_base64 } = args;
        const hasInlineText = typeof content === 'string';
        const hasInlineB64 = typeof content_base64 === 'string' && content_base64.trim() !== '';
        if (!hasFilePath && (hasInlineText || hasInlineB64)) {
            const maxBytes = Math.max(1024, Number(process.env.QQ_FILE_BRIDGE_MAX_BYTES) || 50 * 1024 * 1024);
            let buf;
            if (hasInlineB64) {
                const cleaned = content_base64
                    .trim()
                    .replace(/^data:[^;,]+;base64,/i, '')
                    .replace(/\s+/g, '');
                if (!cleaned || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
                    throw new Error('content_base64 不是合法的 Base64 数据');
                }
                buf = Buffer.from(cleaned, 'base64');
            }
            else {
                buf = Buffer.from(String(content), 'utf8');
            }
            if (buf.length > maxBytes) {
                throw new Error(`直发文件内容超出大小上限 (${buf.length} bytes > ${maxBytes} bytes)`);
            }
            const displayName = sanitizeSimpleFilename(args.file_name, hasInlineB64 ? 'cat-file.bin' : 'cat-note.txt');
            const homeDir = options.homeDir || os.homedir();
            const outboxDir = path.join(homeDir, '.gemini', 'qq-file-bridge', 'outbox');
            fs.mkdirSync(outboxDir, { recursive: true, mode: 0o700 });
            const tempFile = path.join(outboxDir, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${displayName}`);
            fs.writeFileSync(tempFile, buf, { mode: 0o600 });
            try {
                const forwardArgs = {
                    file_path: tempFile,
                    file_name: displayName,
                    ...(args.chat_type ? { chat_type: args.chat_type } : {}),
                    ...(args.user_id ? { user_id: String(args.user_id) } : {}),
                    ...(args.group_id ? { group_id: String(args.group_id) } : {}),
                    ...(args.folder ? { folder: String(args.folder) } : {}),
                };
                return await serverMod.handleToolCall('qq_send_file', forwardArgs, options.client);
            }
            finally {
                try {
                    if (fs.existsSync(tempFile))
                        fs.unlinkSync(tempFile);
                }
                catch {
                    fallbackChannel.publish('mcp-qq-file-bridge-shim:cleanup:handleShimToolCall.unlinkSync');
                }
            }
        }
    }
    const cleanArgs = { ...args };
    for (const k of [
        'chatType',
        'userId',
        'groupId',
        'fileName',
        'name',
        'fileId',
        'messageId',
        'includePreview',
        'filePath',
        'path',
        'text',
        'base64',
        'content',
        'content_base64',
    ]) {
        delete cleanArgs[k];
    }
    return await serverMod.handleToolCall(name, cleanArgs, options.client);
}
function sendJsonRpc(obj) {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
}
async function handleRpcMessage(msg) {
    if (!msg || typeof msg !== 'object')
        return;
    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;
    if (!method || typeof method !== 'string') {
        if (!isNotification)
            sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
        return;
    }
    if (method === 'initialize') {
        sendJsonRpc({
            jsonrpc: '2.0',
            id,
            result: {
                protocolVersion: typeof params?.protocolVersion === 'string' && params.protocolVersion
                    ? params.protocolVersion
                    : PROTOCOL_VERSION,
                capabilities: { tools: {} },
                serverInfo: SERVER_INFO,
            },
        });
        return;
    }
    if (method.startsWith('notifications/'))
        return;
    if (method === 'ping') {
        if (!isNotification)
            sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
        return;
    }
    if (method === 'tools/list') {
        sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: SHIM_TOOLS } });
        return;
    }
    if (method === 'tools/call') {
        const toolName = String(params?.name || '').trim();
        if (!toolName) {
            sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } });
            return;
        }
        try {
            const result = await handleShimToolCall(toolName, params?.arguments || {});
            sendJsonRpc({
                jsonrpc: '2.0',
                id,
                result: {
                    content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
                    isError: false,
                },
            });
        }
        catch (err) {
            sendJsonRpc({
                jsonrpc: '2.0',
                id,
                result: {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({ error: err?.message || String(err) }, null, 2),
                        },
                    ],
                    isError: true,
                },
            });
        }
        return;
    }
    if (!isNotification) {
        sendJsonRpc({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
}
const isMain = (() => {
    try {
        return Boolean(process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename));
    }
    catch {
        return false;
    }
})();
if (isMain) {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    let inFlight = 0;
    let closed = false;
    const maybeExit = () => {
        if (closed && inFlight === 0)
            process.exit(0);
    };
    rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed)
            return;
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        }
        catch {
            sendJsonRpc({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }
        inFlight += 1;
        handleRpcMessage(parsed)
            .catch((err) => {
            if (parsed?.id !== undefined && parsed?.id !== null) {
                sendJsonRpc({
                    jsonrpc: '2.0',
                    id: parsed.id,
                    error: { code: -32603, message: err?.message || 'Internal error' },
                });
            }
        })
            .finally(() => {
            inFlight -= 1;
            maybeExit();
        });
    });
    rl.on('close', () => {
        closed = true;
        maybeExit();
    });
}
