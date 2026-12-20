#!/usr/bin/env node
/**
 * 小黑盒互动版 · 零依赖独立 MCP 服务 (mcp/mcp-server.mjs)
 *
 * 采用标准 JSON-RPC 2.0 over stdio（NDJSON 帧协议，零第三方 npm 依赖）：
 * - 读操作（信息流 / 读帖含图片提取 / 搜帖 / 查游戏库 / 状态）走轻量 HTTP；
 * - 写操作（发帖含配图 / 评论）优先走小黑盒专用 Chrome CDP 浏览器，未启动时回退 HTTP 通道；
 * - 严格遵守控制台保存的权限开关、每日配额（0=禁止）与主人白名单边界，绝不泄露 Cookie 或密钥。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  HeyboxError,
  HeyboxService,
  extractHeyboxLinkId,
  normalizeHeyboxConfig,
} from '../heybox-core.mjs';
import { HeyboxCdpBridge } from '../heybox-cdp.mjs';

const SERVER_INFO = {
  name: 'heybox-interactive',
  version: '2.0.0',
};

const PROTOCOL_VERSION = '2024-11-05';

function resolveStateDir() {
  const envDir = String(process.env.HEYBOX_STATE_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  return path.join(os.homedir(), '.gemini', 'heybox-interactive', 'state');
}

function loadRuntimeConfig(stateDir) {
  const cfgPath = path.join(stateDir, 'mcp-config.json');
  try {
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      return normalizeHeyboxConfig(raw);
    }
  } catch {}
  return normalizeHeyboxConfig({
    enabled: true,
    allowLike: false,
    allowComment: false,
    allowPost: false,
    allowPostImages: false,
    allowSendDm: false,
    allowShare: true,
  });
}

const STATE_DIR = resolveStateDir();
fs.mkdirSync(STATE_DIR, { recursive: true });

const heybox = new HeyboxService({ stateDir: STATE_DIR });
const heyboxCdp = new HeyboxCdpBridge({ stateDir: STATE_DIR });

const TOOLS = [
  {
    name: 'heybox_status',
    description: '查询小黑盒登录状态、主人小黑盒 ID、权限开关、每日配额与专用 Chrome CDP 浏览器在线状态（只读，不含密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        verify: { type: 'boolean', description: '是否在线联网校验登录态，默认 false' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_feed',
    description: '浏览小黑盒社区首页信息流（返回最新游戏帖子列表：linkId、标题、作者、赞数、评论数与链接，只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        offset: { type: 'integer', minimum: 0, maximum: 200, description: '翻页偏移量，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '返回条数，默认 12' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_read_post',
    description: '读取小黑盒帖子正文、话题、热评及图片列表（同时兼容纯数字 link_id 与手机 App 分享的十六进制 link_id / 完整分享链接，只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '小黑盒帖子 link_id 或完整 xiaoheihe.cn 帖子/分享链接' },
        linkId: { type: 'string', description: 'target 的别名：帖子 link_id' },
        url: { type: 'string', description: 'target 的别名：帖子完整 URL' },
        includeComments: { type: 'boolean', description: '是否附带热门评论，默认 true' },
        maxComments: { type: 'integer', minimum: 0, maximum: 30, description: '返回热门评论条数，默认 12' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_search',
    description: '按关键词在小黑盒社区搜索帖子（返回 linkId、标题、作者、赞数与链接，只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '搜索关键词' },
        query: { type: 'string', description: 'keyword 的别名：搜索关键词' },
        offset: { type: 'integer', minimum: 0, maximum: 200, description: '翻页偏移量，默认 0' },
        limit: { type: 'integer', minimum: 3, maximum: 25, description: '返回条数（3~25），默认 12' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_game',
    description: '查询当前已登录小黑盒账号的游戏库（留空 query），或按关键词搜索小黑盒游戏库中的游戏评分与关注数（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：搜索游戏名称关键词；留空查询个人游戏库' },
        offset: { type: 'integer', minimum: 0, maximum: 200, description: '翻页偏移量，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '返回条数，默认 15' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_like',
    description: '给指定小黑盒帖子点赞或取消点赞（受控制台开关与每日配额硬限制，0=禁止）。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '小黑盒帖子 link_id 或完整帖子链接' },
        linkId: { type: 'string', description: 'target 的别名' },
        undo: { type: 'boolean', description: '设为 true 表示取消点赞，默认 false' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_comment',
    description: '在控制台开启「允许发表公开评论」且未超每日配额时，对指定小黑盒帖子发表评论或楼中楼回复（优先走专用 Chrome CDP 浏览器）。',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        target: { type: 'string', description: '小黑盒帖子 link_id 或完整帖子链接' },
        linkId: { type: 'string', description: 'target 的别名' },
        text: { type: 'string', minLength: 1, maxLength: 500, description: '评论正文内容' },
        rootId: { type: 'string', description: '可选：楼中楼根评论 ID' },
        replyId: { type: 'string', description: '可选：楼中楼被回复评论 ID' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_post',
    description: '在控制台开启「允许发表帖子」且未超每日配额时，在小黑盒社区发布图文帖或存草稿（优先走专用 Chrome CDP 浏览器，支持 images 自动上传官方图床）。',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 80, description: '帖子标题' },
        text: { type: 'string', maxLength: 4000, description: '帖子正文内容' },
        images: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 9,
          description: '可选：公网图片 URL 数组（最多 9 张，需开启「发帖允许附带配图」）',
        },
        draft: { type: 'boolean', description: '设为 true 仅存草稿不公开发布，默认 false' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_share',
    description: '上报指定小黑盒帖子的分享动作并返回帖子直达链接。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '小黑盒帖子 link_id 或完整帖子链接' },
        linkId: { type: 'string', description: 'target 的别名' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'heybox_dm_owner',
    description: '在控制台开启「允许站内私信给主人」且目标命中主人/白名单小黑盒 ID 时，在小黑盒站内私信或分享帖子给主人。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', maxLength: 400, description: '发送给主人的消息正文' },
        target: { type: 'string', description: '可选：附带分享的小黑盒帖子 link_id 或链接' },
        toUserId: { type: 'string', description: '可选：目标白名单小黑盒 ID，留空默认发给主人' },
      },
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  const cfg = loadRuntimeConfig(STATE_DIR);
  if (!cfg.enabled && name !== 'heybox_status') {
    throw new HeyboxError('控制台已关闭「启用小黑盒联动总开关」', 'forbidden');
  }

  if (name === 'heybox_status') {
    const status = await heybox.getStatus({ verify: Boolean(args.verify), cfg });
    const cdp = await heyboxCdp.probe({ port: cfg.cdpPort });
    return {
      ok: true,
      enabled: cfg.enabled,
      loggedIn: status.loggedIn,
      account: status.account,
      source: status.source,
      ownerHeyboxId: cfg.ownerHeyboxId || '',
      ownerName: cfg.ownerName || '主人',
      permissions: {
        allowLike: cfg.allowLike,
        allowComment: cfg.allowComment,
        allowPost: cfg.allowPost,
        allowPostImages: cfg.allowPostImages,
        allowSendDm: cfg.allowSendDm,
        allowShare: cfg.allowShare,
      },
      quota: status.quota,
      cdp,
    };
  }

  if (name === 'heybox_feed') {
    return await heybox.getFeed({ offset: Number(args.offset) || 0, limit: Number(args.limit) || 12, cfg });
  }

  if (name === 'heybox_read_post') {
    const target = String(args.target ?? args.linkId ?? args.url ?? '').trim();
    if (!target) throw new HeyboxError('请提供 target（link_id 或小黑盒帖子/分享链接）', 'input');
    return await heybox.getPostDetail(target, {
      includeComments: args.includeComments !== false,
      maxComments: Number(args.maxComments) || 12,
      cfg,
    });
  }

  if (name === 'heybox_search') {
    const keyword = String(args.keyword ?? args.query ?? '').trim();
    if (!keyword) throw new HeyboxError('请提供搜索关键词 keyword', 'input');
    return await heybox.searchPosts(keyword, { offset: Number(args.offset) || 0, limit: Number(args.limit) || 12 });
  }

  if (name === 'heybox_game') {
    const q = String(args.query || '').trim();
    if (q) {
      return await heybox.searchGames(q, { offset: Number(args.offset) || 0, limit: Number(args.limit) || 15 });
    }
    return await heybox.getMyGames({ offset: Number(args.offset) || 0, limit: Number(args.limit) || 15 });
  }

  if (name === 'heybox_like') {
    const target = String(args.target ?? args.linkId ?? '').trim();
    if (!target) throw new HeyboxError('请提供 target（link_id 或帖子链接）', 'input');
    return await heybox.likePost(target, { undo: Boolean(args.undo), cfg });
  }

  if (name === 'heybox_comment') {
    if (!cfg.allowComment) {
      throw new HeyboxError('控制台未开启「允许发表公开评论」开关（默认关闭防误发）', 'forbidden');
    }
    const target = String(args.target ?? args.linkId ?? '').trim();
    const text = String(args.text || '').trim();
    const rootId = String(args.rootId || '-1');
    const replyId = String(args.replyId || '-1');
    const linkId = extractHeyboxLinkId(target);
    if (!linkId) throw new HeyboxError('请提供有效的小黑盒帖子 link_id 或链接', 'input');

    const cdpSt = await heyboxCdp.probe({ port: cfg.cdpPort });
    if (cdpSt.running && rootId === '-1' && replyId === '-1') {
      await heybox.reserveExternalQuota('comments', cfg.dailyCommentLimit, '评论');
      try {
        return await heyboxCdp.commentOnPost({ linkId, text, port: cfg.cdpPort });
      } catch (err) {
        await heybox.rollbackExternalQuota('comments');
        throw err;
      }
    }
    return await heybox.commentPost(target, { text, rootId, replyId, cfg });
  }

  if (name === 'heybox_post') {
    if (!cfg.allowPost) {
      throw new HeyboxError('控制台未开启「允许发表帖子」开关（默认关闭防误发）', 'forbidden');
    }
    const images = Array.isArray(args.images) ? args.images : [];
    const draft = Boolean(args.draft);
    if (images.length > 0 && !cfg.allowPostImages) {
      throw new HeyboxError('控制台未开启「发帖允许附带配图」开关', 'forbidden');
    }
    const cdpSt = await heyboxCdp.probe({ port: cfg.cdpPort });
    if (cdpSt.running) {
      if (!draft) await heybox.reserveExternalQuota('posts', cfg.dailyPostLimit, '发帖');
      try {
        return await heyboxCdp.publishPost({
          title: args.title,
          text: args.text || '',
          images,
          draft,
          port: cfg.cdpPort,
        });
      } catch (err) {
        if (!draft) await heybox.rollbackExternalQuota('posts');
        throw err;
      }
    }
    try {
      return await heybox.createPost({ title: args.title, text: args.text || '', images, draft, cfg });
    } catch {
      throw new HeyboxError(
        '小黑盒纯 HTTP 发帖已被官方新版 16: 签名拦截。请在插件控制台点击「启动专用浏览器」并登录一次后，通过真实 Chrome CDP 稳定发帖与传图。',
        'auth',
      );
    }
  }

  if (name === 'heybox_share') {
    const target = String(args.target ?? args.linkId ?? '').trim();
    if (!target) throw new HeyboxError('请提供 target（link_id 或帖子链接）', 'input');
    return await heybox.sharePost(target, { cfg });
  }

  if (name === 'heybox_dm_owner') {
    return await heybox.sendDmToOwner({
      toUserId: args.toUserId,
      text: args.text,
      target: args.target || '',
      cfg,
    });
  }

  throw new Error(`未知工具: ${name}`);
}

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(id, result) {
  sendJson({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendJson({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  const id = msg?.id;
  const method = msg?.method;
  const params = msg?.params || {};
  const isNotification = id === undefined || id === null;

  try {
    if (method === 'initialize') {
      sendResult(id, {
        protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    }

    if (method === 'notifications/initialized') {
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      if (!toolName) {
        sendError(id, -32602, 'Invalid params: missing tool name');
        return;
      }
      try {
        const result = await handleToolCall(toolName, toolArgs);
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: false,
        });
      } catch (toolErr) {
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: toolErr?.message || String(toolErr) }, null, 2) }],
          isError: true,
        });
      }
      return;
    }

    if (!isNotification) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (!isNotification) {
      sendError(id, -32603, err?.message || 'Internal error');
    }
  }
}

function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let inFlight = 0;
  let inputClosed = false;

  const maybeExit = () => {
    if (inputClosed && inFlight === 0) process.exit(0);
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, 'Parse error');
      return;
    }
    inFlight += 1;
    handleMessage(parsed)
      .catch((err) => {
        if (parsed?.id !== undefined && parsed?.id !== null) {
          sendError(parsed.id, -32603, err?.message || 'Internal server error');
        }
      })
      .finally(() => {
        inFlight -= 1;
        maybeExit();
      });
  });

  rl.on('close', () => {
    inputClosed = true;
    maybeExit();
  });
}

const isDirectEntry =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startStdioServer();
}
