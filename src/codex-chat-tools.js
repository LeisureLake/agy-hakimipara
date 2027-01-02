// Use exactly the bridge's own MCP registrations, with its per-session gates.
// Neither the console server nor arbitrary servers from a personal profile are exposed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveNodeRuntimeExecutable } from './runtime-paths.js';
import { failedTool, safeCliEnv, safeCodexError } from './codex-app-server.js';

const scripts = {
  onebot: 'mcp-onebot-safe.js',
  'web-search-safe': 'mcp-web-search-safe.js',
};
const root = path.dirname(fileURLToPath(import.meta.url));

export function maskBoundToken(text, token) {
  return token ? String(text || '').replaceAll(token, '[会话令牌由工具自动绑定]') : String(text || '');
}

export function codexToolResult(result, token) {
  const contentItems = [];
  for (const c of result?.content || []) {
    if (c.type === 'text' && typeof c.text === 'string') {
      contentItems.push({ type: 'inputText', text: maskBoundToken(c.text, token) });
    } else if (c.type === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(c.mimeType) && c.data) {
      contentItems.push({ type: 'inputImage', imageUrl: 'data:' + c.mimeType + ';base64,' + c.data });
    }
  }
  if (!contentItems.length) contentItems.push({ type: 'inputText', text: result?.isError ? '工具执行失败' : '已完成' });
  return { success: !result?.isError, contentItems };
}

export async function connectChatTools({ sessionKey, boundToken, profile, dataDir, signal, onDisconnect }) {
  const clients = [];
  const byName = new Map();
  const specs = [];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const c of clients) void c.close().catch(() => {});
  };
  const empty = { specs, close, call: async () => failedTool('当前会话未开放工具') };
  if (!sessionKey || ['slang:learner', 'whale-wx:vision'].includes(sessionKey)) return empty;
  const isSocial = /^(?:(?:qq|wechat):)?(?:group|private):[^:\s]+$/.test(sessionKey);
  const isBili = /^(?:bili-(?:dm|inbox):\d+|bili-roam(?:-comment)?)$/.test(sessionKey);
  if (!isSocial && !isBili) return empty;
  if (!boundToken || !dataDir || !['group_scoped', 'group_readonly', 'full'].includes(profile)) {
    throw new Error('当前会话缺少有效的工具身份，未开启 Codex 线程');
  }
  const node = resolveNodeRuntimeExecutable();
  try {
    const listed = await Promise.all(Object.entries(scripts).map(async ([server, file]) => {
      const client = new Client({ name: 'hakimi-codex-chat', version: '1.0.0' });
      clients.push(client);
      const transport = new StdioClientTransport({
        command: node.command, args: [path.join(root, file)], cwd: path.dirname(root),
        stderr: 'ignore',
        env: {
          ...safeCliEnv(), ...node.env, QQ_CAT_DATA_DIR: path.resolve(dataDir),
          ...(server === 'onebot' && {
            QQ_MCP_HOST: 'codex-cli',
            QQ_BRIDGE_SELF_KEY: sessionKey, QQ_BRIDGE_AGENT_TOKEN: boundToken, QQ_MCP_PROFILE: profile,
          }),
        },
      });
      client.onclose = () => { if (!closed) onDisconnect?.(); };
      const options = { timeout: 20000, signal };
      await client.connect(transport, options);
      const { tools } = await client.listTools({}, options);
      return { client, server, tools };
    }));
    signal?.throwIfAborted();
    for (const { client, server, tools } of listed) {
      for (const { name, description, inputSchema } of tools) {
        if (byName.has(name) || name.startsWith('desktop_')) continue;
        // Do not advertise a token field. Bind it here after the SDK has selected the real schema.
        const schema = structuredClone(inputSchema);
        const bindToken = Object.hasOwn(schema.properties || {}, 'token');
        if (bindToken) delete schema.properties.token;
        if (schema.required) schema.required = schema.required.filter(k => k !== 'token');
        const bindKey = schema.required?.includes('key');
        if (bindKey) {
          schema.required = schema.required.filter(k => k !== 'key');
          delete schema.properties.key;
        }
        byName.set(name, { client, server, bindToken, bindKey });
        specs.push({ type: 'function', name, description: maskBoundToken(description || name, boundToken), inputSchema: schema });
      }
    }
  } catch (err) {
    close();
    throw new Error('无法加载本机会话工具：' + safeCodexError(err));
  }
  async function call(name, args, { timeout, signal: callSignal }) {
    const target = byName.get(name);
    if (!target || closed) return failedTool('工具不在当前会话的授权范围内');
    if (Object.hasOwn(args, 'token')) return failedTool('会话身份已自动绑定，不应传入 token');
    const bound = { ...args };
    if (target.bindToken && target.server === 'onebot') bound.token = boundToken;
    if (target.bindKey && bound.key == null) bound.key = sessionKey;
    // Explicitly supplied key/groupId is checked by the MCP server as in AGY.
    try {
      callSignal?.throwIfAborted();
      const result = await target.client.callTool({ name, arguments: bound }, undefined, { timeout, signal: callSignal });
      return codexToolResult(result, boundToken);
    } catch (error) {
      return failedTool(maskBoundToken(safeCodexError(error), boundToken));
    }
  }
  // The bridge's receipt tracker keys on the MCP-qualified tool name, while
  // app-server requires a bare function name in the model-facing catalog.
  const eventName = name => 'mcp__' + byName.get(name).server + '__' + name;
  return { specs, close, call, eventName };
}
