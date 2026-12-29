export function isRecord(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}
export const EDGE_TTS_VOICES = Object.freeze([
    { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 活泼少女（推荐默认）', locale: 'zh-CN' },
    { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 温暖自然', locale: 'zh-CN' },
    { id: 'zh-CN-YunxiNeural', name: '云希 · 阳光少年', locale: 'zh-CN' },
    { id: 'zh-CN-YunyangNeural', name: '云扬 · 沉稳播音', locale: 'zh-CN' },
    { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 东北幽默', locale: 'zh-CN' },
    { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮 · 陕西特色', locale: 'zh-CN' },
    { id: 'zh-TW-HsiaoChenNeural', name: '晓臻 · 台湾软萌', locale: 'zh-TW' },
]);
export const DOUBAO_TTS_VOICES = Object.freeze([
    { id: 'zh_female_vv_uranus_bigtts', name: 'Vivi 2.0 · 自然通用女声（推荐默认）', ver: '2.0' },
    { id: 'zh_female_sajiaoxuemei_uranus_bigtts', name: '撒娇学妹 2.0 · 角色扮演', ver: '2.0' },
    { id: 'zh_female_qiaopinv_uranus_bigtts', name: '俏皮女声 2.0 · 灵动活泼', ver: '2.0' },
    { id: 'zh_female_kailangjiejie_uranus_bigtts', name: '开朗姐姐 2.0 · 亲和热情', ver: '2.0' },
    { id: 'zh_female_qinqienv_uranus_bigtts', name: '亲切女声 2.0 · 温柔自然', ver: '2.0' },
    { id: 'zh_female_gufengshaoyu_uranus_bigtts', name: '古风少御 2.0 · 角色扮演', ver: '2.0' },
    { id: 'zh_female_xiaohe_uranus_bigtts', name: '小何 2.0 · 清新女声', ver: '2.0' },
    { id: 'zh_female_shuangkuaisisi_moon_bigtts', name: '爽快思思 1.0 · 清脆口语', ver: '1.0' },
    { id: 'zh_male_yangguangqingnian_moon_bigtts', name: '阳光青年 1.0 · 少年音', ver: '1.0' },
]);
export const GOOGLECLOUD_TTS_VOICES = Object.freeze([
    { id: 'cmn-CN-Wavenet-A', name: 'cmn-CN-Wavenet-A · 普通话女声 A（推荐默认）', lang: 'cmn-CN' },
    { id: 'cmn-CN-Wavenet-D', name: 'cmn-CN-Wavenet-D · 普通话女声 D（清晰自然）', lang: 'cmn-CN' },
    { id: 'cmn-CN-Wavenet-B', name: 'cmn-CN-Wavenet-B · 普通话男声 B', lang: 'cmn-CN' },
    { id: 'cmn-CN-Wavenet-C', name: 'cmn-CN-Wavenet-C · 普通话男声 C', lang: 'cmn-CN' },
    { id: 'cmn-CN-Chirp3-HD-Aoede', name: 'cmn-CN-Chirp3-HD-Aoede · 普通话高清女声 Aoede', lang: 'cmn-CN' },
    { id: 'cmn-CN-Chirp3-HD-Leda', name: 'cmn-CN-Chirp3-HD-Leda · 普通话高清少女 Leda', lang: 'cmn-CN' },
    { id: 'cmn-CN-Chirp3-HD-Kore', name: 'cmn-CN-Chirp3-HD-Kore · 普通话高清女声 Kore', lang: 'cmn-CN' },
    { id: 'cmn-CN-Chirp3-HD-Puck', name: 'cmn-CN-Chirp3-HD-Puck · 普通话高清男声 Puck', lang: 'cmn-CN' },
    { id: 'cmn-TW-Wavenet-A', name: 'cmn-TW-Wavenet-A · 台湾国语女声 A', lang: 'cmn-TW' },
    { id: 'cmn-TW-Wavenet-B', name: 'cmn-TW-Wavenet-B · 台湾国语男声 B', lang: 'cmn-TW' },
    { id: 'cmn-TW-Wavenet-C', name: 'cmn-TW-Wavenet-C · 台湾国语男声 C', lang: 'cmn-TW' },
    { id: 'yue-HK-Standard-A', name: 'yue-HK-Standard-A · 粤语女声 A', lang: 'yue-HK' },
    { id: 'yue-HK-Standard-C', name: 'yue-HK-Standard-C · 粤语女声 C', lang: 'yue-HK' },
    { id: 'yue-HK-Standard-B', name: 'yue-HK-Standard-B · 粤语男声 B', lang: 'yue-HK' },
    { id: 'yue-HK-Standard-D', name: 'yue-HK-Standard-D · 粤语男声 D', lang: 'yue-HK' },
]);
export const TTS_ENGINES = Object.freeze([
    'edge',
    'doubao',
    'system',
    'gemini',
    'googlecloud',
    'breeze',
    'fish',
    'dashscope',
    'openai',
    'gptsovits',
]);
export const DASHSCOPE_TTS_FORMATS = Object.freeze(['mp3', 'wav']);
export const GPTSOVITS_SPLIT_METHODS = Object.freeze(['cut0', 'cut1', 'cut2', 'cut3', 'cut4', 'cut5']);
export const DEFAULT_TTS_CONFIG = Object.freeze({
    enabled: false,
    spontaneousSpeak: false,
    engine: 'edge',
    voice: 'zh-CN-XiaoyiNeural',
    rate: '+0%',
    pitch: '+0Hz',
    fallbackToSystem: true,
    fallbackToText: true,
    maxTextChars: 180,
    autoVoiceTimeoutMs: 4800,
    doubaoApiKey: '',
    doubaoVoice: 'zh_female_vv_uranus_bigtts',
    doubaoResourceId: '',
    doubaoSpeedRatio: 1,
    geminiApiKey: '',
    geminiBaseUrl: '',
    geminiModel: 'gemini-3.8-flash-lite-tts',
    geminiVoice: 'Kore',
    googlecloudApiKey: '',
    googlecloudBaseUrl: '',
    googlecloudLanguageCode: 'cmn-CN',
    googlecloudVoice: 'cmn-CN-Wavenet-A',
    googlecloudSpeakingRate: 1,
    googlecloudPitch: 0,
    googlecloudVolumeGainDb: 0,
    googlecloudEffectsProfile: '',
    breezeApiKey: '',
    breezeBaseUrl: '',
    breezeVoiceId: '',
    breezeModelId: 'breeze-tts-2',
    breezeOutputFormat: 'mp3',
    breezeInstructions: '',
    breezeGuidanceScale: 1,
    breezeSpeakerBoost: true,
    fishApiKey: '',
    fishVoiceId: '',
    fishInstructions: '',
    dashscopeApiKey: '',
    dashscopeBaseUrl: 'https://dashscope.aliyuncs.com',
    dashscopeModel: 'qwen-audio-3.1-tts-plus',
    dashscopeVoice: 'Cherry',
    dashscopeInstruction: '',
    dashscopeFormat: 'mp3',
    dashscopeSampleRate: 24000,
    dashscopeRate: 1,
    dashscopePitch: 1,
    dashscopeVolume: 50,
    openaiBaseUrl: '',
    openaiApiKey: '',
    openaiModel: 'tts-1',
    openaiVoice: 'alloy',
    openaiPreserveMarkup: false,
    gptsovitsUrl: 'http://127.0.0.1:9880/tts',
    gptsovitsRefAudio: '',
    gptsovitsPromptText: '',
    gptsovitsPromptLang: 'zh',
    gptsovitsTextLang: 'zh',
    gptsovitsSplitMethod: 'cut0',
    strictRoleVoice: false,
    roleVoices: Object.freeze({}),
});
export function cleanStr(val, max = 300) {
    return String(val ?? '')
        .replace(/[\u0000-\u001f\u007f]+/g, '')
        .trim()
        .slice(0, max);
}
function normalizeRate(raw) {
    const s = cleanStr(raw, 16);
    const m = /^([+-]?\d{1,3})%$/.exec(s);
    if (!m)
        return '+0%';
    const n = Math.max(-50, Math.min(100, Number(m[1])));
    return `${n >= 0 ? '+' : ''}${n}%`;
}
function normalizePitch(raw) {
    const s = cleanStr(raw, 16);
    const m = /^([+-]?\d{1,3})Hz$/i.exec(s);
    if (!m)
        return '+0Hz';
    const n = Math.max(-50, Math.min(50, Number(m[1])));
    return `${n >= 0 ? '+' : ''}${n}Hz`;
}
function normalizeRoleVoiceEntry(rawEntry) {
    if (!isRecord(rawEntry))
        return null;
    const out = {};
    const eng = cleanStr(rawEntry.engine, 24);
    if (eng && TTS_ENGINES.includes(eng))
        out.engine = eng;
    const rawVoice = cleanStr(rawEntry.voice, 80);
    if (/^[A-Za-z0-9_-]{3,80}$/.test(rawVoice))
        out.voice = rawVoice;
    if (cleanStr(rawEntry.rate, 16))
        out.rate = normalizeRate(rawEntry.rate);
    if (cleanStr(rawEntry.pitch, 16))
        out.pitch = normalizePitch(rawEntry.pitch);
    const strFields = [
        ['doubaoVoice', 100],
        ['geminiVoice', 80],
        ['googlecloudVoice', 100],
        ['googlecloudLanguageCode', 24],
        ['breezeVoiceId', 120],
        ['breezeInstructions', 300],
        ['fishVoiceId', 100],
        ['fishInstructions', 300],
        ['dashscopeVoice', 120],
        ['dashscopeModel', 80],
        ['dashscopeInstruction', 300],
        ['openaiVoice', 80],
        ['gptsovitsUrl', 240],
        ['gptsovitsRefAudio', 260],
        ['gptsovitsPromptText', 240],
        ['gptsovitsPromptLang', 16],
        ['gptsovitsTextLang', 16],
    ];
    for (const [field, maxLen] of strFields) {
        const v = cleanStr(rawEntry[field], maxLen);
        if (v)
            out[field] = v;
    }
    if (typeof rawEntry.openaiPreserveMarkup === 'boolean') {
        out.openaiPreserveMarkup = rawEntry.openaiPreserveMarkup;
    }
    const split = cleanStr(rawEntry.gptsovitsSplitMethod, 16);
    if (GPTSOVITS_SPLIT_METHODS.includes(split))
        out.gptsovitsSplitMethod = split;
    return Object.keys(out).length > 0 ? out : null;
}
function normalizeRoleVoicesMap(rawMap) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap))
        return {};
    const out = {};
    for (const [rawName, rawEntry] of Object.entries(rawMap)) {
        if (Object.keys(out).length >= 40)
            break;
        const roleName = cleanStr(rawName, 64);
        if (!roleName || roleName === '__proto__' || roleName === 'constructor' || roleName === 'prototype')
            continue;
        const entry = normalizeRoleVoiceEntry(rawEntry);
        if (entry)
            out[roleName] = entry;
    }
    return out;
}
function geminiSettings(merged, pickKey) {
    return {
        ...(merged.geminiPlatform === 'vertex' ? {
            geminiPlatform: 'vertex', geminiLocation: cleanStr(merged.geminiLocation, 32) || 'global',
        } : {}),
        geminiApiKey: pickKey('geminiApiKey', 'clearGeminiSecret'),
        geminiBaseUrl: cleanStr(merged.geminiBaseUrl, 240).replace(/\/+$/, ''),
        geminiModel: cleanStr(merged.geminiModel, 80) || DEFAULT_TTS_CONFIG.geminiModel,
        geminiVoice: cleanStr(merged.geminiVoice, 80) || DEFAULT_TTS_CONFIG.geminiVoice,
    };
}
export function normalizeTtsConfig(raw = {}, prev = null) {
    const src = isRecord(raw) ? raw : {};
    const old = isRecord(prev) ? prev : {};
    const merged = { ...DEFAULT_TTS_CONFIG, ...old, ...src };
    const engine = TTS_ENGINES.includes(String(merged.engine || '').trim())
        ? String(merged.engine).trim()
        : DEFAULT_TTS_CONFIG.engine;
    const clamp = (v, min, max, def) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
    };
    const pickKey = (field, clearKey) => {
        if (Object.prototype.hasOwnProperty.call(src, field)) {
            const val = cleanStr(src[field], 300);
            if (val)
                return val;
            if (clearKey && src[clearKey] === true)
                return '';
        }
        return cleanStr(old[field], 300);
    };
    const rawVoice = cleanStr(merged.voice, 80);
    const safeVoice = /^[A-Za-z0-9_-]{3,80}$/.test(rawVoice) ? rawVoice : DEFAULT_TTS_CONFIG.voice;
    const rawSpeed = Number(merged.doubaoSpeedRatio);
    const doubaoSpeedRatio = Number.isFinite(rawSpeed)
        ? Math.min(2, Math.max(0.5, Number(rawSpeed.toFixed(2))))
        : DEFAULT_TTS_CONFIG.doubaoSpeedRatio;
    const clampFloat = (v, min, max, def, digits = 2) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, Number(n.toFixed(digits)))) : def;
    };
    const googlecloudVoice = cleanStr(merged.googlecloudVoice, 100) || DEFAULT_TTS_CONFIG.googlecloudVoice;
    const rawGcLang = cleanStr(merged.googlecloudLanguageCode, 24);
    const inferredGcLang = /^([a-z]{2,3}-[A-Z]{2})(?:-|$)/.exec(googlecloudVoice)?.[1] || DEFAULT_TTS_CONFIG.googlecloudLanguageCode;
    const googlecloudLanguageCode = rawGcLang || inferredGcLang;
    const rawSplit = cleanStr(merged.gptsovitsSplitMethod, 16);
    const gptsovitsSplitMethod = GPTSOVITS_SPLIT_METHODS.includes(rawSplit)
        ? rawSplit
        : DEFAULT_TTS_CONFIG.gptsovitsSplitMethod;
    return {
        enabled: merged.enabled === true,
        spontaneousSpeak: merged.spontaneousSpeak === true,
        engine,
        voice: safeVoice,
        rate: normalizeRate(merged.rate),
        pitch: normalizePitch(merged.pitch),
        fallbackToSystem: merged.fallbackToSystem !== false,
        fallbackToText: merged.fallbackToText !== false,
        maxTextChars: clamp(merged.maxTextChars, 20, 400, DEFAULT_TTS_CONFIG.maxTextChars),
        autoVoiceTimeoutMs: clamp(merged.autoVoiceTimeoutMs, 500, 20000, DEFAULT_TTS_CONFIG.autoVoiceTimeoutMs),
        doubaoApiKey: pickKey('doubaoApiKey', 'clearDoubaoSecret'),
        doubaoVoice: cleanStr(merged.doubaoVoice, 100) || DEFAULT_TTS_CONFIG.doubaoVoice,
        doubaoResourceId: cleanStr(merged.doubaoResourceId, 60),
        doubaoSpeedRatio,
        ...geminiSettings(merged, pickKey),
        googlecloudApiKey: pickKey('googlecloudApiKey', 'clearGooglecloudSecret'),
        googlecloudBaseUrl: cleanStr(merged.googlecloudBaseUrl, 240).replace(/\/+$/, ''),
        googlecloudLanguageCode,
        googlecloudVoice,
        googlecloudSpeakingRate: clampFloat(merged.googlecloudSpeakingRate, 0.25, 4.0, DEFAULT_TTS_CONFIG.googlecloudSpeakingRate, 2),
        googlecloudPitch: clampFloat(merged.googlecloudPitch, -20.0, 20.0, DEFAULT_TTS_CONFIG.googlecloudPitch, 1),
        googlecloudVolumeGainDb: clampFloat(merged.googlecloudVolumeGainDb, -96.0, 16.0, DEFAULT_TTS_CONFIG.googlecloudVolumeGainDb, 1),
        googlecloudEffectsProfile: cleanStr(merged.googlecloudEffectsProfile, 80),
        breezeApiKey: pickKey('breezeApiKey', 'clearBreezeSecret'),
        breezeBaseUrl: cleanStr(merged.breezeBaseUrl, 240).replace(/\/+$/, ''),
        breezeVoiceId: cleanStr(merged.breezeVoiceId, 120),
        breezeModelId: cleanStr(merged.breezeModelId, 80) || DEFAULT_TTS_CONFIG.breezeModelId,
        breezeOutputFormat: cleanStr(merged.breezeOutputFormat, 16).toLowerCase() === 'wav' ? 'wav' : 'mp3',
        breezeInstructions: cleanStr(merged.breezeInstructions, 300),
        breezeGuidanceScale: clampFloat(merged.breezeGuidanceScale, 1.0, 10.0, DEFAULT_TTS_CONFIG.breezeGuidanceScale, 1),
        breezeSpeakerBoost: merged.breezeSpeakerBoost !== false,
        fishApiKey: pickKey('fishApiKey', 'clearFishSecret'),
        fishVoiceId: cleanStr(merged.fishVoiceId, 100),
        fishInstructions: cleanStr(merged.fishInstructions, 300),
        dashscopeApiKey: pickKey('dashscopeApiKey', 'clearDashscopeSecret'),
        dashscopeBaseUrl: cleanStr(merged.dashscopeBaseUrl, 240).replace(/\/+$/, '') || DEFAULT_TTS_CONFIG.dashscopeBaseUrl,
        dashscopeModel: cleanStr(merged.dashscopeModel, 80) || DEFAULT_TTS_CONFIG.dashscopeModel,
        dashscopeVoice: cleanStr(merged.dashscopeVoice, 120) || DEFAULT_TTS_CONFIG.dashscopeVoice,
        dashscopeInstruction: cleanStr(merged.dashscopeInstruction, 300),
        dashscopeFormat: cleanStr(merged.dashscopeFormat, 16).toLowerCase() === 'wav' ? 'wav' : 'mp3',
        dashscopeSampleRate: clamp(merged.dashscopeSampleRate, 8000, 48000, DEFAULT_TTS_CONFIG.dashscopeSampleRate),
        dashscopeRate: clampFloat(merged.dashscopeRate, 0.5, 2.0, DEFAULT_TTS_CONFIG.dashscopeRate, 2),
        dashscopePitch: clampFloat(merged.dashscopePitch, 0.5, 2.0, DEFAULT_TTS_CONFIG.dashscopePitch, 2),
        dashscopeVolume: clamp(merged.dashscopeVolume, 0, 100, DEFAULT_TTS_CONFIG.dashscopeVolume),
        openaiBaseUrl: cleanStr(merged.openaiBaseUrl, 240).replace(/\/+$/, ''),
        openaiApiKey: pickKey('openaiApiKey', 'clearOpenaiSecret'),
        openaiModel: cleanStr(merged.openaiModel, 80) || DEFAULT_TTS_CONFIG.openaiModel,
        openaiVoice: cleanStr(merged.openaiVoice, 80) || DEFAULT_TTS_CONFIG.openaiVoice,
        openaiPreserveMarkup: merged.openaiPreserveMarkup === true,
        gptsovitsUrl: cleanStr(merged.gptsovitsUrl, 240) || DEFAULT_TTS_CONFIG.gptsovitsUrl,
        gptsovitsRefAudio: cleanStr(merged.gptsovitsRefAudio, 260),
        gptsovitsPromptText: cleanStr(merged.gptsovitsPromptText, 240),
        gptsovitsPromptLang: cleanStr(merged.gptsovitsPromptLang, 16) || 'zh',
        gptsovitsTextLang: cleanStr(merged.gptsovitsTextLang, 16) || 'zh',
        gptsovitsSplitMethod,
        strictRoleVoice: merged.strictRoleVoice === true,
        roleVoices: normalizeRoleVoicesMap(merged.roleVoices),
    };
}
/**
 * 按当前会话激活角色名解析专属 TTS 配置，并执行严格角色音色保护（防机械音 / 跨角色串音）。
 */
