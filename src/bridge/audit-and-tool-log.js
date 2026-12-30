import { inOrder, writeJsonAsync } from '../v5/atomic-json-writer.js';
/**
 * 反馈记录、工具调用日志与递归敏感参数脱敏器
 * (src/bridge/audit-and-tool-log.js)
 *
 * 从 src/bridge.js 渐进剥离：
 * - state/feedback.json 读写与脱敏
 * - state/tool-calls.jsonl 内存计数封顶追加与多层 JSON 参数递归脱敏
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import { truncateText } from '../md-to-plain.js';
const SENSITIVE_ARG_KEYS = new Set([
    'token',
    'authorization',
    'password',
    'passwd',
    'secret',
    'apikey',
    'api_key',
    'accesskey',
    'access_key',
    'accesstoken',
    'access_token',
    'cookie',
    'session',
    'privatekey',
    'private_key',
    'clientsecret',
    'client_secret',
    'refreshtoken',
    'refresh_token',
    'x-agent-token',
    'x_agent_token',
]);
export function createAuditAndToolLogManager({ feedbackFile, toolLogFile, readJsonSafe, atomicWriteJson, createCappedLogger, redactSensitiveText, log = () => { }, }) {
    const appendToolLogFile = createCappedLogger(toolLogFile, 2000);
    function redactSensitive(obj) {
        if (Array.isArray(obj))
            return obj.map(redactSensitive);
        if (obj && typeof obj === 'object') {
            const out = Object.create(null);
            for (const [k, v] of Object.entries(obj)) {
                const key = String(k).toLowerCase();
                if (key === '__proto__' || key === 'constructor' || key === 'prototype')
                    continue;
                out[k] = SENSITIVE_ARG_KEYS.has(key) ? '***' : redactSensitive(v);
            }
            return out;
        }
        if (typeof obj === 'string')
            return redactSensitiveText(obj);
        return obj;
    }
    function sanitizeToolArgs(args) {
        if (args === undefined || args === null)
            return null;
        let parsed = args;
        for (let i = 0; i < 4; i += 1) {
            if (typeof parsed !== 'string')
                break;
            try {
                const next = JSON.parse(parsed);
                parsed = next;
                if (typeof next !== 'string')
                    break;
            }
            catch {
                break;
            }
        }
        const safe = redactSensitive(parsed);
        let text;
        try {
            text = JSON.stringify(safe);
        }
        catch {
            text = String(safe);
        }
        if (text.length > 2000)
            text = `${truncateText(text, 2000)}…(truncated)`;
        return text;
    }
    function readFeedbackEntries() {
        const data = readJsonSafe(feedbackFile, []);
        return Array.isArray(data) ? data : [];
    }
    function appendToList(entry) {
        const safeEntry = {
            ...entry,
            ...(typeof entry?.message === 'string' ? { message: redactSensitiveText(entry.message) } : {}),
        };
        const list = readFeedbackEntries();
        list.push(safeEntry);
        if (list.length > 500)
            list.splice(0, list.length - 500);
        return list;
    }
    function appendFeedbackEntry(entry) {
        atomicWriteJson(feedbackFile, appendToList(entry));
    }
    appendFeedbackEntry.async = (entry) => inOrder(feedbackFile, async () => {
        await writeJsonAsync(atomicWriteJson, feedbackFile, appendToList(entry));
    });
    function readToolLog(limit = 200) {
        try {
            const raw = fs.readFileSync(toolLogFile, 'utf8');
            const lines = raw.split('\n').filter(Boolean);
            const parsed = [];
            for (const line of lines.slice(-Math.max(1, Math.min(1000, Number(limit) || 200)))) {
                try {
                    parsed.push(JSON.parse(line));
                }
                catch (cause) {
                    fallbackChannel.publish('bridge.audit-and-tool-log:lookup:readToolLog.parse', cause);
                }
            }
            return parsed;
        }
        catch {
            return [];
        }
    }
    function appendToolLog(entry) {
        try {
            const safeEntry = { ...entry };
            if (typeof safeEntry.error === 'string')
                safeEntry.error = redactSensitiveText(safeEntry.error);
            if (typeof safeEntry.args === 'string') {
                let parsed = safeEntry.args;
                let parsedOk = false;
                for (let i = 0; i < 4; i += 1) {
                    try {
                        const next = JSON.parse(parsed);
                        parsed = next;
                        parsedOk = true;
                        if (typeof next !== 'string')
                            break;
                    }
                    catch {
                        break;
                    }
                }
                if (parsedOk) {
                    safeEntry.args = JSON.stringify(redactSensitive(parsed));
                }
                else {
                    safeEntry.args = redactSensitiveText(safeEntry.args);
                }
            }
            else if (safeEntry.args && typeof safeEntry.args === 'object') {
                safeEntry.args = redactSensitive(safeEntry.args);
            }
            appendToolLogFile(`${JSON.stringify(safeEntry)}\n`);
        }
        catch (error) {
            log('写入工具调用日志失败:', error instanceof Error ? error.message : error);
        }
    }
    return {
        readFeedbackEntries,
        appendFeedbackEntry,
        readToolLog,
        appendToolLog,
        redactSensitive,
        sanitizeToolArgs,
    };
}
