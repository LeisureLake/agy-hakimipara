#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { OneBotClient } from './onebot-client.mjs';
import {
  downloadFromUrl,
  generateTextPreview,
  sanitizeFilename,
  stageBase64File,
  stageLocalFile,
  validateOutboundFile,
} from './file-ops.mjs';

const SERVER_INFO = {
  name: 'qq-file-bridge',
  version: '0.3.1',
};

const PROTOCOL_VERSION = '2024-11-05';

const onebot = new OneBotClient();

const TOOLS = [
  {
    name: 'qq_file_bridge_status',
    description:
      'Check OneBot v11 HTTP reachability (NapCat / LLOneBot / Lagrange / OpenQQ / SnowLuma), detected backend version info, online status, and auto-discovered default owner QQ (never returns tokens or secrets).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'qq_list_recent_files',
    description:
      'List recent QQ file messages from private chat (defaults to ownerQQ) or group chat (group_id, with optional group root files). Gracefully handles OneBot v11 backends without history APIs.',
    inputSchema: {
      type: 'object',
      properties: {
        chat_type: {
          type: 'string',
          enum: ['private', 'group'],
          description: 'Chat type to inspect. Defaults to "private" (or "group" if group_id is provided).',
        },
        user_id: {
          type: 'string',
          description: 'QQ user ID for private chat. Defaults to auto-discovered ownerQQ.',
        },
        group_id: {
          type: 'string',
          description: 'QQ group ID when chat_type is "group".',
        },
        count: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Number of recent history messages to scan (default 20, max 100).',
        },
        include_group_root_files: {
          type: 'boolean',
          description: 'When chat_type is "group", also include files from the group root file list.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'qq_download_file',
    description:
      'Download a received QQ file by file_id, message_id, or latest=true via universal OneBot v11 fallback (local path / inline base64 / SSRF-checked URL) into ~/.gemini/qq-file-bridge/downloads/ and return local_path, file_name, file_size, sha256, and optional text preview.',
    inputSchema: {
      type: 'object',
      properties: {
        file_id: {
          type: 'string',
          description: 'OneBot v11 file_id from qq_list_recent_files.',
        },
        file: {
          type: 'string',
          description: 'Optional OneBot file identifier/name if file_id is not available.',
        },
        message_id: {
          type: ['string', 'integer'],
          description: 'QQ message_id containing a file segment.',
        },
        latest: {
          type: 'boolean',
          description: 'If true, automatically download the most recent file from the specified (or default owner private) chat.',
        },
        chat_type: {
          type: 'string',
          enum: ['private', 'group'],
          description: 'Chat type when using latest=true or group URL fallback. Defaults to "private" (or "group" if group_id is provided).',
        },
        user_id: {
          type: 'string',
          description: 'QQ user ID for private chat lookup when latest=true. Defaults to ownerQQ.',
        },
        group_id: {
          type: 'string',
          description: 'QQ group ID when latest=true in a group or for group file URL fallback.',
        },
        busid: {
          type: ['string', 'integer'],
          description: 'Optional group file busid for get_group_file_url fallback.',
        },
        file_name: {
          type: 'string',
          description: 'Optional override for the saved filename (will be sanitized).',
        },
        include_preview: {
          type: 'boolean',
          description: 'Include a short UTF-8 text preview (up to 2000 chars) if the file is plain text (default true).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'qq_send_file',
    description:
      'Send a local file to a QQ private chat (defaults to ownerQQ) or group chat (group_id, optional folder) using universal OneBot v11 fallback (upload_*_file -> file:/// URI -> send_*_msg file segment). Validates symlinks, size cap, and blocks sensitive credential/config paths.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute or relative local path to the regular file to upload.',
        },
        chat_type: {
          type: 'string',
          enum: ['private', 'group'],
          description: 'Destination chat type. Defaults to "private" (or "group" if group_id is provided).',
        },
        user_id: {
          type: 'string',
          description: 'Destination QQ user ID for private chat. Defaults to ownerQQ.',
        },
        group_id: {
          type: 'string',
          description: 'Destination QQ group ID when chat_type is "group".',
        },
        file_name: {
          type: 'string',
          description: 'Optional display filename in QQ (defaults to local file basename, sanitized).',
        },
        folder: {
          type: 'string',
          description: 'Optional group folder ID/name for group file uploads.',
        },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
  },
];

function extractFilesFromMessages(messages, chatType, targetId) {
  const results = [];
  if (!Array.isArray(messages)) return results;

  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const segments = Array.isArray(msg.message) ? msg.message : [];
    const senderInfo = msg.sender || {};
    const sender = {
      user_id:
        senderInfo.user_id != null
          ? String(senderInfo.user_id)
          : msg.user_id != null
            ? String(msg.user_id)
            : null,
      nickname: senderInfo.card || senderInfo.nickname || null,
    };
    const msgTime = typeof msg.time === 'number' ? msg.time : null;

    for (const seg of segments) {
      if (!seg || seg.type !== 'file' || !seg.data) continue;
      const d = seg.data;
      const fileSizeNum =
        d.file_size != null ? Number(d.file_size) : d.size != null ? Number(d.size) : null;
      results.push({
        message_id: msg.message_id != null ? String(msg.message_id) : null,
        time: msgTime,
        time_iso: msgTime ? new Date(msgTime * 1000).toISOString() : null,
        sender,
        file_name: d.name || d.file || 'unknown',
        file_id: d.file_id || null,
        file: d.file || null,
        url: typeof d.url === 'string' && d.url.trim() ? d.url.trim() : null,
        busid: d.busid ?? null,
        file_size: Number.isFinite(fileSizeNum) ? fileSizeNum : null,
        chat_type: chatType,
        target_id: String(targetId),
        source: 'message',
      });
    }
  }

  // Sort newest first
  results.sort((a, b) => (b.time || 0) - (a.time || 0));
  return results;
}

function resolveChatTarget(args, defaultOwnerQQ) {
  const chatType = args.chat_type || (args.group_id ? 'group' : 'private');
  if (chatType === 'group') {
    const groupId = args.group_id ? String(args.group_id).trim() : '';
    if (!groupId) {
      throw new Error('group_id is required when chat_type is "group"');
    }
    return { chatType: 'group', targetId: groupId };
  }
  const userId = args.user_id ? String(args.user_id).trim() : defaultOwnerQQ || '';
  if (!userId) {
    throw new Error(
      'user_id is required because default ownerQQ could not be auto-discovered. Provide user_id or set QQ_FILE_BRIDGE_OWNER_QQ.',
    );
  }
  return { chatType: 'private', targetId: userId };
}

function resolveLocalFileCandidate(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return '';
    }
  }
  return trimmed;
}

async function handleStatus(client = onebot) {
  const summary = client.getSafeConfigSummary();
  try {
    const [status, versionInfo] = await Promise.all([
      client.getStatus(),
      client.getVersionInfo().catch(() => null),
    ]);
    return {
      onebot_reachable: true,
      online: Boolean(status?.online),
      good: Boolean(status?.good),
      backend: versionInfo
        ? {
            app_name: versionInfo.app_name || null,
            app_version: versionInfo.app_version || null,
            protocol_version: versionInfo.protocol_version || null,
          }
        : null,
      ...summary,
    };
  } catch (err) {
    return {
      onebot_reachable: false,
      online: false,
      good: false,
      backend: null,
      error: err.message,
      ...summary,
    };
  }
}

async function handleListRecentFiles(args = {}, client = onebot) {
  const summary = client.getSafeConfigSummary();
  const { chatType, targetId } = resolveChatTarget(args, summary.default_owner_qq);
  const count = Math.min(Math.max(Number(args.count) || 20, 1), 100);

  let messages = [];
  let historyNote = null;
  try {
    let historyData;
    if (chatType === 'group') {
      historyData = await client.getGroupMsgHistory({
        group_id: targetId,
        count,
        reverseOrder: true,
      });
    } else {
      historyData = await client.getFriendMsgHistory({
        user_id: targetId,
        count,
        reverseOrder: true,
      });
    }

    messages = Array.isArray(historyData)
      ? historyData
      : Array.isArray(historyData?.messages)
        ? historyData.messages
        : [];
  } catch (histErr) {
    historyNote = `Message history query unavailable on this OneBot v11 backend (${histErr.message}). You can still download files directly by passing file_id or message_id to qq_download_file.`;
  }

  const files = extractFilesFromMessages(messages, chatType, targetId);

  const shouldFetchGroupRoot =
    chatType === 'group' && (Boolean(args.include_group_root_files) || Boolean(historyNote));
  if (shouldFetchGroupRoot) {
    try {
      const rootData = await client.getGroupRootFiles({ group_id: targetId });
      const rootFiles = Array.isArray(rootData?.files) ? rootData.files : [];
      for (const rf of rootFiles) {
        if (!rf) continue;
        const uploadTime = typeof rf.upload_time === 'number' ? rf.upload_time : null;
        files.push({
          message_id: null,
          time: uploadTime,
          time_iso: uploadTime ? new Date(uploadTime * 1000).toISOString() : null,
          sender: {
            user_id: rf.uploader != null ? String(rf.uploader) : null,
            nickname: rf.uploader_name || null,
          },
          file_name: rf.file_name || 'unknown',
          file_id: rf.file_id || null,
          file: rf.file_name || null,
          url: null,
          busid: rf.busid ?? null,
          file_size: Number.isFinite(Number(rf.file_size)) ? Number(rf.file_size) : null,
          chat_type: 'group',
          target_id: targetId,
          source: 'group_root_file',
        });
      }
      files.sort((a, b) => (b.time || 0) - (a.time || 0));
    } catch (rootErr) {
      if (historyNote) {
        historyNote = `${historyNote} Group root file query also failed (${rootErr.message}).`;
      } else {
        throw rootErr;
      }
    }
  }

  const result = {
    chat_type: chatType,
    target_id: targetId,
    scanned_messages: messages.length,
    count: files.length,
    files,
  };
  if (historyNote) {
    result.note = historyNote;
  }
  return result;
}

async function handleDownloadFile(args = {}, client = onebot) {
  const summary = client.getSafeConfigSummary();
  let fileId = args.file_id ? String(args.file_id).trim() : '';
  let fileParam = args.file ? String(args.file).trim() : '';
  let desiredName = args.file_name ? String(args.file_name).trim() : '';
  let sourceChatType = args.chat_type || (args.group_id ? 'group' : null);
  let sourceTargetId = args.group_id || args.user_id || null;
  let busid = args.busid ?? null;
  let segmentDirectUrl = '';

  if (!fileId && !fileParam) {
    if (
      args.message_id !== undefined &&
      args.message_id !== null &&
      String(args.message_id).trim()
    ) {
      const msg = await client.getMsg({ message_id: args.message_id });
      const msgFiles = extractFilesFromMessages(
        [msg],
        sourceChatType || (msg?.group_id ? 'group' : 'private'),
        sourceTargetId || msg?.group_id || msg?.user_id || '',
      );
      if (msgFiles.length === 0) {
        throw new Error(`No file segment found in message_id=${args.message_id}`);
      }
      const picked = msgFiles[0];
      fileId = picked.file_id || '';
      fileParam = picked.file || '';
      if (!desiredName) desiredName = picked.file_name;
      sourceChatType = picked.chat_type;
      sourceTargetId = picked.target_id;
      if (busid == null && picked.busid != null) busid = picked.busid;
      if (picked.url) segmentDirectUrl = picked.url;
    } else if (args.latest === true) {
      const listed = await handleListRecentFiles(
        {
          chat_type: args.chat_type,
          user_id: args.user_id,
          group_id: args.group_id,
          count: 30,
          include_group_root_files: Boolean(args.group_id),
        },
        client,
      );
      if (!listed.files || listed.files.length === 0) {
        const extra = listed.note ? ` (${listed.note})` : '';
        throw new Error(
          `No recent files found in ${listed.chat_type} chat (${listed.target_id})${extra}.`,
        );
      }
      const picked = listed.files[0];
      fileId = picked.file_id || '';
      fileParam = picked.file || '';
      if (!desiredName) desiredName = picked.file_name;
      sourceChatType = picked.chat_type;
      sourceTargetId = picked.target_id;
      if (busid == null && picked.busid != null) busid = picked.busid;
      if (picked.url) segmentDirectUrl = picked.url;
    } else {
      throw new Error(
        'Provide file_id, file, message_id, or set latest=true to download the most recent file.',
      );
    }
  }

  let getFileData = null;
  let getFileErr = null;
  if (fileId || fileParam) {
    try {
      getFileData = await client.getFile({
        file_id: fileId || undefined,
        file: fileParam || undefined,
      });
    } catch (err) {
      getFileErr = err;
    }
  }

  const effectiveName =
    desiredName ||
    getFileData?.file_name ||
    (fileParam && !fileParam.includes('/') && !fileParam.includes('\\') ? fileParam : '') ||
    'qq-file.bin';

  let staged = null;
  let transferMethod = null;

  // Format 1: local file path on disk (or file:/// URI)
  const localCandidate = resolveLocalFileCandidate(getFileData?.file);
  if (localCandidate && fs.existsSync(localCandidate)) {
    staged = await stageLocalFile(localCandidate, effectiveName, {
      downloadsDir: summary.downloads_dir,
      maxBytes: summary.max_file_bytes,
    });
    transferMethod = 'local_file';
  }
  // Format 2: inline base64 payload (e.g. Lagrange / LLOneBot)
  else if (typeof getFileData?.base64 === 'string' && getFileData.base64.trim()) {
    staged = await stageBase64File(getFileData.base64, effectiveName, {
      downloadsDir: summary.downloads_dir,
      maxBytes: summary.max_file_bytes,
    });
    transferMethod = 'base64';
  }
  // Format 3: remote URL from get_file, get_*_file_url fallback, or direct segment URL
  else {
    let downloadUrl = typeof getFileData?.url === 'string' ? getFileData.url.trim() : '';
    if (downloadUrl) {
      transferMethod = 'get_file_url';
    }

    if (!downloadUrl && fileId) {
      try {
        if (sourceChatType === 'group' && sourceTargetId) {
          const urlRes = await client.getGroupFileUrl({
            group_id: sourceTargetId,
            file_id: fileId,
            busid: busid ?? undefined,
          });
          downloadUrl = typeof urlRes?.url === 'string' ? urlRes.url.trim() : '';
        } else {
          const urlRes = await client.getPrivateFileUrl({ file_id: fileId });
          downloadUrl = typeof urlRes?.url === 'string' ? urlRes.url.trim() : '';
        }
        if (downloadUrl) {
          transferMethod = 'file_url_fallback';
        }
      } catch {
        // Ignore fallback URL error; try direct segment URL next.
      }
    }

    if (!downloadUrl && segmentDirectUrl) {
      downloadUrl = segmentDirectUrl;
      transferMethod = 'segment_url';
    }

    if (!downloadUrl) {
      throw new Error(
        `Unable to download file (file_id=${fileId || 'none'}): ${getFileErr?.message || 'OneBot backend returned neither an existing local file path, base64 payload, nor a download URL.'}`,
      );
    }

    staged = await downloadFromUrl(downloadUrl, effectiveName, {
      downloadsDir: summary.downloads_dir,
      maxBytes: summary.max_file_bytes,
    });
  }

  const result = {
    local_path: staged.local_path,
    file_name: staged.file_name,
    file_size: staged.file_size,
    sha256: staged.sha256,
    transfer_method: transferMethod,
  };
  if (sourceChatType) result.source_chat_type = sourceChatType;
  if (sourceTargetId) result.source_target_id = String(sourceTargetId);

  if (args.include_preview !== false) {
    const preview = generateTextPreview(staged.local_path, 2000);
    if (preview !== null) {
      result.preview = preview;
    }
  }

  return result;
}

async function handleSendFile(args = {}, client = onebot) {
  const summary = client.getSafeConfigSummary();
  const validated = validateOutboundFile(args.file_path, {
    maxBytes: summary.max_file_bytes,
  });
  const { chatType, targetId } = resolveChatTarget(args, summary.default_owner_qq);
  const uploadName = sanitizeFilename(args.file_name || validated.defaultName, validated.defaultName);

  const { result: uploadResult, method } = await client.sendFileWithFallback({
    chatType,
    targetId,
    realPath: validated.realPath,
    name: uploadName,
    folder: args.folder || undefined,
  });

  return {
    sent: true,
    chat_type: chatType,
    target_id: targetId,
    file_name: uploadName,
    file_size: validated.size,
    file_id: uploadResult?.file_id ?? null,
    message_id: uploadResult?.message_id ?? null,
    transfer_method: method,
  };
}

export async function handleToolCall(name, args, client = onebot) {
  switch (name) {
    case 'qq_file_bridge_status':
      return await handleStatus(client);
    case 'qq_list_recent_files':
      return await handleListRecentFiles(args || {}, client);
    case 'qq_download_file':
      return await handleDownloadFile(args || {}, client);
    case 'qq_send_file':
      return await handleSendFile(args || {}, client);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function sendJsonRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(id, result) {
  sendJsonRpc({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const errObj = { code, message };
  if (data !== undefined) errObj.data = data;
  sendJsonRpc({ jsonrpc: '2.0', id, error: errObj });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (!method || typeof method !== 'string') {
    if (!isNotification) {
      sendError(id, -32600, 'Invalid Request: missing method');
    }
    return;
  }

  try {
    if (method === 'initialize') {
      const requestedVersion =
        typeof params?.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : PROTOCOL_VERSION;
      sendResult(id, {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: SERVER_INFO,
      });
      return;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return;
    }

    if (method === 'ping') {
      if (!isNotification) sendResult(id, {});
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
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
          isError: false,
        });
      } catch (toolErr) {
        sendResult(id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: toolErr?.message || String(toolErr) }, null, 2),
            },
          ],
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
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let inFlight = 0;
  let inputClosed = false;

  function maybeExit() {
    if (inputClosed && inFlight === 0) {
      process.exit(0);
    }
  }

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