export function resolveRoleTtsConfig(baseConfig = {}, roleName = '') {
    const cfg = normalizeTtsConfig(baseConfig);
    const cleanRole = cleanStr(roleName, 64);
    const roleMap = cfg.roleVoices && typeof cfg.roleVoices === 'object' ? cfg.roleVoices : {};
    const roleKeys = Object.keys(roleMap);
    let matchedKey = '';
    if (cleanRole) {
        if (Object.prototype.hasOwnProperty.call(roleMap, cleanRole)) {
            matchedKey = cleanRole;
        }
        else {
            const lower = cleanRole.toLowerCase();
            matchedKey = roleKeys.find((k) => k.toLowerCase() === lower) || '';
        }
    }
    const entry = matchedKey ? roleMap[matchedKey] : null;
    const hasRoleBinding = Boolean(entry);
    const effective = { ...cfg };
    if (entry) {
        for (const [k, v] of Object.entries(entry)) {
            if (v !== undefined && v !== null && v !== '') {
                Object.assign(effective, { [k]: v });
            }
        }
        if (entry.googlecloudVoice && !entry.googlecloudLanguageCode) {
            const inferred = /^([a-z]{2,3}-[A-Z]{2})(?:-|$)/.exec(entry.googlecloudVoice)?.[1];
            if (inferred)
                effective.googlecloudLanguageCode = inferred;
        }
    }
    let blockedByStrictRole = false;
    let strictBlockReason = '';
    if (cfg.strictRoleVoice === true) {
        effective.fallbackToSystem = false;
        if (cleanRole && roleKeys.length > 0 && !hasRoleBinding) {
            blockedByStrictRole = true;
            strictBlockReason = `角色「${cleanRole}」尚未绑定专属声线，已启用严格角色音色保护（禁止串音回退默认音色）`;
        }
    }
    return {
        config: effective,
        roleName: matchedKey || cleanRole,
        hasRoleBinding,
        strictRoleVoice: cfg.strictRoleVoice === true,
        blockedByStrictRole,
        strictBlockReason,
    };
}
export const EXPRESSIVE_TTS_ENGINES = Object.freeze(['dashscope', 'breeze', 'fish']);
export function supportsDynamicTtsInstructions(baseConfig = {}, roleName = '') {
    const resolved = resolveRoleTtsConfig(baseConfig, roleName);
    if (resolved.blockedByStrictRole)
        return false;
    return EXPRESSIVE_TTS_ENGINES.includes(String(resolved.config?.engine || '')
        .trim()
        .toLowerCase());
}
export function maskTtsConfig(cfg = {}) {
    const norm = normalizeTtsConfig(cfg);
    const { doubaoApiKey, geminiApiKey, googlecloudApiKey, breezeApiKey, fishApiKey, dashscopeApiKey, openaiApiKey, ...rest } = norm;
    return {
        ...rest,
        hasDoubaoApiKey: Boolean(doubaoApiKey),
        hasGeminiApiKey: Boolean(geminiApiKey),
        hasGooglecloudApiKey: Boolean(googlecloudApiKey),
        hasBreezeApiKey: Boolean(breezeApiKey),
        hasFishApiKey: Boolean(fishApiKey),
        hasDashscopeApiKey: Boolean(dashscopeApiKey),
        hasOpenaiApiKey: Boolean(openaiApiKey),
    };
}
// 在截断台词前移除同一行内完整的圆括号动作，不限制旁白长度。
const TTS_PAREN_DIRECTION = /[（(][^（()）\r\n]+[）)]/g;
/**
 * 剥离 TTS 舞台动作与 Fish Drama 3 表演标签（用于 L0 记忆落盘、活动日志与纯文本降级兜底）。
 */
