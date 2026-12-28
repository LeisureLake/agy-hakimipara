import os from 'node:os';
import { createStandbyClientLsCascade, executeClientLsTurn } from '../client-ls-runner.js';
import { executeAgyCliPrintTurn, resolveAgyBinary } from '../agy-client.js';
import { detectDesktopIntervention } from '../remote-task-routing.js';
import { normalizeRemoteTaskConfig } from '../remote-task/command-and-prompt.js';
export function resolveRunnerOptions({ ROOT = '', stateDir = '', workspaceDir = '', homeDir = os.homedir(), fetchImpl = fetch, getCfg = () => ({}), sendToQQ = async () => true, getSocialV2 = () => ({ conversations: new Map() }), getBot = () => null, semanticAux = null, routeSessionFn = null, inspectDesktopInputFn = detectDesktopIntervention, executeClientLsTurnFn = executeClientLsTurn, createStandbyCascadeFn = createStandbyClientLsCascade, executeAgyCliTurnFn = executeAgyCliPrintTurn, resolveAgyBinaryFn = resolveAgyBinary, redactSensitiveText = (s) => String(s ?? ''), onTaskResultDelivered = null, appendActivity = () => { }, log = () => { }, } = {}) {
    return {
        ROOT,
        stateDir,
        workspaceDir,
        homeDir,
        fetchImpl,
        getCfg,
        sendToQQ,
        getSocialV2,
        getBot,
        semanticAux,
        routeSessionFn,
        inspectDesktopInputFn,
        executeClientLsTurnFn,
        createStandbyCascadeFn,
        executeAgyCliTurnFn,
        resolveAgyBinaryFn,
        redactSensitiveText,
        onTaskResultDelivered,
        appendActivity,
        log,
    };
}
