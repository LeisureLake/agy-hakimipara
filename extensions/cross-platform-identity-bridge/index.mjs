                                                                        

                                                                            

                           
                           
                           
                      
                     
                    
                     
                   
                               
 

                       
                  
                           
                           
                      
                        
                     
                   
                   
               
                    
                    
 

const DEFAULT_MAX_MEMORY = 24;
const DEFAULT_MAX_PROMPT_CHARS = 460;
const MAX_HOST_EXTRA_PROMPT = 500;
const MAX_SPEECH_LEN = 160;
const CROSS_PLATFORM_TOPIC_RE =
  /(?:抖音|douyin|\bdy\b|微信|wechat|\bwx\b|discord|\bds\b|\bdc\b|telegram|\btg\b|电报|\bqq\b|扣扣|那边|刷到|刚才在|跨端|群友)/i;
const DIGITS_ONLY_RE = /^\d{4,20}$/;
const TELEGRAM_ID_RE = /^-?\d{4,20}$/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LINE_BREAK_RE = /[\r\n]+/g;
const EXT_BOT_RE = /^ext:bot~(telegram|discord):(\d+):(dm|group):(-?\d+)(?::(\d+))?(?:\/(\d+))?$/i;
const STD_SESSION_RE = /^(qq|wechat|douyin|discord|telegram):(group|private|dm):([\p{L}\p{N}_#-]{1,64})$/iu;
const EXT_GENERIC_RE = /^ext:[A-Za-z0-9._:/~#-]{1,120}$/i;

const PLATFORM_LABELS                           = {
  qq: 'QQ',
  wechat: '微信',
  douyin: '抖音',
  discord: 'Discord',
  telegram: 'Telegram',
  ext: '外部通道',
};

const runtimeMappings = new Map                         ();
const removedKeys = new Set        ();
const memoryBySession = new Map                       ();
let speechSeq = 0;

function cleanText(raw         , maxLen        )         {
  return String(raw ?? '')
    .replace(CONTROL_CHAR_RE, '')
    .replace(LINE_BREAK_RE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizePlatform(raw         )                {
  const val = cleanText(raw, 24).toLowerCase();
  if (!val) return '';
  if (val === 'qq' || val === '扣扣' || val === '企鹅') return 'qq';
  if (val === 'wechat' || val === 'wx' || val === '微信') return 'wechat';
  if (val === 'douyin' || val === 'dy' || val === '抖音') return 'douyin';
  if (val === 'discord' || val === 'ds' || val === 'dc') return 'discord';
  if (val === 'telegram' || val === 'tg' || val === '电报') return 'telegram';
  if (val === 'ext' || val === 'generic' || val === '通用' || val === '外部') return 'ext';
  return '';
}

function cleanScope(raw         )         {
  const val = cleanText(raw, 64);
  if (!val || val === '全部' || val === '任意' || val === 'all' || val === '*') {
    return '*';
  }
  return val;
}

function normalizeSessionKey(raw         )         {
  const val = cleanText(raw, 140);
  if (!val) return '';
  const lower = val.toLowerCase();
  if (DIGITS_ONLY_RE.test(lower)) return `qq:group:${lower}`;
  if (EXT_BOT_RE.test(lower)) return lower;
  if (STD_SESSION_RE.test(lower)) {
    const parts = lower.split(':');
    if ((parts[0] === 'discord' || parts[0] === 'telegram') && parts[1] === 'private') {
      parts[1] = 'dm';
      return parts.join(':');
    }
    return lower;
  }
  if (EXT_GENERIC_RE.test(lower)) return lower;

  const shortMatch = /^(wx|wechat|dy|douyin|ds|dc|discord|tg|telegram|qq):(?:(group|private|dm):)?([\p{L}\p{N}_#-]{1,64})$/iu.exec(lower);
  if (shortMatch) {
    const plat = normalizePlatform(shortMatch[1]);
    if (!plat) return '';
    const kindRaw = shortMatch[2] || '';
    const targetId = shortMatch[3];
    if (plat === 'discord' || plat === 'telegram') {
      const kind = kindRaw === 'private' || kindRaw === 'dm' ? 'dm' : 'group';
      if (plat === 'telegram' && kind === 'group' && !TELEGRAM_ID_RE.test(targetId) && !targetId.startsWith('@')) {
        return `telegram:group:${targetId}`;
      }
      return `${plat}:${kind}:${targetId}`;
    }
    const kind = kindRaw === 'private' || kindRaw === 'dm' ? 'private' : 'group';
    return `${plat}:${kind}:${targetId}`;
  }
  return '';
}

function detectPlatformFromSession(sessionKey        )           {
  const lower = sessionKey.toLowerCase();
  const botMatch = EXT_BOT_RE.exec(lower);
  if (botMatch) return botMatch[1] === 'telegram' ? 'telegram' : 'discord';
  if (lower.startsWith('qq:')) return 'qq';
  if (lower.startsWith('wechat:')) return 'wechat';
  if (lower.startsWith('douyin:')) return 'douyin';
  if (lower.startsWith('discord:')) return 'discord';
  if (lower.startsWith('telegram:')) return 'telegram';
  return 'ext';
}

function extractScopeFromSession(sessionKey        )         {
  const lower = sessionKey.toLowerCase();
  const botMatch = EXT_BOT_RE.exec(lower);
  if (botMatch) {
    return botMatch[4] || '*';
  }
  const stdMatch = STD_SESSION_RE.exec(lower);
  if (stdMatch) return cleanScope(stdMatch[3]);
  if (lower.startsWith('ext:')) {
    return cleanScope(lower.slice(4));
  }
  return '*';
}

function mappingKeyOf(
  item                                                                                             ,
)         {
  return [
    item.targetSessionKey.toLowerCase(),
    item.sourcePlatform,
    item.sourceScope.toLowerCase(),
    item.sourceName.toLowerCase(),
  ].join('|');
}

function splitAliases(raw        )           {
  return raw
    .split(/[,，/；;]+/)
    .map((part) => cleanText(part, 40))
    .filter(Boolean);
}

function parseMappingObject(raw         , source                      )                         {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw                           ;
  const targetSessionKey = normalizeSessionKey(
    obj.targetSessionKey ?? obj.qqSessionKey ?? obj.sessionKey ?? obj.targetSession ?? obj.qqGroup,
  );
  const sourcePlatform =
    normalizePlatform(obj.sourcePlatform ?? obj.platform ?? obj.fromPlatform ?? 'douyin') || 'douyin';
  const sourceScope = cleanScope(obj.sourceScope ?? obj.douyinScope ?? obj.fromGroup ?? obj.douyinGroup ?? '*');
  const rawNameField = cleanText(obj.sourceName ?? obj.douyinName ?? obj.dyName ?? obj.fromName, 120);
  const parts = splitAliases(rawNameField);
  const sourceName = parts[0] || '';
  const extraAliases = Array.isArray(obj.aliases)
    ? obj.aliases.map((item) => cleanText(item, 40)).filter(Boolean)
    : [];
  const aliases = Array.from(new Set([...parts.slice(1), ...extraAliases])).filter(
    (alias) => alias.toLowerCase() !== sourceName.toLowerCase(),
  );
  const targetName = cleanText(obj.targetName ?? obj.qqName ?? obj.qqMember, 40);
  const targetId = cleanText(obj.targetId ?? obj.qqNumber ?? obj.qqId, 32).replace(/[^A-Za-z0-9_-]/g, '');
  if (!targetSessionKey || !sourceName || !targetName) return null;
  return { targetSessionKey, sourcePlatform, sourceScope, sourceName, aliases, targetName, targetId, source };
}

function parseConfigMappings(config                                               )                    {
  const rawText = String(config?.mappingsText ?? '').trim();
  if (!rawText) return [];
  if (rawText.startsWith('[')) {
    try {
      const parsed = JSON.parse(rawText);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => parseMappingObject(item, 'config'))
          .filter((item)                          => item !== null);
      }
    } catch {
      return [];
    }
  }
  const results                    = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const cols = line.split(/[|｜]/).map((col) => col.trim());
    if (cols.length < 4) continue;
    const maybePlat = normalizePlatform(cols[1]);
    const isSixCol = cols.length >= 5 && Boolean(maybePlat);
    const parsed = isSixCol
      ? parseMappingObject(
          {
            targetSessionKey: cols[0],
            sourcePlatform: maybePlat,
            sourceScope: cols[2],
            sourceName: cols[3],
            targetName: cols[4],
            targetId: cols[5] ?? '',
          },
          'config',
        )
      : parseMappingObject(
          {
            targetSessionKey: cols[0],
            sourcePlatform: 'douyin',
            sourceScope: cols[1],
            sourceName: cols[2],
            targetName: cols[3],
            targetId: cols[4] ?? '',
          },
          'config',
        );
    if (parsed) results.push(parsed);
  }
  return results;
}

function getEffectiveMappings(config                                               )                    {
  const merged = new Map                         ();
  for (const item of parseConfigMappings(config)) {
    const key = mappingKeyOf(item);
    if (!removedKeys.has(key)) merged.set(key, item);
  }
  for (const [key, item] of runtimeMappings.entries()) {
    if (!removedKeys.has(key)) merged.set(key, item);
  }
  return Array.from(merged.values());
}

function getMappingsForSession(
  sessionKey        ,
  config                                               ,
  platformFilter                = '',
)                    {
  if (!sessionKey) return [];
  return getEffectiveMappings(config).filter(
    (item) =>
      item.targetSessionKey === sessionKey &&
      (!platformFilter || item.sourcePlatform === platformFilter),
  );
}

function formatMappingsText(mappings                   )         {
  return mappings
    .map((item) => {
      const names = [item.sourceName, ...item.aliases].join(',');
      const base = [item.targetSessionKey, item.sourcePlatform, item.sourceScope, names, item.targetName];
      if (item.targetId) base.push(item.targetId);
      return base.join(' | ');
    })
    .join('\n');
}

function formatTargetLabel(mapping                 )         {
  return mapping.targetId ? `${mapping.targetName}(${mapping.targetId})` : mapping.targetName;
}

function matchIdentityInList(
  mappings                   ,
  sourcePlatform               ,
  sourceScope        ,
  speaker        ,
)                         {
  const scopeLower = cleanScope(sourceScope).toLowerCase();
  const speakerLower = cleanText(speaker, 60).toLowerCase();
  if (!speakerLower) return null;
  const pool = sourcePlatform
    ? mappings.filter((item) => item.sourcePlatform === sourcePlatform)
    : mappings;
  const matchName = (item                 )          => {
    if (item.sourceName.toLowerCase() === speakerLower) return true;
    return item.aliases.some((alias) => alias.toLowerCase() === speakerLower);
  };
  if (scopeLower !== '*') {
    const exact = pool.find(
      (item) => item.sourceScope.toLowerCase() === scopeLower && matchName(item),
    );
    if (exact) return exact;
  }
  return pool.find((item) => item.sourceScope === '*' && matchName(item)) ?? null;
}

function matchTargetsForIncoming(
  config                                               ,
  currentSessionKey        ,
  sourcePlatform          ,
  sourceScope        ,
  speaker        ,
)                    {
  const all = getEffectiveMappings(config).filter(
    (item) =>
      item.targetSessionKey !== currentSessionKey &&
      item.sourcePlatform === sourcePlatform,
  );
  const byTarget = new Map                           ();
  for (const item of all) {
    const list = byTarget.get(item.targetSessionKey) ?? [];
    list.push(item);
    byTarget.set(item.targetSessionKey, list);
  }
  const hits                    = [];
  for (const list of byTarget.values()) {
    const hit = matchIdentityInList(list, sourcePlatform, sourceScope, speaker);
    if (hit) hits.push(hit);
  }
  return hits;
}

function getMaxMemory(config                                               )         {
  const n = Number(config?.maxMemoryPerSession);
  if (!Number.isFinite(n)) return DEFAULT_MAX_MEMORY;
  return Math.max(5, Math.min(60, Math.floor(n)));
}

function getMaxPromptChars(config                                               )         {
  const n = Number(config?.maxPromptChars);
  if (!Number.isFinite(n)) return DEFAULT_MAX_PROMPT_CHARS;
  return Math.max(150, Math.min(MAX_HOST_EXTRA_PROMPT, Math.floor(n)));
}

function getInjectMode(config                                               )                             {
  const val = String(config?.injectMode ?? 'smart').trim().toLowerCase();
  if (val === 'always' || val === 'off') return val;
  return 'smart';
}

function canManage(ctx                                            )          {
  if (ctx.config?.allowNonOwnerManage === true) return true;
  if (ctx.isOwner === false) return false;
  return true;
}

function parseSpeechLine(
  raw        ,
  defaultPlatform           = 'douyin',
  fallbackScope = '*',
)                                                                                          {
  let body = cleanText(raw, 420);
  if (!body) return null;
  let sourcePlatform           = defaultPlatform;
  let sourceScope = cleanScope(fallbackScope);

  const prefixPlat = /^([A-Za-z\u4e00-\u9fa5]{2,8})\s+(.+)$/.exec(body);
  if (prefixPlat && !/[:：]/.test(prefixPlat[1])) {
    const detected = normalizePlatform(prefixPlat[1]);
    if (detected) {
      sourcePlatform = detected;
      body = prefixPlat[2].trim();
    }
  }

  const scopeBracket = /^\[([^\]]{1,48})\]\s*(.+)$/.exec(body);
  if (scopeBracket) {
    sourceScope = cleanScope(scopeBracket[1]);
    body = scopeBracket[2].trim();
  } else {
    const scopeSpace = /^(\S{1,48})\s+(.+)$/.exec(body);
    if (scopeSpace && !/[:：]/.test(scopeSpace[1]) && /[:：]/.test(scopeSpace[2])) {
      sourceScope = cleanScope(scopeSpace[1]);
      body = scopeSpace[2].trim();
    }
  }

  const colonIdx = body.search(/[:：]/);
  if (colonIdx <= 0) return null;
  const speaker = cleanText(body.slice(0, colonIdx), 60);
  const text = cleanText(body.slice(colonIdx + 1), MAX_SPEECH_LEN);
  if (!speaker || !text) return null;
  return { sourcePlatform, sourceScope, speaker, text };
}

function recordCrossSpeech(
  targetSessionKey        ,
  sourcePlatform          ,
  sourceScope        ,
  sourceSpeaker        ,
  text        ,
  config                                               ,
)                                             {
  const maxItems = getMaxMemory(config);
  const normalizedScope = cleanScope(sourceScope);
  const cleanSpeaker = cleanText(sourceSpeaker, 60);
  const cleanBody = cleanText(text, MAX_SPEECH_LEN);
  const mappings = getMappingsForSession(targetSessionKey, config);
  const hit = matchIdentityInList(mappings, sourcePlatform, normalizedScope, cleanSpeaker);
  const list = memoryBySession.get(targetSessionKey) ?? [];
  const dup = list.find(
    (item) =>
      item.sourcePlatform === sourcePlatform &&
      item.sourceSpeaker.toLowerCase() === cleanSpeaker.toLowerCase() &&
      item.text === cleanBody &&
      item.sourceScope.toLowerCase() === normalizedScope.toLowerCase(),
  );
  if (dup) {
    return { entry: dup, duplicate: true };
  }
  speechSeq += 1;
  const entry              = {
    entryId: `xp_${speechSeq}`,
    targetSessionKey,
    sourcePlatform,
    sourceScope: normalizedScope,
    sourceSpeaker: cleanSpeaker,
    targetName: hit ? hit.targetName : '',
    targetId: hit ? hit.targetId : '',
    matched: Boolean(hit),
    text: cleanBody,
    createdAt: Date.now(),
    injected: false,
  };
  const next = [...list, entry].slice(-maxItems);
  memoryBySession.set(targetSessionKey, next);
  return { entry, duplicate: false };
}

function buildSpeechDisplay(entry             )         {
  const platTag = PLATFORM_LABELS[entry.sourcePlatform];
  const scopeTag = entry.sourceScope !== '*' ? `/${entry.sourceScope}` : '';
  const targetPlat = PLATFORM_LABELS[detectPlatformFromSession(entry.targetSessionKey)];
  const who = entry.matched
    ? `${entry.sourceSpeaker}(对应${targetPlat}:${entry.targetName}${entry.targetId ? `/${entry.targetId}` : ''})`
    : `${entry.sourceSpeaker}(未映射)`;
  return `[${platTag}${scopeTag}] ${who}：${entry.text}`;
}

function buildPromptForSession(
  sessionKey        ,
  config                                               ,
  recentUserText        ,
  markInjected         ,
)                                                                     {
  const mode = getInjectMode(config);
  if (mode === 'off') {
    return { extraPrompt: '', matchedReason: 'off', entryCount: 0 };
  }
  const mappings = getMappingsForSession(sessionKey, config);
  const memories = memoryBySession.get(sessionKey) ?? [];
  if (!mappings.length && !memories.length) {
    return { extraPrompt: '', matchedReason: 'empty', entryCount: 0 };
  }
  const query = cleanText(recentUserText, 300).toLowerCase();
  const hasNewMemory = memories.some((item) => !item.injected);
  const topicHit = Boolean(query && CROSS_PLATFORM_TOPIC_RE.test(query));
  const mentionedMember = Boolean(
    query &&
      mappings.some((item) => {
        const candidates = [item.sourceName, item.targetName, ...item.aliases];
        return candidates.some((name) => name.length >= 1 && query.includes(name.toLowerCase()));
      }),
  );
  const matchedReason =
    mode === 'always'
      ? 'always'
      : hasNewMemory
        ? 'new_memory'
        : topicHit
          ? 'topic'
          : mentionedMember
            ? 'member'
            : '';
  if (!matchedReason) {
    return { extraPrompt: '', matchedReason: 'idle', entryCount: 0 };
  }
  const maxChars = getMaxPromptChars(config);
  const lines           = ['[跨端身份与同步记忆]'];
  if (mappings.length) {
    const mapSummary = mappings
      .slice(0, 8)
      .map((item) => `${PLATFORM_LABELS[item.sourcePlatform]}:${item.sourceName}=${formatTargetLabel(item)}`)
      .join('；');
    lines.push(`对照：${mapSummary}`);
  }
  const recent = memories.slice(-5).reverse();
  let used = lines.join('\n').length;
  const chosen                = [];
  for (const item of recent) {
    const line = `- ${buildSpeechDisplay(item)}`;
    if (used + line.length + 1 > maxChars) continue;
    lines.push(line);
    used += line.length + 1;
    chosen.push(item);
  }
  if (markInjected && chosen.length) {
    for (const item of chosen) {
      item.injected = true;
    }
  }
  const output = lines.join('\n').slice(0, maxChars);
  return { extraPrompt: output, matchedReason, entryCount: chosen.length };
}

function parseAddArgs(targetSessionKey        , rest        , defaultPlatform          )                         {
  const cleaned = rest.trim();
  if (!cleaned) return null;
  if (/[|｜]/.test(cleaned)) {
    const cols = cleaned.split(/[|｜]/).map((col) => col.trim());
    const maybePlat = normalizePlatform(cols[0]);
    if (cols.length >= 4 && maybePlat) {
      return parseMappingObject(
        {
          targetSessionKey,
          sourcePlatform: maybePlat,
          sourceScope: cols[1],
          sourceName: cols[2],
          targetName: cols[3],
          targetId: cols[4] ?? '',
        },
        'runtime',
      );
    }
    if (cols.length >= 3) {
      return parseMappingObject(
        {
          targetSessionKey,
          sourcePlatform: defaultPlatform,
          sourceScope: cols[0],
          sourceName: cols[1],
          targetName: cols[2],
          targetId: cols[3] ?? '',
        },
        'runtime',
      );
    }
    if (cols.length === 2) {
      return parseMappingObject(
        {
          targetSessionKey,
          sourcePlatform: defaultPlatform,
          sourceScope: '*',
          sourceName: cols[0],
          targetName: cols[1],
        },
        'runtime',
      );
    }
  }
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const firstPlat = normalizePlatform(tokens[0]);
  if (firstPlat && tokens.length >= 3) {
    if (tokens.length === 3) {
      return parseMappingObject(
        {
          targetSessionKey,
          sourcePlatform: firstPlat,
          sourceScope: '*',
          sourceName: tokens[1],
          targetName: tokens[2],
        },
        'runtime',
      );
    }
    return parseMappingObject(
      {
        targetSessionKey,
        sourcePlatform: firstPlat,
        sourceScope: tokens[1],
        sourceName: tokens[2],
        targetName: tokens[3],
        targetId: tokens[4] ?? '',
      },
      'runtime',
    );
  }
  if (tokens.length === 2) {
    return parseMappingObject(
      {
        targetSessionKey,
        sourcePlatform: defaultPlatform,
        sourceScope: '*',
        sourceName: tokens[0],
        targetName: tokens[1],
      },
      'runtime',
    );
  }
  if (tokens.length >= 3) {
    return parseMappingObject(
      {
        targetSessionKey,
        sourcePlatform: defaultPlatform,
        sourceScope: tokens[0],
        sourceName: tokens[1],
        targetName: tokens[2],
        targetId: tokens[3] ?? '',
      },
      'runtime',
    );
  }
  return null;
}

function handleMapCommand(ctx                , defaultPlatform          ) {
  const sessionKey = normalizeSessionKey(ctx.sessionKey);
  if (!sessionKey) {
    return { handled: true, reply: '当前会话标识无效，无法读写跨端身份映射。' };
  }
  const rawArgs = String(ctx.args ?? '').trim();
  const firstSpace = rawArgs.search(/\s+/);
  const sub = (firstSpace < 0 ? rawArgs : rawArgs.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace < 0 ? '' : rawArgs.slice(firstSpace + 1).trim();

  if (!sub || sub === 'list' || sub === '查看') {
    const platFilter = normalizePlatform(rest);
    const list = getMappingsForSession(sessionKey, ctx.config, platFilter);
    if (!list.length) {
      return {
        handled: true,
        reply: '本会话暂无跨端身份映射。可用：/xid add 平台|来源群|来源昵称|本群昵称（支持 qq/wechat/douyin/discord/telegram）。',
      };
    }
    const lines = list.map((item, idx) => {
      const aliasText = item.aliases.length ? `（别名：${item.aliases.join('、')}）` : '';
      return `${idx + 1}. [${PLATFORM_LABELS[item.sourcePlatform]}/${item.sourceScope}] ${item.sourceName}${aliasText} → ${formatTargetLabel(item)}`;
    });
    return { handled: true, reply: `本会话跨端映射（共 ${list.length} 条）：\n${lines.join('\n')}` };
  }

  if (sub === 'who' || sub === '查') {
    if (!rest) return { handled: true, reply: '用法：/xid who [平台] [来源群] 昵称' };
    let body = rest;
    let platFilter                = '';
    const firstTok = body.split(/\s+/)[0];
    const maybePlat = normalizePlatform(firstTok);
    if (maybePlat && body.length > firstTok.length) {
      platFilter = maybePlat;
      body = body.slice(firstTok.length).trim();
    }
    const scopeMatch = /^\[([^\]]{1,48})\]\s*(.+)$/.exec(body);
    const scope = scopeMatch ? scopeMatch[1] : '*';
    const target = scopeMatch ? scopeMatch[2].trim() : body;
    const list = getMappingsForSession(sessionKey, ctx.config);
    const hit = matchIdentityInList(list, platFilter, scope, target);
    if (!hit) {
      return { handled: true, reply: `未在本会话找到「${cleanText(target, 40)}」的跨端对应关系。` };
    }
    return {
      handled: true,
      reply: `已识别：[${PLATFORM_LABELS[hit.sourcePlatform]}/${hit.sourceScope}] ${hit.sourceName} 对应本会话成员 ${formatTargetLabel(hit)}。`,
    };
  }

  if (sub === 'add' || sub === '添加' || sub === 'bind' || sub === '绑定') {
    if (!canManage(ctx)) {
      return { handled: true, reply: '权限不足：仅管理员/主人可新增或修改跨端身份映射。' };
    }
    const parsed = parseAddArgs(sessionKey, rest, defaultPlatform);
    if (!parsed) {
      return {
        handled: true,
        reply: '格式不正确。用法：/xid add 平台|来源群或*|来源昵称[,别名]|目标昵称[|可选ID]',
      };
    }
    const key = mappingKeyOf(parsed);
    removedKeys.delete(key);
    runtimeMappings.set(key, parsed);
    return {
      handled: true,
      reply: `已绑定：[${PLATFORM_LABELS[parsed.sourcePlatform]}/${parsed.sourceScope}] ${parsed.sourceName} → ${formatTargetLabel(parsed)}。\n提示：如需重启后永久保留，请在控制台沙箱面板复制配置到「身份映射表」。`,
    };
  }

  if (sub === 'del' || sub === 'remove' || sub === '删除' || sub === 'unbind') {
    if (!canManage(ctx)) {
      return { handled: true, reply: '权限不足：仅管理员/主人可删除跨端身份映射。' };
    }
    if (!rest) return { handled: true, reply: '用法：/xid del [平台] 来源昵称' };
    let body = rest;
    let platFilter                = '';
    const firstTok = body.split(/\s+/)[0];
    const maybePlat = normalizePlatform(firstTok);
    if (maybePlat && body.length > firstTok.length) {
      platFilter = maybePlat;
      body = body.slice(firstTok.length).trim();
    }
    const scopeMatch = /^\[([^\]]{1,48})\]\s*(.+)$/.exec(body);
    const targetScope = scopeMatch ? cleanScope(scopeMatch[1]) : '*';
    const targetName = cleanText(scopeMatch ? scopeMatch[2] : body, 40).toLowerCase();
    const matches = getMappingsForSession(sessionKey, ctx.config, platFilter).filter(
      (item) =>
        (targetScope === '*' || item.sourceScope.toLowerCase() === targetScope.toLowerCase()) &&
        item.sourceName.toLowerCase() === targetName,
    );
    if (!matches.length) {
      return { handled: true, reply: `未找到可删除的映射：${cleanText(rest, 40)}` };
    }
    for (const item of matches) {
      const key = mappingKeyOf(item);
      runtimeMappings.delete(key);
      removedKeys.add(key);
    }
    return { handled: true, reply: `已移除本会话 ${matches.length} 条关于「${cleanText(targetName, 40)}」的映射。` };
  }

  return { handled: true, reply: '未知子命令。可用：/xid list | add | del | who' };
}

function handleSyncCommand(ctx                , defaultPlatform          ) {
  const sessionKey = normalizeSessionKey(ctx.sessionKey);
  if (!sessionKey) {
    return { handled: true, reply: '当前会话标识无效，无法同步跨端发言。' };
  }
  const parsed = parseSpeechLine(ctx.args, defaultPlatform);
  if (!parsed) {
    return {
      handled: true,
      reply: '格式不正确。用法：/xsync [平台] [来源群] 昵称：发言内容',
    };
  }
  const { entry, duplicate } = recordCrossSpeech(
    sessionKey,
    parsed.sourcePlatform,
    parsed.sourceScope,
    parsed.speaker,
    parsed.text,
    ctx.config,
  );
  if (duplicate) {
    return { handled: true, reply: `该条发言已在当前会话记忆中：${buildSpeechDisplay(entry)}` };
  }
  const summary = `跨端同步 ${buildSpeechDisplay(entry)}`.slice(0, 200);
  const reply = entry.matched
    ? `已同步到本会话记忆：${buildSpeechDisplay(entry)}`
    : `已同步到本会话记忆（未找到映射，可用 /xid add 补录）：${buildSpeechDisplay(entry)}`;
  const recordToHistory = ctx.config?.recordSyncToHistory !== false;
  return recordToHistory
    ? { handled: true, reply, recordToHistory: true, historySummary: summary }
    : { handled: true, reply };
}

function handleMemCommand(ctx                ) {
  const sessionKey = normalizeSessionKey(ctx.sessionKey);
  if (!sessionKey) {
    return { handled: true, reply: '当前会话标识无效，无法查看或清空记忆。' };
  }
  const rawArgs = String(ctx.args ?? '').trim();
  const firstSpace = rawArgs.search(/\s+/);
  const sub = (firstSpace < 0 ? rawArgs : rawArgs.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace < 0 ? '' : rawArgs.slice(firstSpace + 1).trim();

  if (sub === 'clear' || sub === '清空') {
    if (!canManage(ctx)) {
      return { handled: true, reply: '权限不足：仅管理员/主人可清空跨端同步记忆。' };
    }
    memoryBySession.delete(sessionKey);
    return { handled: true, reply: '已清空当前会话的跨端同步记忆。' };
  }

  let list = memoryBySession.get(sessionKey) ?? [];
  const platFilter = normalizePlatform(sub === 'list' || sub === '查看' ? rest.split(/\s+/)[0] : sub);
  if (platFilter) {
    list = list.filter((item) => item.sourcePlatform === platFilter);
  }
  if (!list.length) {
    return { handled: true, reply: '当前会话暂无已同步的跨端发言。可用 /xsync [平台] [来源群] 昵称：内容 记录。' };
  }
  const countToken = rest.split(/\s+/).find((t) => /^\d+$/.test(t)) || (/^\d+$/.test(sub) ? sub : '');
  const limit = countToken ? Math.min(30, Math.max(1, Number(countToken))) : 10;
  const shown = list.slice(-limit);
  const lines = shown.map((item, idx) => `${idx + 1}. ${buildSpeechDisplay(item)}`);
  return {
    handled: true,
    reply: `当前会话跨端记忆（显示最近 ${shown.length}/${list.length} 条）：\n${lines.join('\n')}`,
  };
}

function renderPanelHtml()         {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>跨端身份与记忆桥</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 16px;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: #0f172a; color: #e2e8f0;
  }
  h2 { margin: 0 0 6px; font-size: 16px; color: #f8fafc; }
  h3 { margin: 0 0 8px; font-size: 14px; color: #bae6fd; }
  .muted { color: #94a3b8; font-size: 12px; margin: 0 0 12px; }
  .card {
    background: #1e293b; border: 1px solid #334155;
    border-radius: 10px; padding: 12px; margin-bottom: 12px;
  }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  input, textarea, select {
    background: #0f172a; color: #f1f5f9;
    border: 1px solid #334155; border-radius: 6px;
    padding: 6px 8px; font: inherit;
  }
  input, select { flex: 1; min-width: 110px; }
  textarea { width: 100%; min-height: 76px; resize: vertical; }
  button {
    background: #2563eb; color: #fff; border: 0;
    border-radius: 6px; padding: 6px 12px; cursor: pointer; font: inherit;
  }
  button.secondary { background: #334155; color: #e2e8f0; }
  button.danger { background: #b91c1c; color: #fff; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border-bottom: 1px solid #334155; padding: 6px; text-align: left; }
  pre {
    background: #0f172a; border: 1px solid #334155;
    border-radius: 6px; padding: 8px; white-space: pre-wrap;
    margin: 6px 0 0; font-size: 12px; max-height: 180px; overflow: auto;
  }
  .status { font-size: 12px; color: #6ee7b7; min-height: 18px; }
</style>
</head>
<body>
  <h2>跨端身份与记忆桥（QQ / 微信 / 抖音 / Discord / Telegram）</h2>
  <p class="muted">按目标会话严格隔离管理身份对照与同步记忆；零网络、零文件系统权限。</p>
  <div id="status" class="status"></div>

  <div class="card">
    <h3>1. 添加跨端身份映射</h3>
    <div class="row">
      <input id="mTarget" placeholder="目标会话（如 qq:group:1001 / wx:2001 / tg:-100123 / ds:999）" />
      <select id="mPlat">
        <option value="douyin">抖音 (douyin)</option>
        <option value="wechat">微信 (wechat)</option>
        <option value="discord">Discord (discord)</option>
        <option value="telegram">Telegram (telegram)</option>
        <option value="qq">QQ (qq)</option>
        <option value="ext">其他通道 (ext)</option>
      </select>
      <input id="mScope" placeholder="来源群/频道（* 为全部）" value="*" />
    </div>
    <div class="row">
      <input id="mSrcName" placeholder="来源昵称,别名1,别名2" />
      <input id="mTgtName" placeholder="目标称呼" />
      <input id="mTgtId" placeholder="目标ID（可选）" />
      <button id="btnAdd">保存映射</button>
    </div>
    <div id="mapTable"></div>
    <div class="row" style="margin-top:8px">
      <button id="btnCopyCfg" class="secondary">复制持久化配置文本</button>
      <button id="btnRefresh" class="secondary">刷新状态</button>
    </div>
    <pre id="cfgOut"></pre>
  </div>

  <div class="card">
    <h3>2. 批量导入跨平台发言</h3>
    <div class="row">
      <input id="iTarget" placeholder="目标会话（如 qq:group:1001）" />
      <select id="iPlat">
        <option value="douyin">默认来源：抖音</option>
        <option value="wechat">默认来源：微信</option>
        <option value="discord">默认来源：Discord</option>
        <option value="telegram">默认来源：Telegram</option>
        <option value="qq">默认来源：QQ</option>
      </select>
      <input id="iScope" placeholder="默认来源群（* 为全部）" value="*" />
    </div>
    <textarea id="iText" placeholder="每行一条，格式：[来源群] 成员昵称：发言内容&#10;也可在行首写平台名：&#10;ds #general Alice：晚上开会&#10;tg -100123 Bob：看下新链接"></textarea>
    <div class="row" style="margin-top:8px">
      <button id="btnImport">导入到该会话记忆</button>
      <button id="btnPreview" class="secondary">预览唤醒注入</button>
      <button id="btnClear" class="danger">清空该会话记忆</button>
    </div>
    <pre id="memOut">暂无记录</pre>
  </div>

<script>
  let seq = 0;
  const pending = new Map();
  window.addEventListener('message', (ev) => {
    const d = ev.data || {};
    if (d.type === 'hakimi-ext-result' && pending.has(d.reqId)) {
      pending.get(d.reqId)(d);
      pending.delete(d.reqId);
    }
  });
  function callAction(action, payload) {
    return new Promise((resolve) => {
      const reqId = 'r_' + (++seq);
      pending.set(reqId, resolve);
      window.parent.postMessage({ type: 'hakimi-ext-action', reqId, action, payload: payload || {} }, '*');
    });
  }
  function setStatus(msg) {
    document.getElementById('status').textContent = msg;
  }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  async function load() {
    const res = await callAction('getState', {});
    if (!res.ok) { setStatus(res.error || '加载失败'); return; }
    const data = res.result || {};
    const maps = Array.isArray(data.mappings) ? data.mappings : [];
    const table = document.getElementById('mapTable');
    if (!maps.length) {
      table.innerHTML = '<p class="muted">暂无映射，请上方添加。</p>';
    } else {
      table.innerHTML = '<table><tr><th>目标会话</th><th>来源平台</th><th>来源群</th><th>来源名</th><th>目标称呼</th><th>操作</th></tr>' +
        maps.map((m) =>
          '<tr><td>' + esc(m.targetSessionKey) + '</td><td>' + esc(m.sourcePlatform) + '</td><td>' +
          esc(m.sourceScope) + '</td><td>' + esc([m.sourceName].concat(m.aliases || []).join(', ')) +
          '</td><td>' + esc(m.targetName + (m.targetId ? ' (' + m.targetId + ')' : '')) + '</td><td>' +
          '<button class="danger" data-del="' + esc(m.key) + '">删除</button></td></tr>'
        ).join('') + '</table>';
      table.querySelectorAll('button[data-del]').forEach((btn) => {
        btn.onclick = async () => {
          const r = await callAction('removeMapping', { key: btn.dataset.del });
          setStatus(r.ok && r.result?.ok ? '已删除映射' : (r.result?.error || '删除失败'));
          load();
        };
      });
    }
    document.getElementById('cfgOut').textContent = data.mappingsText || '# 暂无持久化配置';
    const mem = data.memorySummary || {};
    const lines = Object.keys(mem).map((sk) => '[' + sk + '] ' + mem[sk].count + ' 条');
    document.getElementById('memOut').textContent = lines.length ? lines.join('\n') : '暂无同步记忆';
    window.parent.postMessage({ type: 'hakimi-ext-resize', height: Math.min(1100, Math.max(540, document.body.scrollHeight + 24)) }, '*');
  }
  document.getElementById('btnAdd').onclick = async () => {
    const r = await callAction('saveMapping', {
      targetSessionKey: document.getElementById('mTarget').value,
      sourcePlatform: document.getElementById('mPlat').value,
      sourceScope: document.getElementById('mScope').value,
      sourceName: document.getElementById('mSrcName').value,
      targetName: document.getElementById('mTgtName').value,
      targetId: document.getElementById('mTgtId').value,
    });
    setStatus(r.ok && r.result?.ok ? '映射已保存' : (r.result?.error || '保存失败'));
    load();
  };
  document.getElementById('btnImport').onclick = async () => {
    const r = await callAction('importMessages', {
      targetSessionKey: document.getElementById('iTarget').value,
      sourcePlatform: document.getElementById('iPlat').value,
      sourceScope: document.getElementById('iScope').value,
      rawText: document.getElementById('iText').value,
    });
    setStatus(r.ok && r.result?.ok ? ('已导入 ' + r.result.imported + ' 条，跳过重复 ' + r.result.duplicates + ' 条') : (r.result?.error || '导入失败'));
    load();
  };
  document.getElementById('btnPreview').onclick = async () => {
    const r = await callAction('previewPrompt', {
      targetSessionKey: document.getElementById('iTarget').value,
      recentUserText: '跨端那边刚才说了什么',
    });
    document.getElementById('memOut').textContent = r.ok && r.result?.extraPrompt ? r.result.extraPrompt : '（当前无注入内容）';
  };
  document.getElementById('btnClear').onclick = async () => {
    const r = await callAction('clearSessionMemory', {
      targetSessionKey: document.getElementById('iTarget').value,
    });
    setStatus(r.ok && r.result?.ok ? '已清空该会话记忆' : (r.result?.error || '清空失败'));
    load();
  };
  document.getElementById('btnCopyCfg').onclick = async () => {
    const text = document.getElementById('cfgOut').textContent;
    if (navigator.clipboard && text) {
      await navigator.clipboard.writeText(text).catch(() => {});
      setStatus('已复制，请粘贴到插件设置的「身份映射表」中持久化保存');
    }
  };
  document.getElementById('btnRefresh').onclick = load;
  load();
<\/script>
</body>
</html>`;
}

export default {
  id: 'cross-platform-identity-bridge',
  name: '跨端身份与记忆桥',
  description: '维护 QQ、微信、抖音、Discord、Telegram 之间的跨端身份映射，将跨平台发言按会话严格隔离同步并智能注入记忆上下文。',
  version: '1.0.0',
  module: 'channels',
  capsuleId: 'cross-platform-identity-bridge',
  capsuleLabel: '跨端记忆桥',
  menuGroup: '跨端桥接',
  menuAliases: ['跨端映射', '跨端记忆', '抖音映射', '微信桥', 'DS桥', 'TG桥'],
  capabilities: [],
  menuCommands: [
    { cmd: '/xid', usage: '/xid [list|add|del|who ...]', desc: '管理 QQ/微信/抖音/DS/TG 跨端身份映射', scope: 'all' },
    { cmd: '/xsync', usage: '/xsync [平台] [来源群] 昵称：发言内容', desc: '将一条跨平台发言同步到当前会话记忆', scope: 'all' },
    { cmd: '/xmem', usage: '/xmem [list [平台|数量]|clear]', desc: '查看或清空当前会话已同步的跨端记忆', scope: 'all' },
  ],
  settings: [
    {
      key: 'mappingsText',
      label: '身份映射表（每行：目标会话 | 来源平台 | 来源群或* | 来源昵称[,别名] | 目标称呼 | 可选ID）',
      type: 'textarea',
      default: '',
    },
    {
      key: 'injectMode',
      label: '唤醒记忆注入策略',
      type: 'select',
      default: 'smart',
      options: [
        { label: '智能按新记录/话题/成员名注入（省 Token）', value: 'smart' },
        { label: '每次唤醒都注入本会话跨端记忆', value: 'always' },
        { label: '关闭自动注入（仅命令查询）', value: 'off' },
      ],
    },
    {
      key: 'autoCaptureOnMessage',
      label: '在 onMessage 收到跨端消息时自动按映射同步（零阻塞）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'maxMemoryPerSession',
      label: '每个会话保留的跨端发言条数',
      type: 'number',
      default: DEFAULT_MAX_MEMORY,
      min: 5,
      max: 60,
      step: 1,
    },
    {
      key: 'maxPromptChars',
      label: '单次注入提示词字数上限（最高 500）',
      type: 'number',
      default: DEFAULT_MAX_PROMPT_CHARS,
      min: 150,
      max: MAX_HOST_EXTRA_PROMPT,
      step: 10,
    },
    {
      key: 'recordSyncToHistory',
      label: '/xsync 时同时记入当前会话近期历史（0-Token）',
      type: 'boolean',
      default: true,
    },
    {
      key: 'allowNonOwnerManage',
      label: '允许非主人成员执行映射增删与记忆清空',
      type: 'boolean',
      default: false,
    },
  ],
  commands: {
    '/xid': (ctx                ) => handleMapCommand(ctx, 'douyin'),
    '/xsync': (ctx                ) => handleSyncCommand(ctx, 'douyin'),
    '/xmem': (ctx                ) => handleMemCommand(ctx),
    '/dy-map': (ctx                ) => handleMapCommand(ctx, 'douyin'),
    '/dy-sync': (ctx                ) => handleSyncCommand(ctx, 'douyin'),
    '/dy-mem': (ctx                ) => handleMemCommand(ctx),
  },
  hooks: {
    onMessage: (ctx         ) => {
      if (ctx.config?.autoCaptureOnMessage === false) {
        return {};
      }
      const sessionKey = normalizeSessionKey(ctx.sessionKey);
      if (!sessionKey) return {};
      const rawText = String(ctx.text ?? '').trim();
      if (!rawText || rawText.startsWith('/')) return {};
      const platform = detectPlatformFromSession(sessionKey);
      const scope = extractScopeFromSession(sessionKey);
      const explicitSpeaker = cleanText(ctx.senderName, 60);
      const parsed = explicitSpeaker
        ? { sourcePlatform: platform, sourceScope: scope, speaker: explicitSpeaker, text: cleanText(rawText, MAX_SPEECH_LEN) }
        : parseSpeechLine(rawText, platform, scope);
      if (!parsed || !parsed.speaker || !parsed.text) return {};
      const targets = matchTargetsForIncoming(ctx.config, sessionKey, platform, parsed.sourceScope, parsed.speaker);
      for (const hit of targets) {
        recordCrossSpeech(hit.targetSessionKey, platform, parsed.sourceScope, parsed.speaker, parsed.text, ctx.config);
      }
      return {};
    },
    onBeforeWake: (ctx      ) => {
      const sessionKey = normalizeSessionKey(ctx.sessionKey);
      if (!sessionKey) return {};
      const { extraPrompt } = buildPromptForSession(
        sessionKey,
        ctx.config,
        String(ctx.recentUserText ?? ''),
        true,
      );
      return extraPrompt ? { extraPrompt } : {};
    },
  },
  setupGuide: ({ config }) => {
    const mappings = getEffectiveMappings(config);
    let totalMem = 0;
    for (const list of memoryBySession.values()) totalMem += list.length;
    return {
      title: '跨端身份与记忆桥',
      summary: '支持 QQ、微信、抖音、Discord、Telegram 之间的身份对照与跨端发言同步。',
      notice: '说明：QQ/微信经由 onMessage 自动跨端同步；Discord/Telegram 在接入扩展钩子时自动同步，亦支持命令/面板导入；抖音因当前宿主未派发实时消息事件，默认通过命令/面板导入并预留 douyin: 透传兼容。',
      panelAction: 'renderPanel',
      panelTitle: '跨端身份与记忆桥',
      panelHeight: 700,
      checks: [
        {
          id: 'mappings',
          label: '已加载跨端映射',
          status: mappings.length ? 'ok' : 'warn',
          detail: mappings.length ? `共 ${mappings.length} 条映射` : '尚未配置映射，请在面板添加或填写设置项',
        },
        {
          id: 'memory',
          label: '已缓存跨端记忆',
          status: totalMem ? 'ok' : 'info',
          detail: `当前内存共 ${totalMem} 条，覆盖 ${memoryBySession.size} 个目标会话`,
        },
      ],
      steps: [
        { title: '配置跨端映射', detail: '支持 6 列文本（目标会话 | 来源平台 | 来源群 | 来源昵称[,别名] | 目标称呼 | 可选ID），兼容 5 列旧格式（默认抖音）与 JSON 数组。' },
        { title: '同步跨端发言', detail: '支持 onMessage 实时跨端捕获、/xsync 命令手动同步，以及面板批量导入。' },
      ],
    };
  },
  actions: {
    getState: {
      label: '读取当前映射与记忆状态',
      hidden: true,
      run: ({ config }) => {
        const mappings = getEffectiveMappings(config);
        const memorySummary                                                    = {};
        for (const [sk, list] of memoryBySession.entries()) {
          memorySummary[sk] = {
            count: list.length,
            latest: list.length ? buildSpeechDisplay(list[list.length - 1]) : '',
          };
        }
        return {
          ok: true,
          mappings: mappings.map((item) => ({ ...item, key: mappingKeyOf(item) })),
          mappingsText: formatMappingsText(mappings),
          memorySummary,
        };
      },
    },
    saveMapping: {
      label: '新增或更新身份映射',
      hidden: true,
      run: ({ config, payload }) => {
        const parsed = parseMappingObject(payload, 'runtime');
        if (!parsed) {
          return { ok: false, error: '请填写有效的目标会话、来源昵称和目标称呼。' };
        }
        const key = mappingKeyOf(parsed);
        removedKeys.delete(key);
        runtimeMappings.set(key, parsed);
        return {
          ok: true,
          mapping: { ...parsed, key },
          mappingsText: formatMappingsText(getEffectiveMappings(config)),
        };
      },
    },
    removeMapping: {
      label: '删除身份映射',
      hidden: true,
      run: ({ config, payload }) => {
        const key = cleanText(payload?.key, 240).toLowerCase();
        if (!key) return { ok: false, error: '缺少映射键。' };
        runtimeMappings.delete(key);
        removedKeys.add(key);
        return {
          ok: true,
          mappingsText: formatMappingsText(getEffectiveMappings(config)),
        };
      },
    },
    importMessages: {
      label: '批量导入跨平台聊天记录',
      hidden: true,
      run: ({ config, payload }) => {
        const targetSessionKey = normalizeSessionKey(payload?.targetSessionKey ?? payload?.qqSessionKey);
        if (!targetSessionKey) {
          return { ok: false, error: '请填写有效的目标会话（如 qq:group:1001 / wechat:group:2001 / tg:-100123 / ds:999）。' };
        }
        const defaultPlat = normalizePlatform(payload?.sourcePlatform ?? 'douyin') || 'douyin';
        const fallbackScope = cleanScope(payload?.sourceScope ?? payload?.douyinScope ?? '*');
        const rawText = String(payload?.rawText ?? '');
        let imported = 0;
        let duplicates = 0;
        let skipped = 0;
        for (const rawLine of rawText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const parsed = parseSpeechLine(line, defaultPlat, fallbackScope);
          if (!parsed) {
            skipped += 1;
            continue;
          }
          const res = recordCrossSpeech(
            targetSessionKey,
            parsed.sourcePlatform,
            parsed.sourceScope,
            parsed.speaker,
            parsed.text,
            config,
          );
          if (res.duplicate) duplicates += 1;
          else imported += 1;
        }
        return { ok: true, targetSessionKey, imported, duplicates, skipped };
      },
    },
    clearSessionMemory: {
      label: '清空指定会话记忆',
      hidden: true,
      run: ({ payload }) => {
        const targetSessionKey = normalizeSessionKey(payload?.targetSessionKey ?? payload?.qqSessionKey);
        if (!targetSessionKey) return { ok: false, error: '请填写有效的目标会话。' };
        memoryBySession.delete(targetSessionKey);
        return { ok: true, targetSessionKey };
      },
    },
    previewPrompt: {
      label: '预览唤醒注入上下文',
      hidden: true,
      run: ({ config, payload }) => {
        const targetSessionKey = normalizeSessionKey(payload?.targetSessionKey ?? payload?.qqSessionKey);
        if (!targetSessionKey) return { ok: false, error: '请填写有效的目标会话。' };
        const result = buildPromptForSession(
          targetSessionKey,
          config,
          cleanText(payload?.recentUserText, 200),
          false,
        );
        return { ok: true, ...result };
      },
    },
    renderPanel: {
      label: '渲染控制台内嵌沙箱面板',
      hidden: true,
      run: () => ({ ok: true, html: renderPanelHtml() }),
    },
  },
}                 ;
