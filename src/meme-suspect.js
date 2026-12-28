/**
 * 通用「疑似梗」识别、分级检索计划（本地 slang -> 完整原话+梗 -> 原话/缩写 -> 实体名）与接梗引导模块
 * (src/meme-suspect.js)
 *
 * 设计目标：
 * - 不依赖事后把每个新梗塞进黑话库：对短句、复读、疑似台词、「人名/尊称 + 突发或异常动作」、可疑缩写/代号，
 *   即使原话没出现「梗」字也识别为「疑似梗」；
 * - 严格规定检索降级顺序：先查本地 slang -> 再查联网「"完整原话" 是什么梗」 -> 查不到再查「原话 / 缩写」 -> 最后才查「人名 / 实体名」；
 * - 命中梗直接顺着接话互动，不一本正经按字面解释；查不到则正常回答或自然问一句，绝不装懂硬编。
 */
const DEFAULT_SELF_FILLERS = new Set(['哈基米', '基米', '猫猫', '小猫', '本猫', '本喵']);
const EXPLICIT_MEME_ASK_RE = /(?:什么梗|啥梗|是梗吗|不是梗吗|懂这个梗|接梗|啥黑话|什么黑话|空耳|谐音梗|定型文|名场面)/i;
const FOLLOWUP_CORRECTION_ONLY_RE = /^[？?\s，,。.]*(?:这|那)?(?:不)?(?:是|算)(?:个|一个)?梗(?:吗|吧|啊|呀|嘛|呢)?[？?！!~～]*$|^[？?\s]*(?:你)?(?:没懂|不懂|不知道)(?:这|那)?(?:个)?梗[？?！!吗吧啊]*$|^[？?\s]*接梗[啊呀嘛吧！!]*$/i;
const EXPLICIT_MEME_TRAILING_RE = /[，,\s]*(?:这是什么梗|是什么梗|啥梗啊|啥梗|什么梗|是什么意思|啥意思啊|啥意思|什么意思|是梗吗|不是梗吗|出自哪里|出自哪)[？?！!~～啊呀呢吧嘛]*$/i;
// 常见日常英语单词与技术名词白名单（排除误判为拼音首字母缩写梗）
const COMMON_NON_MEME_ASCII = new Set([
    'ok',
    'okay',
    'yes',
    'no',
    'hi',
    'hey',
    'hello',
    'bye',
    'thx',
    'thanks',
    'thank',
    'sorry',
    'please',
    'good',
    'nice',
    'cool',
    'great',
    'fine',
    'well',
    'haha',
    'lol',
    'wow',
    'omg',
    'wtf',
    'afk',
    'brb',
    'morning',
    'night',
    'today',
    'tomorrow',
    'music',
    'video',
    'image',
    'photo',
    'voice',
    'audio',
    'file',
    'admin',
    'owner',
    'group',
    'private',
    'wechat',
    'bilibili',
    'douyin',
    'weibo',
    'zhihu',
    'steam',
    'python',
    'node',
    'nodejs',
    'script',
    'github',
    'gitlab',
    'google',
    'apple',
    'iphone',
    'ipad',
    'macos',
    'linux',
    'ubuntu',
    'windows',
    'docker',
    'sqlite',
    'redis',
    'mysql',
    'nginx',
    'claude',
    'gemini',
    'openai',
    'codex',
    'deepseek',
    'qwen',
    'model',
    'token',
    'quota',
    'error',
    'debug',
    'check',
    'test',
    'ping',
    'pong',
    'start',
    'stop',
    'close',
    'open',
    'reset',
    'clear',
    'reload',
    'update',
    'status',
    'sleep',
    'awake',
    'happy',
    'tired',
    'busy',
    'lunch',
    'dinner',
    'coffee',
    'anime',
    'manga',
    'game',
    'valorant',
    'csgo',
    'dota',
    'minecraft',
    'genshin',
    'http',
    'https',
    'json',
    'yaml',
    'html',
    'css',
    'api',
    'mcp',
    'cli',
    'sdk',
    'url',
    'uid',
    'pid',
    'cpu',
    'gpu',
    'ram',
    'ssd',
    'usb',
    'wifi',
    'vpn',
    'pdf',
    'zip',
    'mp3',
    'mp4',
    'png',
    'jpg',
    'jpeg',
    'gif',
    'webp',
    'wav',
    'tts',
    'asr',
    'ocr',
    'llm',
    'trpg',
    'coc',
    'dnd',
    'san',
]);
// 日常寒暄、纯情绪语气词、普通起居状态、明确工具指令（含前导/尾随昵称呼语如“早安呀小猫～”“晚安猫猫”，严禁误判为疑似梗）
const MUNDANE_CHITCHAT_EXACT_RE = /^(?:(?:小猫|猫猫|猫咪|喵喵|哈基米|宝宝|宝子|主人|大家|各位)[，,、\s]*)?(?:早|早安|早上好|午安|中午好|下午好|晚上好|晚安|安安|睡了|先睡了|睡觉去了|我睡了|困了|好困|起床了|醒了|刚醒|下班了|放学了|下课了|到家了|出门了|回来了|吃饱了|吃完饭了|开饭了|吃饭去了|先忙了|忙完了|洗澡去了|去洗澡了|洗完澡了|你好|您好|嗨|哈喽|在吗|在不在|还在吗|人呢|出来聊|干嘛呢|在干嘛|你在干嘛|忙吗|吃了吗|吃饭了吗|睡了吗|好的|好滴|好嘞|行吧|可以|没问题|收到|明白|知道了|懂了|了解|谢谢|多谢|感谢|辛苦了|辛苦啦|没事|没关系|不用了|算了|嗯+|哦+|噢+|啊+|呃+|唔+|哈哈+|嘿嘿+|嘻嘻+|呵呵+|呜呜+|嘤嘤+|笑死|笑晕|确实|真的吗|真的假的|是吗|对吧|对啊|不是吧|不会吧|为什么|怎么了|咋了|怎么回事|啥情况|什么情况|几点了|今天星期几|今天几号)[呀啊呢吧啦嘛喔哦喵~～！!。，,、?？….\s]*(?:(?:小猫|猫猫|猫咪|喵喵|哈基米|宝宝|宝子|主人|大家|各位)[呀啊呢吧啦嘛喔哦喵~～！!。?？….]*)?$/i;
const MUNDANE_DAILY_STATUS_RE = /(?:外面|今天|这儿|这边|家里|公司|学校|路上)?(?:下雨|下雪|刮风|打雷|出太阳|降温|好冷|好热|停电|断网|堵车|迟到)了[呀啊呢吧啦~～！!。]*$|^(?:外卖|快递|车|地铁|公交|饭|菜)(?:到了|来了|好了)[呀啊呢吧啦~～！!。]*$/i;
const TASK_OR_COMMAND_RE = /^(?:[/!！.。][A-Za-z\u4e00-\u9fa5]|(?:帮我|请你?|麻烦|给我|替我|能不能|可以帮|试着)(?:查|搜|找|看|算|写|改|画|发|念|读|翻译|总结|解释|分析|生成|设置|提醒|撤回|转|存|收))|(?:https?:\/\/|\bBV[0-9A-Za-z]{10}\b|\bav\d{4,}\b|```)/i;
const FIRST_SECOND_PERSON_DAILY_RE = /^(?:我(?:今天|昨天|明天|刚才|刚刚|现在|等下|待会|一会|要去|准备|打算|先去|还在|已经|有点|好累|好饿|好困|好烦|不想|想吃|想去|买了|吃了|看了|觉得|以为)|你(?:今天|刚才|刚刚|现在|觉得|喜欢|能不能|可以|怎么|为什么|知道|认识|吃过|看过|玩过|听过)|咱们(?:今天|明天|待会|一起))/;
// 经典戏剧化台词/网络句式（即便含第一/二人称也属于高频抛梗）
const DRAMATIC_QUOTE_TEMPLATE_RE = /(?:告诉[\u4e00-\u9fa5A-Za-z0-9]{1,5}我想|你已有取死之道|臣妾做不到|三年之期已到|恭迎[\u4e00-\u9fa5]{1,5}|全体起立|优势在我|汗流浃背|大脑旋转|那很有生活|何意味|并非[\u4e00-\u9fa5]{1,4}|孩子们[\u4e00-\u9fa5，, ]{1,10}|真是害苦了|已老实|包的(?:兄弟)?|又幻想了|谁家好人|补药啊|燃尽了|丸辣|完辣|道心破碎|食不食油饼|你干嘛哎哟|马什么梅|泰裤辣|尊嘟假嘟|哈基[\u4e00-\u9fa5]{1,6}|南北绿豆|叮咚鸡|曼波|耄耋)/i;
// 「人名/尊称/圈内代号 + 突发或异常动作/事件」
const HONORIFIC_ENTITY_PREFIX = '([\\u4e00-\\u9fa5A-Za-z0-9]{1,6}?(?:神|哥|姐|爷|皇|帝|王|圣|仙|仙人|总|老师|师傅|老板|教练|队长|主播|选手|大人|老祖|真君)|(?:老|阿|小|牢|大)[\\u4e00-\\u9fa5A-Za-z0-9]{1,3})';
const ABNORMAL_OR_SUDDEN_EVENT_SUFFIX = '(?:今天|今晚|昨晚|刚刚|刚才|怎么|咋|又|居然|竟然|突然|真的|终于|也|都)*(?:开播|下播|复播|播|塌房|复活|倒|寄|炸|爆|急|红温|破防|滑跪|发力|尽|隐身|醒|哭|笑|赢麻|杀疯|被斩杀|被封|被抬走|肘击|坠机|翻车|退网|道歉|回应|锐评|点名|开庭|进去|出狱|夺冠|退役|转会|官宣|分手|结婚|离婚|凉|火|出圈|整活|来活|开团|破大防|红温了|开播了|塌房了|复活了|发力了|倒了|寄了|急了|滑跪了|炸了|爆了|杀疯了|赢麻了|翻车了|退网了|夺冠了|退役了)[了啦呀啊呢嘛!！?？~～]*$';
const ENTITY_ABNORMAL_EVENT_RE = new RegExp(`^${HONORIFIC_ENTITY_PREFIX}${ABNORMAL_OR_SUDDEN_EVENT_SUFFIX}`, 'i');
// 普通专名/ID（无尊称后缀，如 ZmjjKK开播了 / cxy0714红温了 / 某某塌房了）+ 高信号直播/电竞/吃瓜事件词
const NAMED_ID_SUDDEN_EVENT_RE = /^([\u4e00-\u9fa5A-Za-z0-9_]{2,10}?)(?:今天|今晚|昨晚|刚刚|刚才|怎么|咋|又|居然|竟然|突然)*(?:开播了|下播了|复播了|塌房了|红温了|破防了|滑跪了|发力了|复活了|坠机了|被肘击了|翻车了|退网了|开庭了|夺冠了|退役了|杀疯了|赢麻了|被封了|被抬走了|被斩杀了|燃尽了|尽了|寄了)[！!？?~～啊呀呢啦]*$/i;
const PRONOUN_OR_GENERIC_SUBJECT_RE = /^(?:我|你|他|她|它|我们|你们|他们|大家|别人|有人|群主|管理员|今天|昨天|刚才|刚刚|现在|这里|那边|外面|家里|电脑|手机|网络|服务器|系统|程序|代码)$/;
function stripWrappingQuotesAndPunct(s) {
    return String(s || '')
        .replace(/^[\s「『“"‘'【(（]+|[\s」』”"’'】)）。，,！!？?~～…]+$/g, '')
        .trim();
}
/**
 * 清洗单条聊天文本以用于疑似梗判定与查梗词提取。
 */
export function cleanSuspectedMemePhrase(rawText, { selfNames = [] } = {}) {
    let s = String(rawText ?? '')
        .replace(/\[CQ:[^\]]*\]/gi, ' ')
        .replace(/\[(?:引用|回复)[^\]]*\]/g, ' ')
        .replace(/\[@[^\]]*\]/g, ' ')
        .replace(/\[(?:图片|动画表情|语音|视频|文件|分享卡片|音乐分享|合并转发|转发消息|拍一拍|新人入群)[^\]]*\]/g, ' ')
        .replace(/\[[^\[\]\n]{1,24}(?:收藏集|表情包|装扮|动态表情)_[^\[\]\n]{1,16}\]/g, ' ')
        .replace(/\[表情[^\]]*\]/g, ' ')
        .replace(/(?:^|\s)@[\w\u4e00-\u9fa5.-]{1,20}\s*/g, ' ')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!s)
        return { phrase: '', rawCleaned: '', hadExplicitMemeSuffix: false, isQuotedLine: false };
    const isQuotedLine = /^[「『“"][^」』”"\n]{2,24}[」』”"]$/.test(s);
    // 仅当机器人自称作为句首/句尾呼语（带空格或标点分隔）出现时剥离，保留“哈基米南北绿豆”等梗本体
    const selfList = new Set([...DEFAULT_SELF_FILLERS]);
    for (const n of Array.isArray(selfNames) ? selfNames : []) {
        const cleanN = String(n || '').trim();
        if (cleanN.length >= 2)
            selfList.add(cleanN);
    }
    for (const name of selfList) {
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const leadRe = new RegExp(`^${esc}(?:[，,、:：\\s]+)`, 'i');
        const tailRe = new RegExp(`(?:[，,、\\s]+)${esc}[呀啊呢吧啦嘛~～！!?？]*$`, 'i');
        if (leadRe.test(s) && s.replace(leadRe, '').trim().length >= 2) {
            s = s.replace(leadRe, '').trim();
        }
        if (tailRe.test(s) && s.replace(tailRe, '').trim().length >= 2) {
            s = s.replace(tailRe, '').trim();
        }
    }
    const rawCleaned = s;
    const hadExplicitMemeSuffix = EXPLICIT_MEME_TRAILING_RE.test(s);
    if (hadExplicitMemeSuffix) {
        const stripped = s.replace(EXPLICIT_MEME_TRAILING_RE, '').trim();
        if (stripped.length >= 2)
            s = stripped;
    }
    const phrase = stripWrappingQuotesAndPunct(s);
    return { phrase, rawCleaned, hadExplicitMemeSuffix, isQuotedLine };
}
/**
 * 提取短语中的可疑缩写/代号（如 `kskbl` / `cxy0714`）与人名/实体名（如 `康神` / `老默`）。
 */
export function extractMemeEntityAndAbbrev(phrase) {
    const clean = stripWrappingQuotesAndPunct(phrase);
    if (!clean)
        return { abbrevHint: '', entityHint: '' };
    let abbrevHint = '';
    const asciiTokens = clean.match(/\b[A-Za-z][A-Za-z0-9_]{2,11}\b/g) || [];
    for (const tok of asciiTokens) {
        const lower = tok.toLowerCase();
        if (COMMON_NON_MEME_ASCII.has(lower))
            continue;
        // 典型拼音首字母缩写（全辅音或无常规英语元音结构，如 kskbl/xswl/yyds/nbcs/gkd）或字母+数字圈内ID（如 u1s1/cxy0714）
        const hasDigit = /\d/.test(lower);
        const vowelCount = (lower.match(/[aeiou]/g) || []).length;
        const isConsonantHeavy = vowelCount === 0 || (lower.length >= 4 && vowelCount * 3 < lower.length);
        const isAllLowerOrId = tok === lower || hasDigit || /[A-Z].*[A-Z]/.test(tok);
        if (hasDigit || isConsonantHeavy || (isAllLowerOrId && clean === tok)) {
            abbrevHint = tok;
            break;
        }
    }
    let entityHint = '';
    const mHonor = ENTITY_ABNORMAL_EVENT_RE.exec(clean);
    if (mHonor && mHonor[1]) {
        entityHint = mHonor[1].trim();
    }
    else {
        const mNamed = NAMED_ID_SUDDEN_EVENT_RE.exec(clean);
        if (mNamed && mNamed[1] && !PRONOUN_OR_GENERIC_SUBJECT_RE.test(mNamed[1])) {
            entityHint = mNamed[1].trim();
        }
        else {
            const mTell = /告诉([\u4e00-\u9fa5A-Za-z0-9]{2,5})我/.exec(clean);
            if (mTell && mTell[1]) {
                entityHint = mTell[1].trim();
            }
            else {
                const mPrefixHonor = /^([\u4e00-\u9fa5A-Za-z0-9]{1,5}(?:神|哥|姐|爷|皇|帝|王|圣|仙|总|老师|师傅|教练|队长)|(?:老|阿|小|牢)[\u4e00-\u9fa5A-Za-z0-9]{1,3})(?=[\u4e00-\u9fa5]{2,})/.exec(clean);
                if (mPrefixHonor && mPrefixHonor[1] && !PRONOUN_OR_GENERIC_SUBJECT_RE.test(mPrefixHonor[1])) {
                    entityHint = mPrefixHonor[1].trim();
                }
            }
        }
    }
    if (entityHint && (entityHint === clean || PRONOUN_OR_GENERIC_SUBJECT_RE.test(entityHint))) {
        entityHint = '';
    }
    return { abbrevHint, entityHint };
}
/**
 * 按「本地 slang -> 完整原话+是什么梗 -> 原话/缩写 -> 人名/实体名」生成确定性分级查询计划。
 */
export function buildMemeCascadePlan(rawInput, { selfNames = [] } = {}) {
    const { phrase } = cleanSuspectedMemePhrase(rawInput, { selfNames });
    const corePhrase = phrase || stripWrappingQuotesAndPunct(rawInput);
    if (!corePhrase) {
        return {
            corePhrase: '',
            abbrevHint: '',
            entityHint: '',
            localQueries: [],
            webCascade: [],
        };
    }
    // 若输入形如 "康神开播了 kskbl"，分离中文主句与附加缩写，确保第一跳精确查完整主句+梗，第二跳查缩写
    let mainPhrase = corePhrase;
    let inlineAbbrev = '';
    const splitMatch = /^([\u4e00-\u9fa5]{2,16})\s*(?:[(（]\s*([A-Za-z][A-Za-z0-9]{2,10})\s*[)）]|\s+([A-Za-z][A-Za-z0-9]{2,10}))$/.exec(corePhrase);
    const splitAbbrev = splitMatch ? splitMatch[2] || splitMatch[3] || '' : '';
    if (splitMatch && splitAbbrev && !COMMON_NON_MEME_ASCII.has(splitAbbrev.toLowerCase())) {
        mainPhrase = splitMatch[1];
        inlineAbbrev = splitAbbrev;
    }
    const { abbrevHint: detectedAbbrev, entityHint } = extractMemeEntityAndAbbrev(corePhrase);
    const abbrevHint = inlineAbbrev || detectedAbbrev;
    const localQueries = [mainPhrase];
    if (corePhrase !== mainPhrase)
        localQueries.push(corePhrase);
    if (abbrevHint && !localQueries.some((q) => q.toLowerCase() === abbrevHint.toLowerCase())) {
        localQueries.push(abbrevHint);
    }
    const isPureAsciiAbbrev = /^[A-Za-z][A-Za-z0-9_]{2,11}$/.test(mainPhrase);
    const shouldQuoteFull = !mainPhrase.includes('"') && mainPhrase.length >= 2 && mainPhrase.length <= 18;
    const quotedMain = shouldQuoteFull ? `"${mainPhrase}"` : mainPhrase;
    const webCascade = [
        {
            tier: 'full_meme',
            query: isPureAsciiAbbrev ? `${quotedMain} 是什么梗 缩写 意思` : `${quotedMain} 是什么梗 意思`,
            coreTerm: mainPhrase,
        },
    ];
    if (abbrevHint && abbrevHint.toLowerCase() !== mainPhrase.toLowerCase()) {
        webCascade.push({
            tier: 'raw_or_abbrev',
            query: `"${abbrevHint}" 是什么梗 意思`,
            coreTerm: abbrevHint,
        });
    }
    webCascade.push({
        tier: 'raw_or_abbrev',
        query: isPureAsciiAbbrev ? mainPhrase : `${mainPhrase} 梗`,
        coreTerm: mainPhrase,
    });
    if (entityHint && entityHint.toLowerCase() !== mainPhrase.toLowerCase()) {
        webCascade.push({
            tier: 'entity_only',
            query: `${entityHint} 梗`,
            coreTerm: entityHint,
        });
    }
    return {
        corePhrase: mainPhrase,
        fullInputPhrase: corePhrase,
        abbrevHint,
        entityHint,
        localQueries,
        webCascade,
    };
}
function classifySinglePhraseAsSuspectedMeme(rawMsgText, { recentNormalizedCounts = new Map(), isDirectedOrPrivate = false, selfNames = [], } = {}) {
    const text = String(rawMsgText ?? '').trim();
    if (!text || TASK_OR_COMMAND_RE.test(text))
        return null;
    const { phrase, rawCleaned, hadExplicitMemeSuffix, isQuotedLine } = cleanSuspectedMemePhrase(text, {
        selfNames,
    });
    if (!phrase || phrase.length < 2 || phrase.length > 28)
        return null;
    if (/^[\d\s.,:+*/=%-?？!！。，,~～]+$/.test(phrase))
        return null;
    if (hadExplicitMemeSuffix || EXPLICIT_MEME_ASK_RE.test(rawCleaned)) {
        return { category: 'explicit_meme', candidate: phrase };
    }
    if (MUNDANE_CHITCHAT_EXACT_RE.test(phrase) || MUNDANE_DAILY_STATUS_RE.test(phrase)) {
        return null;
    }
    // 1) 复读检测：近期消息中相同短句出现 >= 2 次
    const normKey = phrase.toLowerCase();
    if (phrase.length >= 2 && phrase.length <= 22 && (recentNormalizedCounts.get(normKey) || 0) >= 2) {
        return { category: 'repeat_chain', candidate: phrase };
    }
    // 2) 戏剧化台词模板或带引号的独立短台词
    if (DRAMATIC_QUOTE_TEMPLATE_RE.test(phrase) || (isQuotedLine && phrase.length <= 20)) {
        return { category: 'suspected_line', candidate: phrase };
    }
    // 3) 「人名/尊称/外号 + 突发或异常动作/事件」（如「康神开播了」「牢大复活了」「cxy0714红温了」）
    if (ENTITY_ABNORMAL_EVENT_RE.test(phrase)) {
        return { category: 'entity_abnormal_event', candidate: phrase };
    }
    const mNamed = NAMED_ID_SUDDEN_EVENT_RE.exec(phrase);
    if (mNamed && mNamed[1] && !PRONOUN_OR_GENERIC_SUBJECT_RE.test(mNamed[1])) {
        return { category: 'entity_abnormal_event', candidate: phrase };
    }
    // 4) 可疑拼音首字母缩写或圈内代号（如 kskbl / xswl / nbcs / cxy0714）
    const { abbrevHint } = extractMemeEntityAndAbbrev(phrase);
    if (abbrevHint && (phrase === abbrevHint || phrase.length <= 16)) {
        return { category: 'abbrev_or_alias', candidate: phrase };
    }
    // 5) 私聊 / 主人 / 直接 @ 场景下没头没脑抛出的独立短句或疑似台词（3~12 字，不含日常第一二人称与疑问/祈使任务词）
    if (isDirectedOrPrivate &&
        phrase.length >= 3 &&
        phrase.length <= 12 &&
        !/[？?\n]/.test(rawCleaned) &&
        !/[，,。；;：:]/.test(phrase) &&
        !FIRST_SECOND_PERSON_DAILY_RE.test(phrase) &&
        !/(?:什么|怎么|为啥|为什么|哪儿?|哪里|多少|几个|几点|是不是|能不能|好不好|可以吗|吗|呢)$/.test(phrase) &&
        !/^(?:我|你|咱们|今天|昨天|明天|刚才|现在|最近|请问|顺便)/.test(phrase)) {
        return { category: 'short_drop', candidate: phrase };
    }
    return null;
}
const SYSTEM_NOTICE_PREFIX_RE = /^\s*\[(?:拍一拍|新人入群|海龟汤汤主指令|系统通知|群通知|群公告|系统提示|系统消息)\]/i;
const EXCLUDED_MEME_KINDS = new Set(['tabletop', 'trpg']);
const EXCLUDED_MEME_SENDERS = new Set(['桌游裁判', '骰娘']);
export function isSystemNoticeMessage(m) {
    if (!m || typeof m !== 'object')
        return true;
    if (m.isSystemEvent === true)
        return true;
    const kind = String(m.kind || '')
        .trim()
        .toLowerCase();
    if (kind === 'poke' || kind === 'welcome' || kind === 'system' || kind === 'notice')
        return true;
    if (String(m.sender || '').trim() === '系统')
        return true;
    const plain = String(m.plain || '').trim();
    const text = String(m.text || '').trim();
    if (!plain && !text)
        return true;
    return ((Boolean(plain) && SYSTEM_NOTICE_PREFIX_RE.test(plain)) ||
        (Boolean(text) && SYSTEM_NOTICE_PREFIX_RE.test(text)));
}
export function isMemeSuspectExcludedMessage(m) {
    if (isSystemNoticeMessage(m))
        return true;
    if (m.skipMemeSuspect === true)
        return true;
    const kind = String(m.kind || '')
        .trim()
        .toLowerCase();
    if (EXCLUDED_MEME_KINDS.has(kind))
        return true;
    const sender = String(m.sender || '').trim();
    if (EXCLUDED_MEME_SENDERS.has(sender))
        return true;
    return false;
}
function parseWakeReasonTriggerSeq(wakeReason) {
    const match = /(?:@seq|:)(\d+)$/i.exec(String(wakeReason ?? '').trim());
    if (!match)
        return 0;
    const seq = Number(match[1]);
    return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
}
function isGroupMessageDirectedAtBot(m, { selfNames = [], wakeTriggerSeq = 0, turnDirected = false, } = {}) {
    if (!m || typeof m !== 'object')
        return false;
    if (m.quoteTargetIsSelf === true ||
        m.atSelf === true ||
        m.isDirectToBot === true ||
        m.mergeBody !== undefined) {
        return true;
    }
    if (turnDirected && wakeTriggerSeq > 0 && Number(m.seq) === wakeTriggerSeq) {
        return true;
    }
    const customNames = (Array.isArray(selfNames) ? selfNames : [])
        .map((n) => String(n || '').trim())
        .filter((n) => n.length >= 2);
    const botNames = new Set([...DEFAULT_SELF_FILLERS, ...customNames]);
    const rawPlain = String(m.plain || '').trim();
    const unquotedText = String(m.text || '')
        .replace(/\[(?:引用|回复)[^\]]*\]/g, ' ')
        .trim();
    const ownText = rawPlain || unquotedText;
    if (!ownText)
        return false;
    const ownLower = ownText.toLowerCase();
    for (const name of botNames) {
        if (ownLower.includes(name.toLowerCase()))
            return true;
    }
    const textWithoutAtAll = (unquotedText || ownText).replace(/@全体成员/g, ' ');
    if (customNames.length === 0) {
        if (/\[@[^\]]+\]|(?:^|\s)@[\w\u4e00-\u9fa5.-]{1,20}/.test(textWithoutAtAll)) {
            return true;
        }
    }
    else if (turnDirected && /(?:^|\s)@\d{5,16}\b/.test(textWithoutAtAll)) {
        return true;
    }
    return false;
}
/**
 * `<0.15ms` 零模型开销的会话级「疑似梗」嗅探器：
 * 同时支持首轮抛梗识别（「康神开播了」「kskbl」）与次轮追问纠偏回溯（「不是梗吗」自动回溯上一条用户原话）。
 */
export function detectSuspectedMeme({ unreadMessages = [], recentMessages = [], wakeReason = '', isPrivate = false, isOwner = false, directedWake = false, selfNames = [], } = {}) {
    const rawNonSelfUnread = (Array.isArray(unreadMessages) ? unreadMessages : []).filter((m) => m && !m.isSelf);
    const humanUnread = rawNonSelfUnread.filter((m) => !isMemeSuspectExcludedMessage(m));
    if (humanUnread.length === 0) {
        return { suspected: false, category: '', candidate: '', abbrevHint: '', entityHint: '', plan: null };
    }
    const humanRecent = (Array.isArray(recentMessages) ? recentMessages : [])
        .filter((m) => m && !m.isSelf && !isMemeSuspectExcludedMessage(m))
        .slice(-8);
    // 统计窗口内短句复读频次（去重同一 seq 避免 unread 与 recentMessages 重叠双计）
    const seenSeqs = new Set();
    const orderedWindow = [];
    for (const m of [...humanRecent, ...humanUnread.slice(-6)]) {
        const seqKey = Number.isSafeInteger(m.seq)
            ? `seq:${m.seq}`
            : `${m.userId || ''}:${m.time || ''}:${m.plain || m.text || ''}`;
        if (seenSeqs.has(seqKey))
            continue;
        seenSeqs.add(seqKey);
        orderedWindow.push(m);
    }
    const recentNormalizedCounts = new Map();
    for (const m of orderedWindow) {
        const { phrase } = cleanSuspectedMemePhrase(m.plain || m.text || '', { selfNames });
        if (phrase && phrase.length >= 2 && phrase.length <= 22 && !MUNDANE_CHITCHAT_EXACT_RE.test(phrase)) {
            const k = phrase.toLowerCase();
            recentNormalizedCounts.set(k, (recentNormalizedCounts.get(k) || 0) + 1);
        }
    }
    const isNonTextNoticeWake = /^(?:poke|group_increase|group_decrease|notice)(?:$|:|_)/i.test(String(wakeReason || '').trim());
    const isDirectedOrPrivate = !isNonTextNoticeWake &&
        Boolean(isPrivate ||
            isOwner ||
            directedWake ||
            /^(?:at|mention|reply|name|direct|private|owner)\b/i.test(String(wakeReason || '').trim()));
    const wakeTriggerSeq = parseWakeReasonTriggerSeq(wakeReason);
    const singleRawUnread = rawNonSelfUnread.length === 1 && humanUnread.length === 1;
    const latestMsg = humanUnread[humanUnread.length - 1];
    const latestRaw = String(latestMsg?.plain || latestMsg?.text || '').trim();
    // 特判：用户追问“不是梗吗 / 你没懂这个梗”，自动回溯上一条人类原话（如「康神开播了」）作为待查核心词
    if (FOLLOWUP_CORRECTION_ONLY_RE.test(cleanSuspectedMemePhrase(latestRaw, { selfNames }).rawCleaned)) {
        for (let i = orderedWindow.length - 2; i >= 0; i -= 1) {
            const prevRaw = String(orderedWindow[i]?.plain || orderedWindow[i]?.text || '').trim();
            const { phrase: prevPhrase } = cleanSuspectedMemePhrase(prevRaw, { selfNames });
            if (prevPhrase &&
                prevPhrase.length >= 2 &&
                prevPhrase.length <= 28 &&
                !FOLLOWUP_CORRECTION_ONLY_RE.test(prevPhrase)) {
                const plan = buildMemeCascadePlan(prevPhrase, { selfNames });
                return {
                    suspected: true,
                    category: 'followup_meme_correction',
                    candidate: plan.corePhrase,
                    abbrevHint: plan.abbrevHint,
                    entityHint: plan.entityHint,
                    plan,
                };
            }
        }
    }
    // 从最新未读往前扫描最近 3 条未读人类消息
    const scanSlice = humanUnread.slice(-3).reverse();
    for (const m of scanSlice) {
        const raw = String(m?.plain || m?.text || '').trim();
        const msgDirectedOrPrivate = isPrivate
            ? !isNonTextNoticeWake
            : isDirectedOrPrivate &&
                (singleRawUnread ||
                    isGroupMessageDirectedAtBot(m, {
                        selfNames,
                        wakeTriggerSeq,
                        turnDirected: isDirectedOrPrivate,
                    }));
        const hit = classifySinglePhraseAsSuspectedMeme(raw, {
            recentNormalizedCounts,
            isDirectedOrPrivate: msgDirectedOrPrivate,
            selfNames,
        });
        if (hit && hit.candidate) {
            const plan = buildMemeCascadePlan(hit.candidate, { selfNames });
            return {
                suspected: true,
                category: hit.category,
                candidate: plan.corePhrase,
                abbrevHint: plan.abbrevHint,
                entityHint: plan.entityHint,
                plan,
            };
        }
    }
    return { suspected: false, category: '', candidate: '', abbrevHint: '', entityHint: '', plan: null };
}
/**
 * 检查当前可见的已确认本地黑话列表中是否已命中该疑似梗或其缩写。
 */
export function hasConfirmedLocalSlangMatch(slangList, planOrCandidate) {
    if (!Array.isArray(slangList) && Array.isArray(planOrCandidate)) {
        [slangList, planOrCandidate] = [planOrCandidate, slangList];
    }
    const list = Array.isArray(slangList) ? slangList : [];
    if (list.length === 0 || !planOrCandidate || Array.isArray(planOrCandidate))
        return false;
    const queries = typeof planOrCandidate === 'string'
        ? [planOrCandidate]
        : Array.isArray(planOrCandidate.localQueries)
            ? planOrCandidate.localQueries
            : [planOrCandidate.corePhrase].filter(Boolean);
    const normQueries = queries
        .map((q) => String(q || '')
        .trim()
        .toLowerCase())
        .filter((q) => q.length >= 2);
    if (normQueries.length === 0)
        return false;
    for (const entry of list) {
        const term = String(entry?.content || entry?.term || '')
            .trim()
            .toLowerCase();
        if (!term)
            continue;
        for (const q of normQueries) {
            if (term === q || (term.length >= 2 && q.includes(term)) || (q.length >= 3 && term.includes(q))) {
                return true;
            }
        }
    }
    return false;
}
/**
 * 当本轮检出「疑似梗」时，生成按需挂载的高优先级查梗顺序与接梗姿态提示块（普通对话回合返回空串，0 额外开销）。
 */
export function buildSuspectedMemeTurnHint(memeSniff, { hasLocalHit = false, localAlreadyMatched = false, hasNativeSearchWeb = true } = {}) {
    if (!memeSniff?.suspected || !memeSniff.candidate)
        return '';
    const cand = String(memeSniff.candidate)
        .replace(/["`\r\n]/g, '')
        .trim();
    if (!cand)
        return '';
    if (Boolean(hasLocalHit || localAlreadyMatched)) {
        return `【接梗提示】对方刚发的「${cand}」已命中本地黑话词典，请直接顺着梗意或下句自然接话互动，不要先一本正经按字面解释。\n\n`;
    }
    const abbrev = memeSniff.abbrevHint && memeSniff.abbrevHint.toLowerCase() !== cand.toLowerCase()
        ? `（如 \`"${memeSniff.abbrevHint}" 是什么梗\`）`
        : '（或对应的拼音首字母缩写）';
    const entityClause = memeSniff.entityHint && memeSniff.entityHint !== cand
        ? `，**最后**才单独查人名/实体「${memeSniff.entityHint}」（严禁上来只搜「${memeSniff.entityHint}」就按字面回复！）`
        : '，**最后**才拆查其中的人名或实体名';
    if (hasNativeSearchWeb) {
        return `【疑似梗先查后接】对方刚发的「${cand}」疑似网络梗/台词/圈内黑话（本地黑话库未收录），**严禁未经查梗直接按字面意思回复**！请按固定降级顺序查证：① 优先用「完整原话 + 是什么梗」调只读 \`search_web\` 搜 \`"${cand}" 是什么梗\`（或单轮输出 \`<lookup type="slang" query="${cand}"/>\` 由宿主先查本地黑话再逐级联网代查）；② 若完整句查不到，再搜原话本身或缩写${abbrev}${entityClause}。命中梗就直接顺着接话/对台词（勿做百科式字面解释）；若确非网络梗或查无实据，再按字面自然聊或随口问一句，绝不装懂硬编。\n\n`;
    }
    return `【疑似梗先查后接】对方刚发的「${cand}」疑似网络梗/台词/圈内黑话（本地黑话库未收录），**严禁未经查梗直接按字面意思回复**！请优先单轮输出 \`<lookup type="slang" query="${cand}"/>\`（宿主会自动按「本地黑话 → "${cand}" 是什么梗 → 原话/缩写${abbrev} → 人名/实体」逐级代查；若调用工具则先 \`qq_slang_query\` 再 \`web_search\` 按同一顺序查${entityClause}）。命中梗直接顺着接，勿按字面解释；查不到就正常回或自然问一句，不要装懂。\n\n`;
}
export const isSystemNoticeMessageForMeme = isSystemNoticeMessage;
