/**
 * 猫猫共读书房 MCP Server（零外部依赖，纯 Node.js stdio JSON-RPC 2.0）
 * 暴露 4 个原生工具：book_list / book_read / book_remember / book_jump
 */
import readline from 'node:readline';
import { jumpBook, listBooks, readBook, rememberBook } from './book-engine.mjs';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'book_list',
    description: '列出书架文件夹里的电子书（.epub / .txt / .md）及每本书的当前阅读进度（未开始 / 第几章 / 已读完）。',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: {
          type: 'string',
          description: '可选：在 QQ 会话中调用时请透传当前 sessionKey（如 qq:private:2220392742），用于权限校验；桌面端可省略。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'book_read',
    description: '按书名开始或继续读一本电子书。返回：全书走向 + 最近前情 + 共读笔记 + 本次原文 + 进度。读完后与用户讨论感受与情节，告一段落后调用 book_remember 更新摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '书名（支持文件名片段，如「桔梗花」「东方快车」）；省略时续读当前会话正在读的那本。',
        },
        chars: {
          type: 'integer',
          description: '本次读取字数（默认按配置 4000，范围 100~20000）。',
        },
        sessionKey: {
          type: 'string',
          description: '可选：QQ 会话中调用时透传当前 sessionKey；桌面端可省略。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'book_remember',
    description: '讨论告一段落后，把精简后的全书走向（overall）、最近前情（recent）或共读笔记（notes/append）写回本书状态文件；不传写入参数时读取当前摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '书名；省略时使用当前会话正在读的那本。',
        },
        overall: {
          type: 'string',
          description: '更新后的全书走向概览（建议 ≤1000 字）；无大变化可不传。',
        },
        recent: {
          type: 'string',
          description: '最近这一段的前情与讨论结论（建议 ≤500 字）。',
        },
        notes: {
          type: 'string',
          description: '整体覆盖共读笔记（已确认设定、用户观点与伏笔猜测，≤800 字）。',
        },
        append: {
          type: 'string',
          description: '追加一条共读笔记（推荐，不覆盖已有笔记）。',
        },
        sessionKey: {
          type: 'string',
          description: '可选：QQ 会话中调用时透传当前 sessionKey；桌面端可省略。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'book_jump',
    description: '跳转到指定章节序号（1基）或章节标题关键词并读取原文，用于跳章或重读核对细节。',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: '书名；省略时使用当前会话正在读的那本。',
        },
        chapter: {
          oneOf: [{ type: 'integer' }, { type: 'string' }],
          description: '章节序号（从 1 开始）或章节标题关键词（如 3、"序章"、"案发"）。',
        },
        offset: {
          type: 'integer',
          description: '从该章第几个字符开始读，默认 0。',
        },
        chars: {
          type: 'integer',
          description: '本次读取字数，省略则用默认配置。',
        },
        sessionKey: {
          type: 'string',
          description: '可选：QQ 会话中调用时透传当前 sessionKey；桌面端可省略。',
        },
      },
      required: ['chapter'],
      additionalProperties: false,
    },
  },
];

function invokeTool(name, args = {}) {
  if (name === 'book_list') {
    const res = listBooks(args);
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: res.error }] };
    const lines = [`📚 书架目录：${res.shelfDir}（共 ${res.count} 本，单次读 ${res.readChars} 字）`];
    if (res.books.length === 0) {
      lines.push('书架目前还是空的，把 .epub / .txt / .md 电子书放进该目录即可开始共读。');
    } else {
      for (const b of res.books) {
        const mark = b.active ? '▶ ' : '- ';
        lines.push(`${mark}《${b.title}》[${b.format.toUpperCase()}, ${b.sizeKb}KB] — ${b.progress}`);
      }
    }
    return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent: res };
  }

  if (name === 'book_read') {
    const res = readBook(args);
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: res.error }] };
    return { content: [{ type: 'text', text: res.text }], structuredContent: res };
  }

  if (name === 'book_remember') {
    const res = rememberBook(args);
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: res.error }] };
    return { content: [{ type: 'text', text: res.text }], structuredContent: res };
  }

  if (name === 'book_jump') {
    const res = jumpBook(args);
    if (!res.ok) return { isError: true, content: [{ type: 'text', text: res.error }] };
    return { content: [{ type: 'text', text: res.text }], structuredContent: res };
  }

  return { isError: true, content: [{ type: 'text', text: `未知工具：${name}` }] };
}

function dispatch(req) {
  const method = req?.method;
  const params = req?.params || {};
  if (method === 'initialize') {
    const pv = params.protocolVersion;
    return {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(pv) ? pv : SUPPORTED_PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'book-companion', version: '1.0.0' },
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    return invokeTool(params.name, params.arguments || {});
  }
  const err = new Error(`Method not found: ${method}`);
  err.code = -32601;
  throw err;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: String(err?.message || err) } })}\n`);
    return;
  }
  if (req.id === undefined || req.id === null) return; // JSON-RPC notification
  try {
    const result = dispatch(req);
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: req.id, result })}\n`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: Number(err?.code) || -32603, message: String(err?.message || err) },
    })}\n`);
  }
});
