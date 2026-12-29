// Sidecar entry point: watches Antigravity, decides how she feels, and tells the pet.
import { debuglog } from 'node:util';
const traceFallback = debuglog('hakimi');
import { trustSystemCerts } from './lib/system-ca.mjs';
import { randomBytes } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Brain, Budget, ModelResolver } from './lib/brain.mjs';
import { clearPetSidecarManifest, readBridgeConversationIds, readBridgePetMasterEnabled, readLocalBridgePersona, recallPetBridgeContext, recordPetTurnToCatMemory, writePetSidecarManifest, } from './lib/bridge-interop.mjs';
import { RendererBridge } from './lib/cdp.mjs';
import { Chat } from './lib/chat.mjs';
import { promote } from './lib/fallback.mjs';
import { DESKTOP_SCRIPT, DesktopPet } from './lib/desktop-pet.mjs';
import { ambientTriggers, chooseState, classifyTurnEnd, festival, isLate, modelFamily, REACTIONS, timeOfDay, } from './lib/director.mjs';
import { fill, resolveLanguage, UI } from './lib/lines.mjs';
import { PetHostBinding } from './lib/host-client.mjs';
import { createPetPollScope, Monitor, schedulePetTasks, stopPetServices } from './lib/monitor.mjs';
import { PanelServer, panelPage } from './lib/panel.mjs';
import { hagemiPaths, enterPetDataDir, readPendingUpdate, readPetVersion, readPanelPreload } from './lib/paths.mjs';
import { buildChatFacts } from './lib/persona.mjs';
import { formatDuration, isResetSoon, levelForModel, parseQuota, quotaEvents, quotaRows, summarize, } from './lib/quota.mjs';
import { readArt, rendererSource } from './lib/renderer-source.mjs';
import { SettingsStore } from './lib/settings.mjs';
import { agentsValue, SessionStats, sessionRows } from './lib/stats.mjs';
import { Updater, UPDATE_INTERVAL_MS } from './lib/updater.mjs';
const MINUTE = 60000;
const SIDECAR_PKG_VERSION = readPetVersion(import.meta.url);
const log = (message) => console.log(`[hagemi] ${message}`);
if (trustSystemCerts())
    log('using the system certificate store');
const { geminiDir, appDataDir, dataDir, desktopRuntimeDir, legacyDesktopRuntimeDir, bridgeStateDirs } = hagemiPaths();
const manifestDirs = [dataDir, ...bridgeStateDirs];
enterPetDataDir(dataDir);
const settings = new SettingsStore(join(dataDir, 'settings.json'));
const initialBridgeMaster = readBridgePetMasterEnabled(bridgeStateDirs);
if (typeof initialBridgeMaster === 'boolean' && initialBridgeMaster !== (settings.value.masterEnabled !== false)) {
    settings.patch({ masterEnabled: initialBridgeMaster });
}
const petPollScope = createPetPollScope();
let stopping = false;
let dormant = settings.value.masterEnabled === false;
const budget = new Budget(join(dataDir, 'budget.json'));
const ls = new PetHostBinding(process.env);
if (ls.status(false) === 'awaiting_host')
    console.warn('桌宠离线，等待宿主授权连接。独立启动时可从已连接的宿主重新打开。');
if (ls.status(false) === 'invalid_host')
    console.warn('桌宠离线，宿主连接配置无效。');
