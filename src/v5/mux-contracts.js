import { finishReplyTurn } from '../reply-completion.js';
import { createTurnCollector } from '../turn-collector.js';
import { computeTurnReadOnlyLeaseMs } from './turn-access-policy.js';
import { executeHostLookupAsync } from './host-lookup.js';
import { rememberGeneratedCallTask } from '../generated-preview.js';
import { observeFactCheckToolCall } from '../fact-check.js';
export function captureTask(activeTask, lease) {
    return { ...(activeTask && { activeTask }), ...(lease && { lease }) };
}
export function errorMessage(value) {
    return value && typeof value === 'object' && 'message' in value ? value.message : undefined;
}
export function resolveMuxPorts({ v2ToolEnabled = null, botPermissions = null, webLookupFn = null, }) {
    return { v2ToolEnabled, botPermissions, webLookupFn };
}
