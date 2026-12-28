// Pure logic for sidebar module grouping, max-5 capsule folding, drag reordering, and drawer mode.
// Designed to run both in browser classic <script defer> (attaching to globalThis.SidebarNavLogic)
// and in Node.js unit tests via vm / import.
{
    const MAX_VISIBLE_CAPSULES = 5;
    const SIDEBAR_MODULES = [
        { id: 'daily', label: '日常工作台' },
        { id: 'behavior', label: '聊天行为' },
        { id: 'channels', label: '接入与频道' },
        { id: 'ops', label: '管理与运维' },
        { id: 'installed', label: '已安装插件' },
    ];
    const DEFAULT_VIEW_TO_MODULE = {
        overview: 'daily',
        live: 'daily',
        persona: 'daily',
        memory: 'daily',
        'social-v2': 'behavior',
        slang: 'behavior',
        onboarding: 'channels',
        sessions: 'channels',
        access: 'channels',
        wechat: 'channels',
        telegram: 'channels',
        discord: 'channels',
        bilibili: 'channels',
        douyin: 'channels',
        ncm: 'channels',
        usage: 'ops',
        operations: 'ops',
        market: 'ops',
        reference: 'ops',
    };
    const normalizeSidebarMode = function (mode) {
        return mode === 'drawer' ? 'drawer' : 'list';
    };
    const normalizeModuleId = function (moduleId) {
        for (var i = 0; i < SIDEBAR_MODULES.length; i++) {
            if (SIDEBAR_MODULES[i].id === moduleId)
                return moduleId;
        }
        return SIDEBAR_MODULES[0].id;
    };
    /**
     * Merge a saved capsule order with currently existing capsule IDs in a module.
     * Preserves saved ordering for known IDs, drops removed IDs, and appends newly added (plugin) IDs.
     */
    const applyModuleOrder = function (currentIds, savedIds) {
        var list = Array.isArray(currentIds) ? currentIds.filter(Boolean) : [];
        var seen = new Set();
        var uniqueCurrent = [];
        for (var i = 0; i < list.length; i++) {
            var id = String(list[i]);
            if (!seen.has(id)) {
                seen.add(id);
                uniqueCurrent.push(id);
            }
        }
        if (!Array.isArray(savedIds) || savedIds.length === 0) {
            return uniqueCurrent;
        }
        var currentSet = new Set(uniqueCurrent);
        var ordered = [];
        var placed = new Set();
        for (var j = 0; j < savedIds.length; j++) {
            var sid = String(savedIds[j] || '');
            if (currentSet.has(sid) && !placed.has(sid)) {
                ordered.push(sid);
                placed.add(sid);
            }
        }
        for (var k = 0; k < uniqueCurrent.length; k++) {
            var cid = uniqueCurrent[k];
            if (!placed.has(cid)) {
                ordered.push(cid);
                placed.add(cid);
            }
        }
        return ordered;
    };
    /**
     * Reorder a single item within a list from its current position to targetIndex.
     */
    const reorderItemInList = function (ids, movedId, targetIndex) {
        var list = Array.isArray(ids) ? ids.slice() : [];
        var fromIndex = list.indexOf(movedId);
        if (fromIndex < 0)
            return list;
        var clamped = Math.max(0, Math.min(list.length - 1, Math.trunc(Number(targetIndex) || 0)));
        if (fromIndex === clamped)
            return list;
        list.splice(fromIndex, 1);
        list.splice(clamped, 0, movedId);
        return list;
    };
    /**
     * Determine visible and collapsed capsules for a module.
     * - In 'drawer' mode, all enabled capsules are shown (no 5-item cap).
     * - In 'list' mode, up to maxVisible (default 5) capsules are shown unless expanded.
     *   If activeId is beyond the fold while collapsed, we either expand or include it cleanly.
     */
    const computeModuleVisibility = function (visibleIds, options) {
        var opts = options || {};
        var ids = Array.isArray(visibleIds) ? visibleIds.slice() : [];
        var mode = normalizeSidebarMode(opts.mode);
        var maxVisible = Number.isFinite(Number(opts.maxVisible)) && Number(opts.maxVisible) > 0
            ? Math.trunc(Number(opts.maxVisible))
            : MAX_VISIBLE_CAPSULES;
        var expanded = Boolean(opts.expanded);
        var activeId = opts.activeId ? String(opts.activeId) : '';
        if (mode === 'drawer' || ids.length <= maxVisible) {
            return {
                shownIds: ids,
                hiddenIds: [],
                hasOverflow: false,
                hiddenCount: 0,
                isExpanded: expanded,
                autoExpandedForActive: false,
            };
        }
        var activeIndex = activeId ? ids.indexOf(activeId) : -1;
        var effectiveExpanded = expanded || activeIndex >= maxVisible;
        if (effectiveExpanded) {
            return {
                shownIds: ids,
                hiddenIds: [],
                hasOverflow: true,
                hiddenCount: 0,
                isExpanded: true,
                autoExpandedForActive: !expanded && activeIndex >= maxVisible,
            };
        }
        return {
            shownIds: ids.slice(0, maxVisible),
            hiddenIds: ids.slice(maxVisible),
            hasOverflow: true,
            hiddenCount: ids.length - maxVisible,
            isExpanded: false,
            autoExpandedForActive: false,
        };
    };
    /**
     * Resolve which module owns a view ID (supports custom dynamic mappings for plugin capsules).
     */
    const resolveDrawerModuleForView = function (viewId, dynamicViewMap) {
        var key = String(viewId || '').trim();
        if (!key)
            return SIDEBAR_MODULES[0].id;
        if (dynamicViewMap && typeof dynamicViewMap === 'object' && dynamicViewMap[key]) {
            return normalizeModuleId(dynamicViewMap[key]);
        }
        if (DEFAULT_VIEW_TO_MODULE[key]) {
            return DEFAULT_VIEW_TO_MODULE[key];
        }
        return SIDEBAR_MODULES[0].id;
    };
    /**
     * Partition installed extensions into per-module visible capsules and a separate hidden/disabled list.
     * Unknown module IDs default to 'ops' (管理与运维).
     */
    const partitionPluginCapsules = function (plugins, hiddenIds) {
        var visibleByModule = {
            daily: [],
            behavior: [],
            channels: [],
            ops: [],
            installed: [],
        };
        var hiddenList = [];
        var list = Array.isArray(plugins) ? plugins : [];
        var hiddenSet = hiddenIds instanceof Set
            ? hiddenIds
            : new Set(Array.isArray(hiddenIds)
                ? hiddenIds
                    .map(function (x) {
                    return String(x || '').trim();
                })
                    .filter(Boolean)
                : []);
        for (var i = 0; i < list.length; i++) {
            var p = list[i];
            if (!p || typeof p !== 'object')
                continue;
            var pid = String(p.id || '').trim();
            if (!pid)
                continue;
            var rawMod = String(p.module || 'ops')
                .trim()
                .toLowerCase();
            var modId = rawMod === 'daily' || rawMod === 'behavior' || rawMod === 'channels' || rawMod === 'ops' ? rawMod : 'ops';
            // Store placement is a navigation concern only. Keep the manifest module unchanged.
            if (p.source === 'market')
                modId = 'installed';
            var isHidden = p.enabled === false || p.loadFailed === true || hiddenSet.has(pid);
            var normalized = Object.assign({}, p, {
                id: pid,
                module: modId,
                capsuleViewId: 'ext:' + pid,
                hiddenReason: p.loadFailed === true ? 'failed' : p.enabled === false ? 'disabled' : hiddenSet.has(pid) ? 'hidden' : '',
            });
            if (isHidden) {
                hiddenList.push(normalized);
            }
            else {
                visibleByModule[modId].push(normalized);
            }
        }
        return { visibleByModule: visibleByModule, hiddenList: hiddenList };
    };
    /**
     * Compute visibility and fold state for the "已隐藏插件" section.
     * When hiddenCount <= 0, the section itself is not shown.
     */
    const computeHiddenSectionState = function (hiddenCount, collapsed, hasActiveHidden) {
        var count = Number.isFinite(Number(hiddenCount)) && Number(hiddenCount) > 0 ? Math.trunc(Number(hiddenCount)) : 0;
        if (count === 0) {
            return { showSection: false, isCollapsed: true, count: 0 };
        }
        return {
            showSection: true,
            isCollapsed: hasActiveHidden ? false : Boolean(collapsed),
            count: count,
        };
    };
    /**
     * Integrate a 1D damped harmonic spring toward target using semi-implicit Euler
     * with sub-stepping so animation remains smooth and unconditionally stable.
     */
    const stepSpring1D = function (value, velocity, target, dt, stiffness, damping) {
        var safeDt = Math.min(0.032, Math.max(0.001, Number(dt) || 0.016));
        var k = typeof stiffness === 'number' && Number.isFinite(stiffness) ? stiffness : 520;
        var c = typeof damping === 'number' && Number.isFinite(damping) ? damping : 38;
        var v = Number(value) || 0;
        var vel = Number(velocity) || 0;
        var tgt = Number(target) || 0;
        var subDt = safeDt * 0.5;
        for (var s = 0; s < 2; s++) {
            var force = -k * (v - tgt) - c * vel;
            vel += force * subDt;
            v += vel * subDt;
        }
        return { value: v, velocity: vel };
    };
    /**
     * Softly rubber-band horizontal pointer excursion within [-maxOffset, +maxOffset].
     */
    const computeRubberBandOffset = function (deltaX, maxOffset) {
        var limit = typeof maxOffset === 'number' && Number.isFinite(maxOffset) && maxOffset > 0 ? maxOffset : 7;
        var dx = Number(deltaX) || 0;
        if (Math.abs(dx) < 0.01)
            return 0;
        return Math.tanh(dx / (limit * 3.2)) * limit;
    };
    /**
     * Compute subtle tactile tilt angle (degrees) from vertical drag velocity (px/s).
     */
    const computeDragTiltDeg = function (velocityY, maxDeg) {
        var limit = typeof maxDeg === 'number' && Number.isFinite(maxDeg) && maxDeg > 0 ? maxDeg : 1.75;
        var vy = Number(velocityY) || 0;
        if (Math.abs(vy) < 8)
            return 0;
        return Math.tanh(vy / 720) * limit;
    };
    /**
     * Look up module metadata by ID (falling back to first module).
     */
    const getModuleMeta = function (moduleId) {
        var norm = normalizeModuleId(moduleId);
        for (var i = 0; i < SIDEBAR_MODULES.length; i++) {
            if (SIDEBAR_MODULES[i].id === norm)
                return SIDEBAR_MODULES[i];
        }
        return SIDEBAR_MODULES[0];
    };
    /**
     * Compute horizontal spatial direction (-1 left, 0 same, +1 right) when switching
     * between drawer tabs in display order.
     */
    const resolveDrawerSwitchDirection = function (prevModuleId, nextModuleId) {
        var prevNorm = normalizeModuleId(prevModuleId);
        var nextNorm = normalizeModuleId(nextModuleId);
        if (prevNorm === nextNorm)
            return 0;
        var prevIdx = -1;
        var nextIdx = -1;
        for (var i = 0; i < SIDEBAR_MODULES.length; i++) {
            if (SIDEBAR_MODULES[i].id === prevNorm)
                prevIdx = i;
            if (SIDEBAR_MODULES[i].id === nextNorm)
                nextIdx = i;
        }
        if (prevIdx < 0 || nextIdx < 0 || prevIdx === nextIdx)
            return 0;
        return nextIdx > prevIdx ? 1 : -1;
    };
    // Strictly monochrome Apple SF-style vector inner paths (zero colored bitmap emojis)
    const PLUGIN_ICON_PATHS = {
        music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        waveform: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4"/>',
        mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8.5 21h7"/>',
        phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.8 2.1Z"/>',
        sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
        clover: '<circle cx="9.2" cy="9.2" r="3.2"/><circle cx="14.8" cy="9.2" r="3.2"/><circle cx="9.2" cy="14.8" r="3.2"/><circle cx="14.8" cy="14.8" r="3.2"/><path d="M12 16.5V21"/>',
        heart: '<path d="M19.5 12.6 12 20l-7.5-7.4A4.9 4.9 0 0 1 12 6.3a4.9 4.9 0 0 1 7.5 6.3Z"/>',
        sprout: '<path d="M12 21v-9"/><path d="M12 12C12 7.5 15.5 5 20 5c0 4.5-2.5 8-8 7Z"/><path d="M12 14C12 10 8.8 7.5 4.5 7.5c0 4 2.3 6.8 7.5 6.5Z"/>',
        utensils: '<path d="M7 3v7a2.5 2.5 0 0 0 5 0V3M9.5 3v18M17 3v18M17 3c2.2 0 3.5 2.2 3.5 5.5S19.2 14 17 14"/>',
        gamepad: '<rect x="2.5" y="6.5" width="19" height="11" rx="4.5"/><path d="M7.5 10v4M5.5 12h4"/><circle cx="15.5" cy="10.8" r=".8" fill="currentColor"/><circle cx="17.8" cy="13.2" r=".8" fill="currentColor"/>',
        crosshair: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
        radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l5.8-5.8"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>',
        video: '<rect x="3" y="5" width="18" height="14" rx="2.6"/><path d="m10 9.2 5.2 2.8-5.2 2.8Z"/>',
        film: '<rect x="3" y="4" width="18" height="16" rx="2.2"/><path d="M7.5 4v16M16.5 4v16M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21"/>',
        book: '<path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16.5H7a2.5 2.5 0 0 0-2.5 2Z"/><path d="M4.5 19.5A2.5 2.5 0 0 1 7 17h12.5M9 7.5h6M9 11h4"/>',
        note: '<path d="M6 3.5h9l4 4v13H6Z"/><path d="M15 3.5v4h4M9 11.5h6M9 15.5h4"/>',
        folder: '<path d="M3 6.5A2 2 0 0 1 5 4.5h4.5l2 2.5H19a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="m9.5 13.5 2.5-2.5 2.5 2.5M12 11v5"/>',
        calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.4"/><path d="M8 3v4M16 3v4M3.5 10h17M8.5 14h2M13.5 14h2M8.5 17.2h2"/>',
        chart: '<path d="M4 20V11M10 20V5M16 20v-7M21 20H3"/>',
        gauge: '<path d="M4.5 17.5a8.5 8.5 0 1 1 15 0"/><path d="M12 14l4-4"/><circle cx="12" cy="14" r="1.5"/>',
        message: '<path d="M21 14.5a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/><path d="M8 9h8M8 12.5h5"/>',
        rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z"/><path d="m12 15-3-3a22 22 0 0 1 3.8-9.4A12.9 12.9 0 0 1 21 3a12.9 12.9 0 0 1-.4 8.2A22 22 0 0 1 12 15Z"/>',
        plug: '<path d="M9 3v5M15 3v5M6 8h12v3.5a6 6 0 0 1-12 0Z"/><path d="M12 17.5V21"/>',
        pulse: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>',
        crown: '<path d="M3.5 18.5h17l-1.5-10-4.5 4L12 6.5l-2.5 6-4.5-4Z"/>',
        ban: '<circle cx="12" cy="12" r="8.5"/><path d="m6.2 6.2 11.6 11.6"/>',
        eye: '<path d="M2.2 12S5.8 5.5 12 5.5 21.8 12 21.8 12 18.2 18.5 12 18.5 2.2 12 2.2 12Z"/><circle cx="12" cy="12" r="3"/>',
        clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3.2 1.9"/>',
        dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><circle cx="8.5" cy="8.5" r="1"/><circle cx="15.5" cy="8.5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="8.5" cy="15.5" r="1"/><circle cx="15.5" cy="15.5" r="1"/>',
        globe: '<circle cx="12" cy="12" r="8.8"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3.2a13.5 13.5 0 0 1 0 17.6M12 3.2a13.5 13.5 0 0 0 0 17.6"/>',
        shield: '<path d="M12 3l7.8 3v5.8c0 4.7-3.3 7.9-7.8 9-4.5-1.1-7.8-4.3-7.8-9V6z"/><path d="m9 12 2 2 4-4"/>',
        terminal: '<path d="M4 17l5.5-5L4 7"/><path d="M12.5 19H20"/>',
        puzzle: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M17 14v6M14 17h6"/>',
    };
    const KNOWN_PLUGIN_ICONS = {
        'anti-prompt-injector': 'shield',
        'bili-qq-parser': 'video',
        'cat-farm': 'sprout',
        'daily-luck': 'clover',
        'fluidsynth-composer': 'music',
        'game-watch': 'message',
        'group-ban': 'ban',
        'group-daily-analysis': 'chart',
        'group-duel': 'crosshair',
        'hakimi-autostart-launcher': 'rocket',
        'hakimi-heart': 'heart',
        'hakimi-qq-call': 'phone',
        'hakimi-scrapbook': 'book',
        'heybox-community': 'gamepad',
        'life-scheduler': 'calendar',
        'live-keyword-watch': 'eye',
        'media-parser': 'film',
        'napcat-assistant': 'plug',
        'ops-ping-doctor': 'terminal',
        'overview-quick-notes': 'puzzle',
        'owner-quiet': 'crown',
        'persona-fortune': 'sparkles',
        'qq-file-bridge': 'folder',
        'quota-sense': 'gauge',
        'sing-cover': 'mic',
        'steam-status-monitor': 'radar',
        'what-to-eat': 'utensils',
    };
    const EXPLICIT_ICON_ALIASES = {
        music: 'music',
        'music.note': 'music',
        audio: 'music',
        midi: 'music',
        waveform: 'waveform',
        'waveform.path': 'waveform',
        voice: 'waveform',
        sparkles: 'sparkles',
        sparkle: 'sparkles',
        'wand.and.stars': 'sparkles',
        star: 'sparkles',
        eye: 'eye',
        'eye.fill': 'eye',
        rss: 'eye',
        monitor: 'eye',
        clock: 'clock',
        'clock.fill': 'clock',
        timer: 'clock',
        alarm: 'clock',
        dice: 'dice',
        'die.face.5': 'dice',
        trpg: 'dice',
        globe: 'globe',
        network: 'globe',
        web: 'globe',
        shield: 'shield',
        'shield.checkered': 'shield',
        lock: 'shield',
        terminal: 'terminal',
        'terminal.fill': 'terminal',
        code: 'terminal',
        cli: 'terminal',
        puzzle: 'puzzle',
        extension: 'puzzle',
    };
    /**
     * Resolve a monochrome semantic icon key for an installed or catalog extension.
     * Uses explicit ext.icon when declared, otherwise infers from ID, tags, commands, and title,
     * falling back to 'terminal' for uncategorized local scripts and 'puzzle' generally.
     */
    const resolvePluginIconKey = function (ext) {
        if (!ext || typeof ext !== 'object')
            return 'puzzle';
        var rawIcon = typeof ext.icon === 'string' ? ext.icon.trim().toLowerCase() : '';
        if (rawIcon && Object.prototype.hasOwnProperty.call(PLUGIN_ICON_PATHS, rawIcon)) {
            return rawIcon;
        }
        if (rawIcon && Object.prototype.hasOwnProperty.call(EXPLICIT_ICON_ALIASES, rawIcon)) {
            return EXPLICIT_ICON_ALIASES[rawIcon];
        }
        var cleanId = typeof ext.id === 'string' ? ext.id.trim().toLowerCase() : '';
        if (cleanId && Object.prototype.hasOwnProperty.call(KNOWN_PLUGIN_ICONS, cleanId)) {
            return KNOWN_PLUGIN_ICONS[cleanId];
        }
        var parts = [ext.id, ext.capsuleId, ext.name, ext.capsuleLabel];
        if (Array.isArray(ext.tags)) {
            for (var i = 0; i < ext.tags.length; i++)
                parts.push(ext.tags[i]);
        }
        if (Array.isArray(ext.commands)) {
            for (var j = 0; j < ext.commands.length; j++) {
                var c = ext.commands[j];
                parts.push(typeof c === 'string' ? c : c && (c.command || c.name));
            }
        }
        var hay = parts.filter(Boolean).join(' ').toLowerCase();
        if (/(fluidsynth|composer|midi|synth|music|piano|chord|song|ncm|编曲|音乐|曲谱|和弦|合成器)/.test(hay))
            return 'music';
        if (/(sing|cover|karaoke|点歌|翻唱|唱歌|k歌)/.test(hay))
            return 'mic';
        if (/(call|phone|dial|电话|通话|来电)/.test(hay))
            return 'phone';
        if (/(waveform|tts|voice|sound|audio|语音|声纹|音色)/.test(hay))
            return 'waveform';
        if (/(farm|plant|garden|农场|种菜|种植)/.test(hay))
            return 'sprout';
        if (/(eat|food|meal|dinner|lunch|吃什么|干饭|美食|点餐)/.test(hay))
            return 'utensils';
        if (/(heart|mood|emotion|心情|陪伴|手记)/.test(hay))
            return 'heart';
        if (/(duel|roulette|轮盘|决斗)/.test(hay))
            return 'crosshair';
        if (/(steam|radar|开黑|雷达)/.test(hay))
            return 'radar';
        if (/(heybox|game|游戏|小黑盒)/.test(hay))
            return 'gamepad';
        if (/(bili|video|视频|解析)/.test(hay))
            return 'video';
        if (/(media|stream|流媒体|抖音)/.test(hay))
            return 'film';
        if (/(file|bridge|文件桥|传输)/.test(hay))
            return 'folder';
        if (/(ban|mute|block|封禁|拉黑|屏蔽)/.test(hay))
            return 'ban';
        if (/(owner|quiet|admin|特权|皇冠)/.test(hay))
            return 'crown';
        if (/(launch|autostart|starter|启动器|自启)/.test(hay))
            return 'rocket';
        if (/(napcat|onebot|connect|连接助手)/.test(hay))
            return 'plug';
        if (/(analysis|report|stat|日报|分析|统计)/.test(hay))
            return 'chart';
        if (/(quota|usage|budget|额度|用量)/.test(hay))
            return 'gauge';
        if (/(scrapbook|album|diary|私藏|相册)/.test(hay))
            return 'book';
        if (/(luck|jrrp|人品|签到)/.test(hay))
            return 'clover';
        if (/(dice|trpg|coc|dnd|roll|骰|跑团)/.test(hay))
            return 'dice';
        if (/(fortune|tarot|horoscope|lucky|divin|运势|占卜|塔罗|求签|抽签|星座)/.test(hay))
            return 'sparkles';
        if (/(rss|monitor|watch|feed|stock|tracker|订阅|监控|盯盘|热榜|巡检|哨兵)/.test(hay))
            return 'eye';
        if (/(schedul|calendar|outfit|日程|作息|穿搭)/.test(hay))
            return 'calendar';
        if (/(remind|timer|cron|pomodoro|alarm|checkin|提醒|定时|番茄|闹钟|打卡)/.test(hay))
            return 'clock';
        if (/(guard|secur|audit|moderat|filter|prompt|拦截|风控|安全|审计|防护)/.test(hay))
            return 'shield';
        if (/(translat|webhook|weather|wiki|search|翻译|天气|百科|联网)/.test(hay))
            return 'globe';
        if (/(terminal|shell|cli|devtools|exec|debug|终端|命令行|调试)/.test(hay))
            return 'terminal';
        if (ext.source === 'local')
            return 'terminal';
        return 'puzzle';
    };
    const renderPluginIconSvg = function (extOrKey, className) {
        var key = typeof extOrKey === 'string'
            ? Object.prototype.hasOwnProperty.call(PLUGIN_ICON_PATHS, extOrKey)
                ? extOrKey
                : resolvePluginIconKey({ icon: extOrKey })
            : resolvePluginIconKey(extOrKey);
        var inner = PLUGIN_ICON_PATHS[key] || PLUGIN_ICON_PATHS.puzzle;
        var cls = className ? String(className) : 'lg-sf-ico';
        return ('<svg class="' +
            cls +
            '" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
            inner +
            '</svg>');
    };
    const BUILTIN_SIDEBAR_ITEMS = [
        { id: 'overview', label: '运行总览', module: 'daily', featureKey: '', minimalKeep: true },
        { id: 'live', label: '实时围观', module: 'daily', featureKey: '', minimalKeep: true },
        { id: 'persona', label: '猫猫形象', module: 'daily', featureKey: '', minimalKeep: true },
        { id: 'memory', label: '长期记忆', module: 'daily', featureKey: '', minimalKeep: true },
        { id: 'social-v2', label: '发言模式', module: 'behavior', featureKey: '', minimalKeep: false },
        {
            id: 'slang',
            label: '黑话词库',
            module: 'behavior',
            featureKey: 'slang',
            featureHint: '停用自动学梗与查梗注入',
            minimalKeep: false,
        },
        { id: 'onboarding', label: '机器人接入', module: 'channels', featureKey: '', minimalKeep: true },
        { id: 'sessions', label: '群聊与权限', module: 'channels', featureKey: '', minimalKeep: true },
        {
            id: 'wechat',
            label: '微信接入',
            module: 'channels',
            featureKey: 'wechat',
            featureHint: '停用微信 4.x 桥接通道',
            minimalKeep: false,
        },
        { id: 'telegram', label: 'Telegram 接入', module: 'channels', featureKey: '', minimalKeep: false },
        { id: 'discord', label: 'Discord 接入', module: 'channels', featureKey: '', minimalKeep: false },
        {
            id: 'bilibili',
            label: 'B站接入',
            module: 'channels',
            featureKey: 'bilibili',
            featureHint: '停用 B 站后台动态与私信巡检',
            minimalKeep: false,
        },
        {
            id: 'douyin',
            label: '刷抖音',
            module: 'channels',
            featureKey: 'douyin',
            featureHint: '停用抖音后台作品巡检',
            minimalKeep: false,
        },
        {
            id: 'ncm',
            label: '网易云接入',
            module: 'channels',
            featureKey: 'ncm',
            featureHint: '停用一起听心跳与进程钩子',
            minimalKeep: false,
        },
        { id: 'market', label: '插件商店', module: 'ops', featureKey: '', minimalKeep: false },
        { id: 'usage', label: '令牌与花费', module: 'ops', featureKey: '', minimalKeep: false },
        { id: 'operations', label: '设置与维护', module: 'ops', featureKey: '', minimalKeep: false },
    ];
    const MINIMAL_SIDEBAR_VISIBLE_VIEWS = BUILTIN_SIDEBAR_ITEMS.filter(function (item) {
        return item.minimalKeep;
    }).map(function (item) {
        return item.id;
    });
    /**
     * Sanitize user-hidden view IDs across all 15+ sidebar items.
     * Every single sidebar item is eligible to be hidden, subject only to keeping at least 1 item visible
     * when allCandidateIds is non-empty so the console never lands on an empty screen.
     */
    const sanitizeHiddenViews = function (rawHidden, allCandidateIds) {
        var list = Array.isArray(rawHidden) ? rawHidden : [];
        var seen = new Set();
        var out = [];
        for (var i = 0; i < list.length; i++) {
            var s = String(list[i] || '').trim();
            if (!s || !/^[a-zA-Z0-9:_-]{1,64}$/.test(s) || seen.has(s))
                continue;
            seen.add(s);
            out.push(s);
        }
        var candidates = Array.isArray(allCandidateIds)
            ? allCandidateIds
                .map(function (x) {
                return String(x || '').trim();
            })
                .filter(Boolean)
            : [];
        if (candidates.length > 0) {
            var remaining = candidates.filter(function (id) {
                return !seen.has(id);
            });
            if (remaining.length === 0) {
                var keepId = candidates.indexOf('overview') >= 0 ? 'overview' : candidates[0];
                out = out.filter(function (id) {
                    return id !== keepId;
                });
            }
        }
        return out;
    };
    const filterOutHiddenViews = function (ids, hiddenViews) {
        var src = Array.isArray(ids) ? ids : [];
        if (!Array.isArray(hiddenViews) || hiddenViews.length === 0)
            return src.slice();
        var hiddenSet = new Set(hiddenViews.map(function (x) {
            return String(x || '').trim();
        }));
        return src.filter(function (id) {
            return !hiddenSet.has(String(id || '').trim());
        });
    };
    var SidebarNavLogic = {
        MAX_VISIBLE_CAPSULES,
        SIDEBAR_MODULES,
        DEFAULT_VIEW_TO_MODULE,
        BUILTIN_SIDEBAR_ITEMS,
        MINIMAL_SIDEBAR_VISIBLE_VIEWS,
        PLUGIN_ICON_PATHS,
        normalizeSidebarMode,
        normalizeModuleId,
        getModuleMeta,
        resolveDrawerSwitchDirection,
        resolvePluginIconKey,
        renderPluginIconSvg,
        applyModuleOrder,
        reorderItemInList,
        computeModuleVisibility,
        resolveDrawerModuleForView,
        partitionPluginCapsules,
        computeHiddenSectionState,
        sanitizeHiddenViews,
        filterOutHiddenViews,
        stepSpring1D,
        computeRubberBandOffset,
        computeDragTiltDeg,
    };
}
(typeof globalThis !== 'undefined' ? globalThis : window).SidebarNavLogic = SidebarNavLogic;
// Storage and remote sync use the same normalization rules as the menu model.
const createSidebarPersistence = (model, selectors) => {
    const { logic, STORAGE_MODE_KEY, STORAGE_ORDER_KEY, STORAGE_EXPANDED_KEY, STORAGE_DRAWER_MOD_KEY, STORAGE_HIDDEN_COLLAPSED_KEY, STORAGE_HIDDEN_VIEWS_KEY, STORAGE_DISABLED_FEATURES_KEY, writeStorage, state, } = model;
    const { clonePlainMap, readHiddenPluginsArray, collectAllCandidateViewIds } = selectors;
    function getSidebarPrefsSnapshot() {
        return {
            mode: state.mode === 'drawer' ? 'drawer' : 'list',
            activeDrawerModule: logic.normalizeModuleId(state.activeDrawerModule || 'daily'),
            hiddenPluginsCollapsed: Boolean(state.hiddenPluginsCollapsed),
            orderByModule: clonePlainMap(state.orderByModule),
            expandedByModule: clonePlainMap(state.expandedByModule),
            hiddenPlugins: readHiddenPluginsArray(),
            hiddenViews: logic.sanitizeHiddenViews(state.hiddenViews, collectAllCandidateViewIds()),
            disabledFeatures: Array.isArray(state.disabledFeatures) ? state.disabledFeatures.slice() : [],
        };
    }
    function syncSidebarPrefsToBackendNow() {
        if (model.sidebarSyncTimer) {
            clearTimeout(model.sidebarSyncTimer);
            model.sidebarSyncTimer = 0;
        }
        if (typeof api !== 'function')
            return Promise.resolve(null);
        return api('/api/ui-prefs', 'POST', { sidebar: getSidebarPrefsSnapshot() }).catch(function () {
            return null;
        });
    }
    function scheduleSidebarPrefsSync(delayMs) {
        model.sidebarEditGen += 1;
        if (model.sidebarSyncTimer) {
            clearTimeout(model.sidebarSyncTimer);
            model.sidebarSyncTimer = 0;
        }
        var waitMs = typeof delayMs === 'number' && Number.isFinite(delayMs) ? delayMs : 180;
        if (waitMs <= 0) {
            void syncSidebarPrefsToBackendNow();
            return;
        }
        model.sidebarSyncTimer = setTimeout(function () {
            model.sidebarSyncTimer = 0;
            void syncSidebarPrefsToBackendNow();
        }, waitMs);
    }
    function persistState(opts) {
        writeStorage(STORAGE_MODE_KEY, state.mode);
        writeStorage(STORAGE_DRAWER_MOD_KEY, state.activeDrawerModule);
        writeStorage(STORAGE_HIDDEN_COLLAPSED_KEY, state.hiddenPluginsCollapsed ? '1' : '0');
        try {
            writeStorage(STORAGE_ORDER_KEY, JSON.stringify(state.orderByModule));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:write:persistState.writeStorage');
        }
        try {
            writeStorage(STORAGE_EXPANDED_KEY, JSON.stringify(state.expandedByModule));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:write:persistState.writeStorage');
        }
        try {
            writeStorage(STORAGE_HIDDEN_VIEWS_KEY, JSON.stringify(state.hiddenViews || []));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:write:persistState.writeStorage');
        }
        try {
            writeStorage(STORAGE_DISABLED_FEATURES_KEY, JSON.stringify(state.disabledFeatures || []));
        }
        catch (_) {
            globalThis.noteFallback?.('sidebar-nav:write:persistState.writeStorage');
        }
        if (!opts || !opts.skipRemoteSync) {
            scheduleSidebarPrefsSync(opts && typeof opts.syncDelayMs === 'number' ? opts.syncDelayMs : 180);
        }
    }
    return { getSidebarPrefsSnapshot, syncSidebarPrefsToBackendNow, scheduleSidebarPrefsSync, persistState };
};
const createSidebarRemote = (model, selectors, prefs, layout) => {
    const { logic, STORAGE_HIDDEN_PLUGINS_KEY, writeStorage, state } = model;
    const { readHiddenPluginsArray, collectAllCandidateViewIds } = selectors;
    const { persistState } = prefs;
    const { renderSidebar } = layout;
    function applySidebarPrefsFromRemote(remote) {
        if (!remote || typeof remote !== 'object' || Array.isArray(remote))
            return;
        if (remote.mode === 'drawer' || remote.mode === 'list') {
            state.mode = remote.mode;
        }
        if (typeof remote.activeDrawerModule === 'string' && remote.activeDrawerModule.trim()) {
            state.activeDrawerModule = logic.normalizeModuleId(remote.activeDrawerModule.trim());
        }
        if (typeof remote.hiddenPluginsCollapsed === 'boolean') {
            state.hiddenPluginsCollapsed = remote.hiddenPluginsCollapsed;
        }
        if (remote.orderByModule && typeof remote.orderByModule === 'object' && !Array.isArray(remote.orderByModule)) {
            var nextOrder = {};
            logic.SIDEBAR_MODULES.forEach(function (mod) {
                var arr = remote.orderByModule[mod.id];
                if (Array.isArray(arr)) {
                    var clean = arr
                        .map(function (x) {
                        return String(x || '').trim();
                    })
                        .filter(Boolean);
                    if (clean.length)
                        nextOrder[mod.id] = clean;
                }
            });
            state.orderByModule = nextOrder;
        }
        if (remote.expandedByModule &&
            typeof remote.expandedByModule === 'object' &&
            !Array.isArray(remote.expandedByModule)) {
            var nextExpanded = {};
            logic.SIDEBAR_MODULES.forEach(function (mod) {
                if (typeof remote.expandedByModule[mod.id] === 'boolean') {
                    nextExpanded[mod.id] = remote.expandedByModule[mod.id];
                }
            });
            state.expandedByModule = nextExpanded;
        }
        if (Array.isArray(remote.hiddenViews)) {
            state.hiddenViews = logic.sanitizeHiddenViews(remote.hiddenViews, collectAllCandidateViewIds());
        }
        if (Array.isArray(remote.disabledFeatures)) {
            state.disabledFeatures = remote.disabledFeatures
                .map(function (x) {
                return String(x || '').trim();
            })
                .filter(Boolean);
        }
        var prevHiddenStr = JSON.stringify(readHiddenPluginsArray());
        var hiddenChanged = false;
        if (Array.isArray(remote.hiddenPlugins)) {
            var cleanHidden = [];
            const seenHidden = Object.create(null);
            remote.hiddenPlugins.forEach(function (id) {
                var s = String(id || '').trim();
                if (!s || seenHidden[s])
                    return;
                seenHidden[s] = true;
                cleanHidden.push(s);
            });
            var nextHiddenStr = JSON.stringify(cleanHidden);
            if (nextHiddenStr !== prevHiddenStr) {
                hiddenChanged = true;
                try {
                    writeStorage(STORAGE_HIDDEN_PLUGINS_KEY, nextHiddenStr);
                }
                catch (_) {
                    globalThis.noteFallback?.('sidebar-nav:write:applySidebarPrefsFromRemote.writeStorage');
                }
            }
        }
        persistState({ skipRemoteSync: true });
        if (hiddenChanged && typeof window.syncInstalledExtensionsData === 'function') {
            window.syncInstalledExtensionsData();
            if (typeof currentConsolePage === 'string' &&
                currentConsolePage.indexOf('ext:') === 0 &&
                typeof window.renderExtensionCapsulePage === 'function') {
                window.renderExtensionCapsulePage(currentConsolePage.slice(4));
            }
        }
        else {
            renderSidebar();
        }
    }
    return { applySidebarPrefsFromRemote };
};