export function stripTtsPerformanceMarkup(rawText) {
    return String(rawText ?? '')
        .replace(/\{\{\s*k\s*[:：]\s*[^}]+?\s*\}\}/gi, ' ')
        .replace(/\[[^\]\r\n]{1,80}\]/g, ' ')
        .replace(/\[[^\]\r\n]*$/g, ' ')
        .replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]{0,24}(?:\s+[^>\r\n]{0,60})?>/g, ' ')
        .replace(/<[^>\r\n]*$/g, ' ')
        .replace(TTS_PAREN_DIRECTION, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function balanceFishDramaTags(raw) {
    let s = String(raw ?? '')
        .replace(/\[[^\]\r\n]*$/, '')
        .replace(/<[^>\r\n]*$/, '');
    const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9_-]{0,24})(?:\s+[^>\r\n]{0,60})?>/g;
    const stack = [];
    let out = '';
    let lastIdx = 0;
    let match;
    while ((match = tagRe.exec(s)) !== null) {
        out += s.slice(lastIdx, match.index);
        lastIdx = match.index + match[0].length;
        const isClose = match[1] === '/';
        const tagName = match[2];
        if (!isClose) {
            stack.push(tagName);
            out += match[0];
        }
        else if (stack.length > 0 && stack[stack.length - 1].toLowerCase() === tagName.toLowerCase()) {
            const opened = stack.pop();
            out += `</${opened}>`;
        }
    }
    out += s.slice(lastIdx);
    while (stack.length > 0) {
        out += `</${stack.pop()}>`;
    }
    return out
        .replace(/<([a-zA-Z][a-zA-Z0-9_-]{0,24})(?:\s+[^>\r\n]{0,60})?>\s*<\/\1>/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
/**
 * 口语预处理：清洗 Markdown、URL、括号舞台动作与 Emoji，避免 TTS 机械读出符号。
 * 当 preserveDirections=true（Fish Audio Drama 3）时保留内联 [...] 舞台指令与 <whisper> 等闭合标签，并在截断后自动配平。
 */
export function cleanTextForTts(rawText, maxChars = 180, preserveDirections = false) {
    let s = String(rawText ?? '');
    if (!s.trim())
        return '';
    s = s
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/\{\{\s*k\s*[:：]\s*[^}]+?\s*\}\}/gi, ' ')
        .replace(TTS_PAREN_DIRECTION, ' ')
        // 过滤 Emoji 符号段，防止念出奇怪名字或空白卡顿
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');
    if (preserveDirections) {
        s = s.replace(/\[CQ:[^\]\r\n]*\]/gi, ' ').replace(/[*_~#]+/g, ' ');
    }
    else {
        s = s
            .replace(/\[[^\]\r\n]{1,80}\]/g, ' ')
            .replace(/<\/?[a-zA-Z][a-zA-Z0-9_-]{0,24}(?:\s+[^>\r\n]{0,60})?>/g, ' ')
            .replace(/[*_~>#]+/g, ' ');
    }
    s = s
        .replace(/[\r\n]+/g, '，')
        .replace(/\s+/g, ' ')
        .trim();
    const limit = Math.max(20, Math.min(400, Number(maxChars) || 180));
    if (s.length > limit) {
        s = s.slice(0, limit).trim();
    }
    if (preserveDirections) {
        s = balanceFishDramaTags(s);
        if (!stripTtsPerformanceMarkup(s))
            return '';
    }
    return s;
}