const models = new ModelResolver(ls);
let stats = new SessionStats({ ls });
// Models resting after a failure, shared so a model that just failed a chat is not asked for a comment.
const cooldowns = new Map();
let appLanguage = 'en';
const idleFacts = () => ({
    running: 0, subagents: 0, category: null, idleMs: 0, quietMs: 0, longestRunMs: 0, connected: false,
});
let facts = idleFacts();
let quota = summarize([], '');
let allBuckets = [];
let presence = { visible: true, focused: true, idleMs: 0 };
let selectedModel = null;
let chatStats = null, floatingWindows = 0;
let activeSince = null, lastToolAt = 0, compactingUntil = 0;
let lastFactsJson = '', lastLoggedState = null, lastState = null;
const language = () => resolveLanguage(settings.value.language, appLanguage);
const ui = () => UI[language()];
const quotaOptions = () => ({
    lowAt: settings.value.quota.lowAt,
    criticalAt: settings.value.quota.criticalAt,
    resetSoonMs: settings.value.quota.resetSoonMin * MINUTE,
});
// She lives in one of three places: floating over the whole desktop in her own window once its
// runtime is set up, over the app window when its DevTools port is open, otherwise in the side
// pane. Each connection carries the transport that reaches it.
const bridge = new RendererBridge({ onMessage: onPetMessage, onWindows, log });
const panelPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.HAGEMI_PANEL_PORT) || 0;
const hostProvidedToken = Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN);
const panelToken = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || (hostProvidedToken ? '' : randomBytes(18).toString('hex'));
const preloadFile = join(appDataDir, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js');
const resolvePanelScript = (host) => rendererSource(host === 'desktop' ? { desktop: true } : { embedded: true }).source;
let boundPanelPort = 0;
const panel = new PanelServer({
    port: panelPort,
    token: panelToken,
    onMessage: onPetMessage,
    onAdmin: handleAdminRequest,
    log,
    files: {
        page: panelPage,
        script: resolvePanelScript,
        preload: () => readPanelPreload(preloadFile),
        art: readArt,
    },
});
const pets = {
    post: (target, message) => 'host' in target ? target.transport.post(target, message) : target.transport.post(target, message),
    broadcast: (message) => {
        bridge.broadcast(message);
        panel?.broadcast(message);
    },
};
// After an update she restarts as the new version, and says so once she is back.
const updatedFile = join(dataDir, 'updated.json');
// The file is removed once she has said so, not at startup: she may restart again before any
// window is open to show it.
let justUpdated = readPendingUpdate(updatedFile);
const updater = new Updater({
    root: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
    installedRoot: join(geminiDir, 'config', 'plugins', 'agy-hakimipara'),
    dataDir,
    log,
    autoInstall: () => settings.value.autoInstallUpdates,
    onChange: (update) => pets.broadcast({ t: 'update', update }),
    onInstalled: (state) => {
        log(`updated to ${state.latestVersion || state.currentSha.slice(0, 7)}`);
        try {
            writeFileSync(updatedFile, JSON.stringify({ version: state.latestVersion || '', at: Date.now() }));
        }
        catch {
            /* Only the hello is lost. */
            traceFallback('sidecars.pet.main:write:onInstalled.writeFileSync');
        }
        pets.broadcast({ t: 'react', state: 'happy', gesture: 'hop', burst: 'sparkles' });
        // The host's restart_policy: always brings her back with the new modules and renderer.
        setTimeout(shutdown, 1500);
    },
});
// A check started in the meantime knows better than this first look at the checkout.
updater.local().then((local) => {
    if (updater.state.phase === 'idle')
        updater.publish(local);
});
const desktop = new DesktopPet({
    runtimeDir: desktopRuntimeDir,
    legacyRuntimeDir: legacyDesktopRuntimeDir,
    dataDir,
    scriptPath: DESKTOP_SCRIPT,
    log,
    getSettings: () => settings.value,
    onChange: placeHer,
});
const chat = new Chat({
    ls,
    models,
    log,
    cooldowns,
    getSettings: () => settings.value,
    getLanguage: language,
    getFacts: chatFacts,
    getPersona: () => readLocalBridgePersona(bridgeStateDirs),
    getExtraFacts: (lang, query) => recallPetBridgeContext({ bridgeStateDirs, query, language: lang }),
    onTurn: (turn) => recordPetTurnToCatMemory({ bridgeStateDirs, ...turn }),
    tmpDir: join(dataDir, 'tmp'),
    onChange: (state) => pets.broadcast({ t: 'chat', chat: state }),
    // A headless agy look would show up as a conversation of its own; she is not watching herself.
    onLook: (looking, conversationId) => monitor.ignoreNew(looking, conversationId ?? undefined),
});
const brain = new Brain({
    ls,
    budget,
    models,
    log,
    cooldowns,
    getSettings: () => settings.value,
    getLanguage: language,
    getPresence: () => presence,
    getPersona: () => chat.bridgePersona || readLocalBridgePersona(bridgeStateDirs),
    // Comments are paid for by their own models, not by the one selected for the agent: she stops
    // only once every model she may use is low.
    getQuotaLevel: () => {
        const levels = settings.value.ai.models
            .map((name) => levelForModel(allBuckets, models.resolve(name)?.label || name))
            .filter((level) => level != null);
        return levels.length ? Math.max(...levels) : null;
    },
    say: (result, trigger) => {
        pets.broadcast({ t: 'say', text: result.text, mood: result.mood, ai: result.ai, force: trigger === 'greet' });
        if (process.env.HAGEMI_DEBUG)
            log(`${trigger}${result.ai ? ' (ai)' : ''}: ${result.text}`);
    },
});
// Her status panel: quota, then the chat in view, then the agents and her own AI tally.
function hudRows() {
    const strings = ui(), lang = language();
    const rows = [
        ...quotaRows(quota.buckets, strings, lang),
        ...sessionRows(chatStats, facts.focus ?? null, strings, lang),
    ];
    if (rows.length)
        rows.push({ kind: 'rule' });
    rows.push({ label: strings.hud_agents, value: agentsValue(facts, strings, lang) });
    const usage = budget.usage;
    if (settings.value.ai.enabled)
        rows.push({
            label: strings.hud_comments,
            value: `${usage.calls}/${settings.value.ai.maxPerDay} · ~${usage.tokens}`,
        });
    if (!facts.connected) {
        const status = ls.status(false);
        const hint = status === 'awaiting_host'
            ? (lang === 'zhs' ? '等待宿主授权，可从宿主重新打开' : 'Awaiting authorization · reopen from host')
            : status === 'invalid_host'
                ? (lang === 'zhs' ? '宿主配置无效' : 'Invalid host configuration')
                : (lang === 'zhs' ? '正在重连' : 'Reconnecting');
        rows.push({ label: 'Antigravity', value: strings.hud_unavailable + ' · ' + hint });
    }
    return rows;
}
function publishFacts(force = false) {
    // She naps when neither the agents nor you have done anything for a while.
    // In the side pane she cannot see you type elsewhere, so only the agents' quiet counts there.
    const idleMs = Math.min(facts.idleMs || 0, presence.visible && presence.idleMs != null ? presence.idleMs : Infinity);
    const state = chooseState({ ...facts, idleMs }, quota, { resetSoon: isResetSoon(quota, quotaOptions()) });
    if (lastState === 'sleeping' && state !== 'sleeping')
        moment('wake');
    lastState = state;
    const message = {
        t: 'facts',
        state,
        quota: quota.mood === 'empty' ? 'critical' : quota.mood,
        late: isLate(new Date()),
        subagents: facts.subagents,
        stashLevel: quota.level,
        stashLabel: quota.level == null ? '' : `${Math.round(quota.level * 100)}%`,
        hud: hudRows(),
    };
    const json = JSON.stringify(message);
    if (process.env.HAGEMI_DEBUG && state !== lastLoggedState) {
        lastLoggedState = state;
        log(`state: ${state} (running ${facts.running}, subagents ${facts.subagents}, tool ${facts.lastTool || '-'}, category ${facts.category || '-'})`);
    }
    if (force || json !== lastFactsJson) {
        lastFactsJson = json;
        pets.broadcast(message);
    }
    else
        pets.broadcast({ t: 'heartbeat' });
}
function act(trigger) {
    const reaction = REACTIONS[trigger]?.react;
    if (reaction)
        pets.broadcast({ t: 'react', ...reaction });
}
function context(extra = {}) {
    return {
        running: facts.running,
        subagents: facts.subagents,
        lastTool: facts.lastTool,
        toolCount: facts.toolCount,
        title: facts.title,
        userText: facts.userText,
        agentText: facts.agentText,
        quotaPercent: quota.level == null ? null : Math.round(quota.level * 100),
        model: selectedModel?.label,
        ...extra,
    };
}
// Say and act together: the reaction plays even when she stays quiet.
function moment(trigger, extra = {}, options = {}) {
    act(trigger);
    brain
        .consider(trigger, context(extra), options)
        .catch((error) => log(`remark failed: ${error.message}`));
}
function onEvent(event) {
    if (process.env.HAGEMI_DEBUG)
        log(`event: ${event.type}${event.name ? ` ${event.name}` : ''}${event.termination ? ` ${event.termination}` : ''}${event.isSubagent ? ' (subagent)' : ''}`);
    switch (event.type) {
        case 'turn_start':
            if (!activeSince)
                activeSince = Date.now();
            lastToolAt = Date.now();
            // A /compact is reported before its turn starts; she stays on the suitcase.
            if (Date.now() < compactingUntil)
                break;
            moment('turn_start');
            break;
        case 'turn_end': {
            // A turn that only compacted has nothing to celebrate, and "all done" would stomp the suitcase.
            if (event.compactedOnly || Date.now() < compactingUntil)
                break;
            const trigger = classifyTurnEnd(event);
            moment(trigger, {
                title: event.title,
                toolCount: event.toolCount,
                durationMin: Math.round((event.durationMs || 0) / MINUTE),
                userText: event.userText,
                agentText: event.agentText,
                vars: { count: event.toolCount || 0 },
            });
            break;
        }
        case 'tool':
            lastToolAt = Date.now();
            if (event.category === 'drawing')
                moment('drawing');
            break;
        case 'step_error':
            moment('step_error');
            break;
        case 'compact':
            compactingUntil = Date.now() + (REACTIONS.compact.react.ms || 5500);
            moment('compact');
            break;
        case 'context_big':
            moment('context_big', { title: event.title });
            break;
        case 'subagent_start': {
            const count = facts.subagents + 1;
            moment(count >= 3 ? 'subagent_many' : 'subagent_start', { vars: { count } });
            break;
        }
        case 'subagent_done':
            if (facts.subagents <= 1)
                moment('subagent_done');
            break;
        default:
            break;
    }
}
let previousRunning = 0, previousWaiting = false;
const monitor = new Monitor({
    ls,
    onEvent,
    log,
    getIgnoredIds: () => readBridgeConversationIds(bridgeStateDirs),
    getContextLevel: () => settings.value.ai.contextLevel,
    onFacts(next) {
        const now = Date.now();
        facts = { ...next, quietMs: lastToolAt ? now - lastToolAt : 0 };
        if (next.waiting && !previousWaiting)
            moment('waiting');
        previousWaiting = next.waiting;
        if (next.running === 2 && previousRunning < 2)
            moment('busy');
        if (next.running >= 3 && previousRunning < 3)
            moment('swamped', { vars: { count: next.running } });
        previousRunning = next.running;
        if (next.running || next.subagents)
            activeSince ||= now;
        else if (next.idleMs > 10 * MINUTE)
            activeSince = null;
        if (next.longestRunMs > 12 * MINUTE && !monitor.longRunWarned) {
            monitor.longRunWarned = true;
            moment('long_run', { durationMin: Math.round(next.longestRunMs / MINUTE) });
        }
        if (!next.running)
            monitor.longRunWarned = false;
        publishFacts();
        refreshStats(next.focus);
    },
});
// Speed, first-token time and context for the chat in view. Only new model calls are fetched.
async function refreshStats(focus) {
    try {
        if (dormant || stopping)
            return;
        const current = petPollScope.begin('stats');
        const incoming = await stats.refresh(focus);
        if (!current())
            return;
        const changed = JSON.stringify(chatStats) !== JSON.stringify(incoming);
        chatStats = incoming;
        if (changed)
            publishFacts();
    }
    catch (error) {
        if (process.env.HAGEMI_DEBUG)
            log(`stats: ${error.message}`);
    }
}
monitor.onError = (error) => {
    if (facts.connected)
        log(`monitor: ${error.message}`);
    if (dormant || stopping)
        return;
    facts = { ...facts, connected: false };
    publishFacts();
};
// For an embedding host only. No endpoint or authorization material traverses the renderer.
export function attachPetHost(host) {
    if (stopping)
        return;
    petPollScope.invalidate();
    monitor.resetHost();
    ls.attach(host);
    monitor.longRunWarned = previousWaiting = false;
    previousRunning = lastToolAt = compactingUntil = 0;
    activeSince = selectedModel = chatStats = null;
    models.configs = [];
    cooldowns.clear();
    stats = new SessionStats({ ls });
    allBuckets = [];
    quota = summarize([], '');
    facts = idleFacts();
    if (dormant)
        return;
    publishFacts(true);
    if (!host)
        return;
    monitor.start();
    void pollQuota();
}
async function pollQuota() {
    if (dormant || stopping)
        return;
    const current = petPollScope.begin('quota');
    try {
        const response = await ls.call('RetrieveUserQuotaSummary');
        if (!current())
            return;
        const now = Date.now();
        allBuckets = parseQuota(response, now);
        const next = summarize(allBuckets, selectedModel?.label || 'gemini', quotaOptions(), now);
        for (const event of quotaEvents(quota, next, quotaOptions())) {
            if (event.type === 'quota_ok')
                continue;
            moment(event.type, {
                vars: {
                    left: event.type === 'reset_soon'
                        ? formatDuration(event.resetInMs ?? null, language())
                        : `${Math.round(event.level * 100)}%`,
                },
            });
        }
        quota = next;
        publishFacts();
    }
    catch (error) {
        log(`quota: ${error.message}`);
    }
}
// Which model the user has picked: she has opinions about the competition.
async function pollModel() {
    if (dormant || stopping)
        return;
    const current = petPollScope.begin('model');
    try {
        const state = await readFile(join(appDataDir, 'antigravity_state.pbtxt'), 'utf8');
        const id = state.match(/last_selected_agent_model:\s*(\S+)/)?.[1];
        if (!id || !current())
            return;
        await models.refresh();
        if (!current())
            return;
        const label = models.labelOf(id);
        if (!label)
            return;
        const next = { id, label, family: modelFamily(label) };
        const previous = selectedModel;
        selectedModel = next;
        if (previous && previous.id !== next.id) {
            if (next.family === 'claude' || next.family === 'gpt')
                moment(`model_rival_${next.family}`);
            else if (next.family === 'gemini' && previous.family !== 'gemini')
                moment('model_back');
        }
    }
    catch {
        /* The state file format is the app's own; she just goes without opinions. */
        traceFallback('sidecars.pet.main:lookup:pollModel.readFile');
    }
}
function greet() {
    const now = new Date();
    const fest = festival(now);
    const scene = fest || `greet_${timeOfDay(now)}`;
    pets.broadcast({ t: 'react', state: scene, ms: 4200, gesture: 'hop', burst: 'sparkles' });
    brain.consider('greet', {}, { line: scene }).catch(() => traceFallback('pet.main:interact:greet'));
    if (justUpdated?.version && Date.now() - (Number(justUpdated.at) || 0) < 10 * MINUTE) {
        const version = String(justUpdated.version).slice(0, 32);
        setTimeout(() => pets.broadcast({ t: 'say', text: fill(ui().update_done, { version }), mood: 'smug', force: true }), 5200);
    }
    if (justUpdated) {
        try {
            unlinkSync(updatedFile);
        }
        catch {
            traceFallback('sidecars.pet.main:cleanup:greet.unlinkSync');
        }
    }
    justUpdated = null;
}
function ambient() {
    if (dormant)
        return;
    for (const trigger of ambientTriggers({
        now: Date.now(),
        active: facts.running > 0,
        activeSinceMs: activeSince ? Date.now() - activeSince : 0,
        lastRemarkAgoMs: Date.now() - brain.lastBubbleAt,
        idleMs: Math.min(facts.idleMs || 0, presence.idleMs ?? Infinity),
    })) {
        moment(trigger, { vars: { name: `${new Date().getHours()}:00` } });
        break;
    }
}
// One of her is plenty: while she floats elsewhere, the side pane keeps a little card instead.
const desktopClients = () => panel ? [...panel.clients.values()].filter((client) => client.host === 'desktop' && client.ready) : [];
const floatingWhere = () => desktop.connected && desktopClients().length ? 'desktop' : floatingWindows ? 'window' : null;
function sendAway(client) {
    const strings = ui(), where = floatingWhere();
    client.ready = false;
    client.away = true;
    const card = where === 'desktop'
        ? {
            title: strings.pane_desktop_title,
            text: strings.pane_desktop_text,
            actions: [
                { action: 'chat', label: strings.pane_chat },
                { action: 'settings', label: strings.pane_settings },
                { action: 'pause', label: strings.pane_back, quiet: true },
            ],
        }
        : null;
    pets.post(client, { t: 'elsewhere', where, text: strings.panel_elsewhere, card });
}
function refreshPanes() {
    if (!panel)
        return;
    const where = floatingWhere();
    for (const client of panel.clients.values()) {
        if (client.host === 'desktop')
            continue;
        if (where && client.ready)
            sendAway(client);
        else if (where && client.away)
            sendAway(client);
        else if (!where && client.away) {
            client.away = false;
            panel.remount(client);
        }
    }
}
function onWindows(count) {
    floatingWindows = count;
    if (!panel)
        return;
    log(count
        ? `floating over ${count} window${count > 1 ? 's' : ''}`
        : panel.count
            ? 'back in the side pane'
            : 'waiting in the side pane');
    refreshPanes();
}
function sidecarStatus() {
    return {
        pid: process.pid,
        version: SIDECAR_PKG_VERSION,
        port: boundPanelPort,
        dormant,
        masterEnabled: !dormant,
        where: dormant ? 'dormant' : floatingWhere() || 'pane',
        state: dormant ? 'dormant' : lastState || 'idle',
        desktop: desktop.status(),
        facts: {
            running: facts.running,
            subagents: facts.subagents,
            connected: facts.connected,
            hostStatus: ls.status(facts.connected),
        },
    };
}
function syncSidecarManifest() {
    if (!boundPanelPort)
        return;
    writePetSidecarManifest(manifestDirs, {
        ...sidecarStatus(),
        token: panelToken,
        settings: {
            masterEnabled: !dormant,
            size: settings.value.size,
            language: settings.value.language,
            muted: settings.value.muted,
            hidden: settings.value.hidden,
            desktopFloat: settings.value.desktopFloat,
            chattiness: settings.value.chattiness,
        },
        quota: {
            level: quota.level,
            mood: quota.mood,
        },
    });
}
// Where she should be, after the settings, the desktop runtime or its window changed.
let lastWhere = null;
function placeHer() {
    // The desktop window, once set up and wanted, replaces floating over the app window.
    bridge.setPaused(desktop.wanted && !!desktop.executable());
    if (!desktop.child && panel)
        for (const client of desktopClients())
            panel.drop(client);
    const where = floatingWhere();
    if (where !== lastWhere) {
        lastWhere = where;
        refreshPanes();
    }
    pets.broadcast({ t: 'desktop', desktop: desktop.status() });
    syncSidecarManifest();
}
// A pause waits for her goodbye wave; a resume in that moment takes the goodbye back.
let pauseTimer = null, waved = [];
function desktopAction(action, options = {}) {
    switch (action) {
        case 'chat':
        case 'settings':
            for (const client of desktopClients())
                pets.post(client, { t: 'command', name: action });
            break;
        case 'pause':
            // She waves goodbye before her window closes.
            settings.patch({ desktopFloat: false });
            pets.broadcast({ t: 'settings', settings: settings.value, ui: ui() });
            clearTimeout(pauseTimer ?? undefined);
            waved = desktopClients();
            for (const client of waved)
                pets.post(client, { t: 'bye' });
            // Nobody to wave: close at once.
            pauseTimer = setTimeout(() => {
                pauseTimer = null;
                waved = [];
                desktop.sync();
                placeHer();
            }, waved.length ? 1300 : 0);
            break;
        case 'resume':
            if (pauseTimer) {
                // Her window is still open but she has started to leave it: load her in it again.
                clearTimeout(pauseTimer ?? undefined);
                pauseTimer = null;
                for (const client of waved)
                    panel?.remount(client);
                waved = [];
            }
            settings.patch({ desktopFloat: true });
            pets.broadcast({ t: 'settings', settings: settings.value, ui: ui() });
            desktop.retry();
            placeHer();
            break;
        case 'setup':
            if (!settings.value.desktopFloat) {
                settings.patch({ desktopFloat: true });
                pets.broadcast({ t: 'settings', settings: settings.value, ui: ui() });
            }
            desktop.setup(options.mirror === undefined ? {} : { mirror: options.mirror });
            break;
        default:
            break;
    }
}
async function applyMasterEnabled(nextEnabled, { resumeDesktop = false } = {}) {
    const want = Boolean(nextEnabled);
    settings.patch({
        masterEnabled: want,
        ...(want && resumeDesktop ? { desktopFloat: true } : {}),
    });
    if (!want) {
        dormant = true;
        petPollScope.invalidate();
        clearTimeout(pauseTimer ?? undefined);
        pauseTimer = null;
        waved = [];
        monitor.stop();
        await Promise.all([bridge.stop(), desktop.stop()]);
        pets.broadcast({ t: 'dormant', dormant: true, settings: settings.value });
        syncSidecarManifest();
        return;
    }
    const wasDormant = dormant;
    dormant = false;
    if (wasDormant) {
        monitor.start();
        bridge.start();
        pollModel().then(pollQuota);
    }
    desktop.retry();
    desktop.sync();
    placeHer();
    pets.broadcast({ t: 'dormant', dormant: false, settings: settings.value });
    pets.broadcast({ t: 'settings', settings: settings.value, ui: ui() });
    syncSidecarManifest();
}
async function handleAdminRequest(reqObj = {}) {
    const action = String(reqObj.action || 'status').trim();
    if (action === 'status') {
        const status = sidecarStatus();
        return {
            ok: true,
            ...status,
            settings: settings.value,
            update: updater.state,
            chat: chat.state(),
            quota: { level: quota.level, mood: quota.mood, resetInMs: quota.resetInMs },
            facts: { ...status.facts, lastTool: facts.lastTool || '' },
            hud: hudRows(),
        };
    }
    if (action === 'set_master_enabled') {
        await applyMasterEnabled(reqObj.enabled !== false, { resumeDesktop: Boolean(reqObj.resumeDesktop) });
        return { ok: true, dormant, masterEnabled: !dormant, desktop: desktop.status(), settings: settings.value };
    }
    if (action === 'check_upstream_update') {
        const update = await updater.check();
        return { ok: true, update };
    }
    if (action === 'install_upstream_update') {
        const update = await updater.install();
        return { ok: update.phase !== 'error', update };
    }
    if (dormant && action !== 'shutdown') {
        return { ok: false, dormant: true, error: '桌宠总开关当前已关闭，处于休眠状态' };
    }
    if (['setup', 'resume', 'pause', 'chat', 'settings'].includes(action)) {
        desktopAction(action, { mirror: typeof reqObj.mirror === 'string' ? reqObj.mirror.trim() : undefined });
        return { ok: true, action, desktop: desktop.status(), settings: settings.value };
    }
    if (action === 'patch_settings' && reqObj.patch && typeof reqObj.patch === 'object') {
        const { desktopFloat, ...rest } = reqObj.patch;
        changeSettings(rest);
        pets.broadcast({ t: 'settings', settings: settings.value, ui: ui() });
        if (typeof desktopFloat === 'boolean' && desktopFloat !== settings.value.desktopFloat) {
            desktopAction(desktopFloat ? 'resume' : 'pause');
        }
        syncSidecarManifest();
        return { ok: true, settings: settings.value, desktop: desktop.status() };
    }
    if (action === 'say' && typeof reqObj.text === 'string' && reqObj.text.trim()) {
        pets.broadcast({
            t: 'say',
            text: reqObj.text.trim().slice(0, 220),
            mood: reqObj.mood || 'happy',
            ai: false,
            force: Boolean(reqObj.force),
        });
        return { ok: true };
    }
    if (action === 'compact_demo') {
        compactingUntil = Date.now() + (REACTIONS.compact.react.ms || 5500);
        moment('compact');
        return { ok: true };
    }
    if (action === 'chat_send') {
        const msg = await chat.send({ text: reqObj.text || '', image: reqObj.image || null });
        return { ok: true, reply: msg, chat: chat.state() };
    }
    if (action === 'shutdown') {
        setTimeout(shutdown, 40);
        return { ok: true, shuttingDown: true };
    }
    if (action === 'chat_clear') {
        chat.clear();
        return { ok: true, chat: chat.state() };
    }
    return { ok: false, error: `unknown action: ${action}` };
}
function chatFacts(lang) {
    return buildChatFacts(lang, facts, quota, selectedModel, settings.value.ai.contextLevel);
}
async function chatTurn(message, from) {
    let image = typeof message.image === 'string' ? message.image : null;
    // Over the app window the sidecar takes the picture itself; her page has hidden her for it.
    if (message.look && !image && !('host' in from) && from.transport === bridge) {
        try {
            image = await bridge.capture(from);
        }
        catch (error) {
            log(`capture: ${error.message}`);
        }
        pets.post(from, { t: 'captured' });
    }
    if (message.look && !image) {
        chat.note('chat_error_capture');
        if (!String(message.text || '').trim())
            return;
    }
    await chat.send({ text: message.text ?? '', image });
}
let greeted = false;
function onPetMessage(message, from) {
    switch (message.type) {
        case 'ready':
            if ('host' in from && from.transport === panel) {
                if (from.host === 'desktop') {
                    desktop.connected = true;
                    placeHer();
                }
                else if (floatingWhere()) {
                    sendAway(from);
                    break;
                }
            }
            pets.post(from, { t: 'hello', settings: settings.value, ui: ui() });
            pets.post(from, { t: 'update', update: updater.state });
            pets.post(from, { t: 'desktop', desktop: desktop.status() });
            pets.post(from, { t: 'chat', chat: chat.state() });
            lastFactsJson = '';
            publishFacts(true);
            sendModelChoices(from);
            if (!greeted) {
                greeted = true;
                setTimeout(greet, 900);
            }
            break;
        case 'chat_send':
            chatTurn(message, from).catch((error) => log(`chat: ${error.message}`));
            break;
        case 'chat_clear':
            chat.clear();
            break;
        case 'chat_model': {
            // Picked in the chat window: it goes to the top of the list and answers from the next turn.
            const label = String(message.model || '')
                .trim()
                .slice(0, 80);
            if (label)
                changeSettings({ ai: { models: promote(settings.value.ai.models, label) } });
            break;
        }
        case 'desktop':
            desktopAction(String(message.action));
            break;
        case 'panelOpened':
            pets.post(from, { t: 'update', update: updater.state });
            break;
        case 'update_check':
            updater.check();
            break;
        case 'update_install':
            updater.install();
            break;
        case 'art':
            pets.post(from, { t: 'art', name: message.name, data: readArt(message.name) });
            break;
        case 'settings': {
            // The desktop window is switched on and off through desktopAction, so it can wave goodbye.
            const { desktopFloat, ...change } = message.patch || {};
            changeSettings(change);
            if (typeof desktopFloat === 'boolean' && desktopFloat !== settings.value.desktopFloat)
                desktopAction(desktopFloat ? 'resume' : 'pause');
            break;
        }
        case 'presence':
            presence = {
                visible: !!message.visible,
                focused: !!message.focused,
                idleMs: message.idleMs == null ? null : Number(message.idleMs) || 0,
            };
            if (message.language)
                appLanguage = message.language;
            break;
        case 'remount':
            if ('host' in from)
                from.transport.remount(from);
            else
                from.transport.remount(from);
            break;
        case 'talk':
            brain.consider('talk', context(), { force: true, line: 'talk_offline' }).catch(() => traceFallback('pet.main:interact:talk'));
            break;
        case 'touch': {
            const known = ['poke', 'pet', 'coax', 'annoyed', 'puffed', 'redhot', 'sulk', 'shaken', 'grab'];
            if (message.kind && known.includes(message.kind))
                brain.consider(message.kind, {}).catch(() => traceFallback('pet.main:interact:gesture'));
            break;
        }
        case 'error':
            log(`pet error: ${String(message.message).slice(0, 400)}`);
            break;
        default:
            break;
    }
}
// Every window hears about a new language or model list: the pane and the desktop window each
// have their own settings form and chat header.
function changeSettings(change) {
    const before = settings.value;
    settings.patch(change);
    const after = settings.value;
    const modelsChanged = JSON.stringify(before.ai.models) !== JSON.stringify(after.ai.models) ||
        before.ai.fallbackToOthers !== after.ai.fallbackToOthers;
    if (after.language !== before.language || modelsChanged)
        pets.broadcast({ t: 'settings', settings: after, ui: ui() });
    if (modelsChanged)
        pets.broadcast({ t: 'chat', chat: chat.state() });
    publishFacts();
    syncSidecarManifest();
}
async function sendModelChoices(target) {
    try {
        const configs = await models.refresh();
        pets.post(target, { t: 'models', models: configs.map((c) => c.label), usage: budget.usage });
    }
    catch {
        /* The picker falls back to a free-text field. */
        traceFallback('sidecars.pet.main:fallback:sendModelChoices.refresh');
    }
}
const manifest = join(dirname(fileURLToPath(import.meta.url)), 'sidecar.json');
const stopPolling = schedulePetTasks({
    pollQuota,
    pollModel,
    ambient,
    updateIntervalMs: UPDATE_INTERVAL_MS,
    update() {
        if (!dormant && settings.value.autoCheckUpdates)
            updater.check({ auto: true });
    },
    syncMaster() {
        const bridgeMaster = readBridgePetMasterEnabled(bridgeStateDirs);
        if (typeof bridgeMaster === 'boolean' && bridgeMaster !== !dormant) {
            applyMasterEnabled(bridgeMaster).catch(error => log('master sync: ' + String(error)));
            return;
        }
        if (dormant) {
            syncSidecarManifest();
            return;
        }
        const before = desktop.status().installed;
        desktop.sync();
        if (desktop.status().installed !== before)
            placeHer();
        else
            syncSidecarManifest();
    },
    checkInstalled() {
        if (existsSync(manifest))
            return;
        log('plugin files removed, leaving');
        shutdown();
    },
});
if (!dormant) {
    pollModel().then(pollQuota);
    monitor.start();
    bridge.start();
}
panel
    ?.start()
    .then((port) => {
    boundPanelPort = port;
    log(`side pane on 127.0.0.1:${port}${dormant ? ' (dormant: master switch off)' : ''}`);
    // The desktop window reaches her through the same loopback server and token.
    desktop.port = port;
    desktop.token = panelToken;
    if (!dormant) {
        desktop.sync();
        placeHer();
    }
    else {
        syncSidecarManifest();
    }
})
    .catch((error) => log(`side pane unavailable: ${error.message}`));
log(`started${dormant ? ' (dormant)' : ''}, data in ${dataDir}`);
async function shutdown() {
    if (stopping)
        return;
    stopping = true;
    petPollScope.invalidate();
    stopPolling();
    clearPetSidecarManifest(manifestDirs, process.pid);
    monitor.stop();
    const force = setTimeout(() => process.exit(0), 2500);
    force.unref?.();
    try {
        await stopPetServices([bridge, desktop], panel);
        process.exit(0);
    }
    catch (error) {
        log('pet shutdown: ' + String(error));
        process.exit(1);
    }
}
for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, shutdown);
