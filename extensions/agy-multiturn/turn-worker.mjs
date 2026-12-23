/**
 * Detached background turn worker for agy-multiturn.
 * Spawned by index.mjs with `{ detached: true, stdio: 'ignore', windowsHide: true }` + `child.unref()`
 * so Hakimipara's 3s hook timeout is never hit and shared-worker restarts do not kill running turns.
 *
 * Drains the session's FIFO `pendingQueue[]` one turn at a time, sends `||` first-bubble progress,
 * desktop approval hints, and final chunked replies via OneBot v11 HTTP API.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTurn, resolveRealHomeDir } from './antigravity-client.mjs';
import { sendToTarget } from './onebot-http.mjs';
import {
  appendTurnLog,
  getSession,
  shiftNextPrompt,
  updateSession,
} from './session-store.mjs';

export function shouldCancelSession(session) {
  return !session || session.status === 'CANCELLING';
}

export function formatPausedTurnCompletion(sessionId, turnNum, replyText = '') {
  const prefix = `📌 [后台连续任务 ${sessionId} 第 ${turnNum} 轮已完成，当前仍为日常聊天态，发 /mt-continue 可接回]`;
  const body = String(replyText || '').trim();
  return body ? `${prefix}\n${body}` : prefix;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--state-dir' && argv[i + 1]) out.stateDir = argv[++i];
    else if (key === '--session-key' && argv[i + 1]) out.sessionKey = argv[++i];
    else if (key === '--ext-dir' && argv[i + 1]) out.extDir = argv[++i];
    else if (key === '--cfg-file' && argv[i + 1]) out.cfgFile = argv[++i];
  }
  return out;
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {
    return {};
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const stateDir = args.stateDir ? path.resolve(args.stateDir) : '';
  const sessionKey = String(args.sessionKey || '').trim();
  const extDir = args.extDir ? path.resolve(args.extDir) : '';
  if (!stateDir || !sessionKey) process.exit(0);

  const runtimeCfg = args.cfgFile ? readJsonSafe(args.cfgFile) : {};
  const realHome = runtimeCfg.realHomeDir || resolveRealHomeDir(extDir);
  const onebotOverrides = {
    homeDir: realHome,
    hakimiparaConfigPath: runtimeCfg.hakimiparaConfigPath || '',
    onebotHttpUrl: runtimeCfg.onebotHttpUrl || '',
    onebotTokenEnv: runtimeCfg.onebotTokenEnv || '',
    onebotTokenFile: runtimeCfg.onebotTokenFile || '',
    onebotConfigDir: runtimeCfg.onebotConfigDir || '',
    ownerQQ: runtimeCfg.ownerQQ || '',
  };
  const maxChunkChars = Math.max(200, Math.min(4000, Number(runtimeCfg.maxChunkChars) || 1500));

  // Claim workerPid for this session
  const claimed = updateSession(stateDir, sessionKey, (s) => ({
    ...s,
    workerPid: process.pid,
  }));
  if (!claimed) process.exit(0);

  try {
    while (true) {
      const { session, item } = shiftNextPrompt(stateDir, sessionKey);
      if (!session || !item) break;

      const targetKind = session.kind === 'group' ? 'group' : 'private';
      const targetId = session.targetId || session.ownerQQ;
      const startedAt = Date.now();
      const nextTurnNo = (Number(session.turnCount) || 0) + 1;

      const sendReply = async (text) => {
        if (!targetId || !text) return;
        await sendToTarget(onebotOverrides, {
          kind: targetKind,
          id: targetId,
          text,
          maxChunkChars,
        }).catch(() => {});
      };

      const shouldCancel = () => {
        const cur = getSession(stateDir, sessionKey);
        return shouldCancelSession(cur);
      };

      let result;
      try {
        result = await runTurn({
          homeDir: realHome,
          extensionDir: extDir,
          conversationId: session.conversationId || '',
          promptText: item.text,
          model: item.modelOverride || session.model || runtimeCfg.defaultModel || '',
          title: `[QQ连续任务 ${session.sessionId}] ${item.text.slice(0, 28)}`,
          onConversationId: (cid) => {
            if (!cid) return;
            updateSession(stateDir, sessionKey, (s) => ({
              ...s,
              conversationId: cid,
              workerPid: process.pid,
            }));
          },
          onFirstBubble: async (headText) => {
            const cur = getSession(stateDir, sessionKey);
            if (cur?.paused) {
              await sendReply(`📌 [后台连续任务 ${session.sessionId} 第 ${nextTurnNo} 轮进展]\n${headText}`);
            } else {
              await sendReply(headText);
            }
          },
          onWaitingApproval: async () => {
            await sendReply(
              `⚠️ 连续任务 [${session.sessionId}] 正在等待 Antigravity 桌面端权限确认，请在电脑上点击允许或发送 /mt-cancel 中断本轮。`,
            );
          },
          shouldCancel,
        });
      } catch (err) {
        result = {
          conversationId: session.conversationId || '',
          replyText: '',
          firstBubbleSent: false,
          cancelled: false,
          error: String(err?.message || err),
          backend: 'client-ls',
        };
      }

      const durationMs = Date.now() - startedAt;
      const stillActive = getSession(stateDir, sessionKey);
      if (!stillActive) {
        // Session was ended via /mt-end while running
        appendTurnLog(stateDir, {
          sessionId: session.sessionId,
          conversationId: result.conversationId || session.conversationId,
          turn: nextTurnNo,
          status: 'ended',
          backend: result.backend,
          durationMs,
          summary: 'session ended during turn',
        });
        break;
      }

      if (result.cancelled) {
        const isPausedNow = Boolean(stillActive.paused);
        updateSession(stateDir, sessionKey, (s) => ({
          ...s,
          conversationId: result.conversationId || s.conversationId,
          status: 'IDLE',
          workerPid: process.pid,
        }));
        appendTurnLog(stateDir, {
          sessionId: session.sessionId,
          conversationId: result.conversationId || session.conversationId,
          turn: nextTurnNo,
          status: 'cancelled',
          backend: result.backend,
          durationMs,
          summary: 'cancelled by owner',
        });
        if (isPausedNow) {
          await sendReply(
            `🛑 [后台连续任务 ${session.sessionId} 当前轮次已中断，当前仍为日常聊天态，发 /mt-continue 可接回]`,
          );
        } else {
          await sendReply(
            `🛑 连续任务 [${session.sessionId}] 当前轮次已中断，会话仍保持开启（直接发消息继续，/mt-pause 挂起，或发 /mt-end 结束）。`,
          );
        }
        continue;
      }

      if (result.error && !result.replyText) {
        const isPausedNow = Boolean(stillActive.paused);
        updateSession(stateDir, sessionKey, (s) => ({
          ...s,
          conversationId: result.conversationId || s.conversationId,
          status: 'IDLE',
          workerPid: process.pid,
        }));
        appendTurnLog(stateDir, {
          sessionId: session.sessionId,
          conversationId: result.conversationId || session.conversationId,
          turn: nextTurnNo,
          status: 'error',
          backend: result.backend,
          durationMs,
          summary: result.error,
        });
        if (isPausedNow) {
          await sendReply(
            `📌 [后台连续任务 ${session.sessionId} 第 ${nextTurnNo} 轮执行失败，当前仍为日常聊天态，发 /mt-continue 可接回]\n${result.error}`,
          );
        } else {
          await sendReply(`⚠️ 连续任务 [${session.sessionId}] 第 ${nextTurnNo} 轮执行失败：${result.error}`);
        }
        continue;
      }

      const finalText = String(result.replyText || '').trim();
      const summary = (finalText || '(首泡已发送)').replace(/\s+/g, ' ').slice(0, 80);
      const isPausedAfterTurn = Boolean(stillActive.paused);
      updateSession(stateDir, sessionKey, (s) => ({
        ...s,
        conversationId: result.conversationId || s.conversationId,
        status: 'IDLE',
        turnCount: nextTurnNo,
        lastSummary: summary,
        workerPid: process.pid,
      }));

      appendTurnLog(stateDir, {
        sessionId: session.sessionId,
        conversationId: result.conversationId || session.conversationId,
        turn: nextTurnNo,
        status: 'ok',
        backend: result.backend,
        durationMs,
        summary,
      });

      if (isPausedAfterTurn) {
        const body = finalText || (!result.firstBubbleSent ? '（无额外文本输出）' : '');
        await sendReply(formatPausedTurnCompletion(session.sessionId, nextTurnNo, body));
      } else if (finalText) {
        await sendReply(finalText);
      } else if (!result.firstBubbleSent) {
        await sendReply(`✅ 连续任务 [${session.sessionId}] 第 ${nextTurnNo} 轮已完成（无额外文本输出）。`);
      }
    }
  } finally {
    updateSession(stateDir, sessionKey, (s) => {
      if (s.workerPid !== process.pid) return s;
      return {
        ...s,
        status: s.status === 'RUNNING' || s.status === 'CANCELLING' ? 'IDLE' : s.status,
        workerPid: 0,
      };
    });
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch(() => {
    process.exit(1);
  });
}
