// Official OneBot v11 / NTQQ stable yellow-bean system faces (0..324 whitelist).
// Pure zero-dependency module safe to import across bridge, routes, and desktop-pet.
export const DEFAULT_QQ_FACE_CONFIG = Object.freeze({
    enabled: false,
    maxPerBubble: 5,
    nonQqFallback: 'emoji', // 'emoji' | 'strip'
});
export const QQ_FACE_CATEGORIES = Object.freeze([
    'happy',
    'playful',
    'speechless',
    'sad',
    'angry',
    'affection',
    'gesture',
    'daily',
]);
// Compact tuple format: [id, name, emoji, category, usage, aliasesCsv]
const RAW_QQ_FACES = [
    [0, '惊讶', '😮', 'speechless', '吃惊、意外', '惊了'],
    [1, '撇嘴', '😒', 'speechless', '嫌弃、不屑', '切'],
    [2, '色', '😍', 'affection', '花痴、心动、喜欢', '花痴'],
    [3, '发呆', '😳', 'speechless', '愣住、放空', '呆住'],
    [4, '得意', '😎', 'happy', '小骄傲、炫耀', '墨镜得意'],
    [5, '流泪', '😢', 'sad', '伤心掉泪', '哭泣,掉泪'],
    [6, '害羞', '😊', 'affection', '脸红不好意思', '羞涩,脸红'],
    [7, '闭嘴', '🤐', 'speechless', '封口、不说了', '禁言'],
    [8, '睡', '😴', 'daily', '困了、睡觉', '睡觉,困'],
    [9, '大哭', '😭', 'sad', '嚎啕大哭、破防', '暴哭,痛哭'],
    [10, '尴尬', '😅', 'speechless', '社死、陪笑', '汗颜'],
    [11, '发怒', '😡', 'angry', '生气发火', '生气,暴怒'],
    [12, '调皮', '😜', 'playful', '吐舌眨眼卖萌', '吐舌,淘气'],
    [13, '呲牙', '😁', 'happy', '露齿开心大笑', '露齿笑,傻笑'],
    [14, '微笑', '🙂', 'playful', '经典礼貌/阴阳微笑', '呵呵,假笑'],
    [15, '难过', '☹️', 'sad', '低落、不开心', '伤心'],
    [16, '酷', '😎', 'happy', '墨镜耍帅', '耍酷,墨镜'],
    [18, '抓狂', '😫', 'angry', '崩溃抓头', '崩溃,发疯'],
    [19, '吐', '🤮', 'speechless', '恶心呕吐', '呕吐'],
    [20, '偷笑', '🤭', 'playful', '捂嘴暗笑', '暗笑,捂嘴笑'],
    [21, '可爱', '🥰', 'affection', '乖巧卖萌', '卖萌,乖'],
    [22, '白眼', '🙄', 'speechless', '翻白眼无语', '翻白眼'],
    [23, '傲慢', '😤', 'speechless', '高冷轻视', '哼'],
    [24, '饥饿', '🤤', 'daily', '饿了馋了', '饿'],
    [25, '困', '😪', 'daily', '犯困打盹', '犯困'],
    [26, '惊恐', '😱', 'speechless', '吓坏了', '害怕,吓死'],
    [27, '流汗', '😓', 'speechless', '冷汗无语', '汗,冷汗'],
    [28, '憨笑', '😄', 'happy', '老实憨厚地笑', '傻乐'],
    [29, '悠闲', '😌', 'daily', '叼烟/惬意放松', '大兵,惬意'],
    [30, '奋斗', '💪', 'daily', '握拳加油努力', '努力,加油干'],
    [31, '咒骂', '🤬', 'angry', '骂骂咧咧', '骂人'],
    [32, '疑问', '❓', 'speechless', '满头问号、不解', '问号,疑惑'],
    [33, '嘘', '🤫', 'playful', '小声点、保密', '安静,小声'],
    [34, '晕', '😵', 'speechless', '头晕眼花', '晕倒,头晕'],
    [35, '折磨', '😩', 'sad', '痛苦煎熬', '煎熬'],
    [36, '衰', '💀', 'sad', '倒霉晦气', '倒霉'],
    [37, '骷髅', '☠️', 'speechless', '死了、危', '骷髅头'],
    [38, '敲打', '🔨', 'playful', '拿锤子敲头提醒', '锤你,敲头'],
    [39, '再见', '👋', 'gesture', '挥手告别（或无语再见）', '拜拜,挥手'],
    [41, '发抖', '🥶', 'sad', '害怕或冷得发抖', '瑟瑟发抖'],
    [42, '爱情', '💑', 'affection', '恋爱甜蜜', '热恋'],
    [43, '跳跳', '🕺', 'happy', '开心蹦跳', '蹦跳'],
    [46, '猪头', '🐷', 'playful', '调侃笨笨的猪头', '猪'],
    [49, '拥抱', '🤗', 'affection', '抱抱安慰', '抱抱'],
    [53, '蛋糕', '🎂', 'daily', '生日庆祝蛋糕', '生日蛋糕'],
    [56, '刀', '🔪', 'angry', '菜刀警告（玩笑）', '菜刀'],
    [59, '便便', '💩', 'playful', '粑粑调侃', '粑粑,屎'],
    [60, '咖啡', '☕', 'daily', '喝咖啡提神', '喝咖啡'],
    [61, '饭', '🍚', 'daily', '干饭吃米饭', '米饭,干饭'],
    [63, '玫瑰', '🌹', 'affection', '送玫瑰花', '玫瑰花,送花'],
    [64, '凋谢', '🥀', 'sad', '枯萎心碎', '枯萎'],
    [66, '爱心', '❤️', 'affection', '红心喜欢', '红心,心'],
    [67, '心碎', '💔', 'sad', '扎心裂开', '裂开的心'],
    [74, '太阳', '☀️', 'daily', '阳光晴天', '晴天'],
    [75, '月亮', '🌙', 'daily', '晚安月亮', '晚安'],
    [76, '赞', '👍', 'gesture', '竖大拇指点赞', '点赞,大拇指,棒'],
    [77, '踩', '👎', 'gesture', '倒赞不认可', '倒赞'],
    [78, '握手', '🤝', 'gesture', '合作达成共识', '合作'],
    [79, '胜利', '✌️', 'gesture', '比耶胜利', '耶,比耶'],
    [85, '飞吻', '😘', 'affection', '抛飞吻', '么么'],
    [86, '怄火', '😤', 'angry', '憋气窝火', '窝火'],
    [89, '西瓜', '🍉', 'daily', '吃瓜看戏', '吃瓜'],
    [96, '冷汗', '😰', 'speechless', '吓出一身冷汗', '冒冷汗'],
    [97, '擦汗', '😅', 'speechless', '擦汗好险', '好险'],
    [98, '抠鼻', '🙄', 'playful', '漫不经心抠鼻', '挖鼻'],
    [99, '鼓掌', '👏', 'gesture', '拍手叫好', '拍手,啪啪啪'],
    [100, '糗大了', '😖', 'speechless', '丢脸出糗', '出糗'],
    [101, '坏笑', '😏', 'playful', '歪嘴坏笑搞事', '邪笑,奸笑'],
    [102, '左哼哼', '😤', 'angry', '傲娇不理人', '哼哼'],
    [103, '右哼哼', '😤', 'angry', '傲娇扭头', '扭头哼'],
    [104, '哈欠', '🥱', 'daily', '打哈欠好困', '打哈欠'],
    [105, '鄙视', '😒', 'speechless', '竖中指/嫌弃眼神', '看不起'],
    [106, '委屈', '🥺', 'sad', '瘪嘴可怜委屈', '可怜,瘪嘴'],
    [107, '快哭了', '🥲', 'sad', '眼眶含泪要哭', '要哭了,含泪'],
    [108, '阴险', '😈', 'playful', '暗中计划坏点子', '腹黑'],
    [109, '亲亲', '😙', 'affection', '嘟嘴亲一口', '么么哒,亲一口'],
    [110, '吓', '😨', 'speechless', '吓一跳', '吓到'],
    [111, '可怜', '🥺', 'affection', '水汪汪大眼求宠', '求求,楚楚可怜'],
    [112, '菜刀', '🔪', 'playful', '亮菜刀调侃', '小刀'],
    [114, '篮球', '🏀', 'daily', '打篮球', '打球'],
    [118, '抱拳', '🙏', 'gesture', '江湖抱拳佩服/感谢', '拱手,佩服'],
    [120, '拳头', '👊', 'gesture', '碰拳或挥拳', '碰拳'],
    [122, '爱你', '🤟', 'affection', '爱你手势', '表白'],
    [124, 'OK', '👌', 'gesture', '没问题OK手势', 'ok,好的,没问题'],
    [129, '挥手', '👋', 'gesture', '打招呼挥手', '嗨'],
    [144, '喝彩', '🎉', 'happy', '欢呼庆祝', '庆祝,欢呼'],
    [147, '棒棒糖', '🍭', 'daily', '吃糖甜甜的', '糖果'],
    [171, '茶', '🍵', 'daily', '喝茶看戏', '喝茶'],
    [173, '泪奔', '😭', 'sad', '狂奔飙泪感动或破防', '飙泪'],
    [174, '无奈', '🤷', 'speechless', '摊手叹气没办法', '摊手'],
    [175, '卖萌', '😚', 'affection', '眨眼嘟嘴撒娇', '撒娇'],
    [176, '小纠结', '😣', 'speechless', '犹豫为难手指对戳', '纠结,犹豫'],
    [177, '喷血', '🩸', 'speechless', '吐血震惊', '吐血'],
    [178, '斜眼笑', '😏', 'playful', '滑稽斜眼笑看透一切', '滑稽,斜眼'],
    [179, 'doge', '🐶', 'playful', '经典狗头保命/反讽', '狗头,手动狗头,旺柴'],
    [181, '骚扰', '👉', 'playful', '戳一戳调戏', '戳戳'],
    [182, '笑哭', '😂', 'happy', '笑出眼泪', '喜极而泣,破涕为笑'],
    [183, '我最美', '💅', 'happy', '自信撩发臭美', '臭美'],
    [185, '羊驼', '🦙', 'playful', '神兽羊驼呆萌', '草泥马'],
    [187, '幽灵', '👻', 'playful', '小幽灵搞怪', '阿飘'],
    [201, '点赞', '👍', 'gesture', '花式点赞认同', '超赞'],
    [212, '托腮', '🤔', 'daily', '托腮倾听或思考', '思考,想一想'],
    [262, '脑阔疼', '🤕', 'speechless', '捂头头疼无语', '头疼,脑壳疼'],
    [264, '捂脸', '🤦', 'speechless', '捂脸哭笑不得没眼看', '没眼看,捂脸哭'],
    [265, '辣眼睛', '🙈', 'speechless', '捂眼不忍直视', '不忍直视'],
    [266, '哦哟', '😯', 'playful', '挑眉起哄哦哟', '哟'],
    [267, '头秃', '👨‍🦲', 'speechless', '熬夜掉发令人头秃', '秃头'],
    [268, '问号脸', '🤔', 'speechless', '黑人问号脸懵逼', '满脸问号,懵'],
    [269, '暗中观察', '👀', 'playful', '探出半个头偷看吃瓜', '偷看,窥屏'],
    [270, 'emm', '😐', 'speechless', '欲言又止一言难尽', 'emmm,一言难尽'],
    [271, '吃瓜', '🍉', 'playful', '端坐吃瓜围观', '围观吃瓜'],
    [272, '呵呵哒', '🙂', 'playful', '敷衍脸呵呵哒', '敷衍'],
    [273, '我酸了', '🍋', 'playful', '吃柠檬羡慕嫉妒', '柠檬精,酸了'],
    [277, '汪汪', '🐶', 'playful', '小狗汪汪乖巧/单身狗', '小狗,修勾'],
    [281, '无眼笑', '😆', 'happy', '眯眼狂笑', '狂笑'],
    [282, '敬礼', '🫡', 'gesture', '立正敬礼收到', '遵命,收到敬礼'],
    [284, '面无表情', '😐', 'speechless', '冷漠呆滞石化和无语', '冷漠,石化'],
    [285, '摸鱼', '🐟', 'daily', '上班偷懒摸鱼', '划水'],
    [287, '哦', '😶', 'speechless', '冷淡回应哦', '冷淡'],
    [293, '摸锦鲤', '🐟', 'happy', '吸欧气好运锦鲤', '锦鲤,好运'],
    [294, '期待', '🤩', 'happy', '星星眼搓手期待', '搓手期待,星星眼'],
    [297, '拜谢', '🙏', 'gesture', '双手合十感谢大佬', '谢谢,感谢'],
    [298, '元宝', '🪙', 'happy', '招财进宝发财', '发财'],
    [299, '牛啊', '🐮', 'gesture', '竖大拇指夸牛逼', '牛逼,太牛了'],
    [305, '右亲亲', '😘', 'affection', '凑过去亲亲', '贴贴亲'],
    [306, '牛气冲天', '🐂', 'happy', '干劲十足牛气', '冲鸭'],
    [307, '喵喵', '🐱', 'affection', '小猫卖萌喵喵叫', '猫猫,小猫'],
    [311, '打call', '📣', 'happy', '挥荧光棒应援支持', '应援,支持'],
    [312, '变形', '🫠', 'speechless', '融化变形裂开', '融化'],
    [314, '仔细分析', '🧐', 'daily', '戴单片眼镜严谨分析', '分析,推眼镜'],
    [317, '菜汪', '🐶', 'playful', '菜狗自嘲水平菜', '菜狗'],
    [318, '崇拜', '🤩', 'affection', '双手捧脸崇拜大佬', '大佬,迷妹'],
    [319, '比心', '🫶', 'affection', '手指比心喜欢你', '笔芯,给你比心'],
    [320, '庆祝', '🥳', 'happy', '撒花庆祝好消息', '撒花'],
    [324, '吃糖', '🍬', 'affection', '磕到了甜甜的吃糖', '磕到了'],
];
export const QQ_FACES = Object.freeze(RAW_QQ_FACES.map(([id, name, emoji, category, usage, aliasesCsv]) => Object.freeze({
    id,
    name,
    emoji,
    category,
    usage,
    aliases: Object.freeze(aliasesCsv
        ? aliasesCsv
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []),
})));
const FACE_BY_ID = new Map();
const FACE_BY_NAME = new Map();
const BARE_FACE_BY_NAME = new Map();
for (const face of QQ_FACES) {
    FACE_BY_ID.set(face.id, face);
    const nameKey = face.name.toLowerCase();
    FACE_BY_NAME.set(nameKey, face);
    if ([...face.name].length >= 2) {
        BARE_FACE_BY_NAME.set(nameKey, face);
    }
    for (const alias of face.aliases) {
        const key = alias.toLowerCase();
        if (!FACE_BY_NAME.has(key))
            FACE_BY_NAME.set(key, face);
    }
}
export function normalizeQqFaceConfig(raw = {}) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const enabled = src.enabled !== undefined ? src.enabled !== false : DEFAULT_QQ_FACE_CONFIG.enabled;
    const parsedMax = Number(src.maxPerBubble);
    const maxPerBubble = Number.isFinite(parsedMax)
        ? Math.max(1, Math.min(10, Math.round(parsedMax)))
        : DEFAULT_QQ_FACE_CONFIG.maxPerBubble;
    const nonQqFallback = src.nonQqFallback === 'strip' ? 'strip' : 'emoji';
    return { enabled, maxPerBubble, nonQqFallback };
}
export function isQqFaceEnabled(cfg = {}, targetKey = '') {
    const key = String(targetKey || '')
        .trim()
        .toLowerCase();
    if (key.startsWith('wechat:') || key.startsWith('desktop:'))
        return false;
    if (cfg?.qq && cfg.qq.allowNativeFace === false)
        return false;
    const faceCfg = normalizeQqFaceConfig(cfg?.socialV2?.qqFace);
    return faceCfg.enabled !== false;
}
export function lookupQqFaceById(id) {
    if (id === null || id === undefined || id === '')
        return null;
    const num = Number(String(id).trim());
    if (!Number.isInteger(num) || num < 0)
        return null;
    return FACE_BY_ID.get(num) || null;
}
export function lookupQqFaceByNameOrId(token) {
    const raw = String(token ?? '').trim();
    if (!raw)
        return null;
    if (/^\d+$/.test(raw)) {
        return lookupQqFaceById(Number(raw));
    }
    return FACE_BY_NAME.get(raw.toLowerCase()) || null;
}
export function formatInboundQqFace(id) {
    const raw = String(id ?? '').trim();
    if (!raw)
        return '[表情]';
    const known = lookupQqFaceById(raw);
    if (known)
        return `[表情:${known.name}]`;
    return `[表情${raw}]`;
}
// Matches [表情:名称], [表情:179], [face:179], [face:名称] (fullwidth or ASCII colon). Never matches [CQ:...].
const FACE_TAG_RE = /\[(?:表情|face)[:：]\s*([^\[\]\r\n]{1,24}?)\s*\]/gi;
// Matches explicit tags above OR bare official face names like [斜眼笑] / [doge] (no colon, len 2..16).
const FACE_OR_BARE_TAG_RE = /\[(?:(表情|face)[:：]\s*([^\[\]\r\n]{1,24}?)\s*|([^\[\]\r\n:：]{2,16}))\]/gi;
export function parseQqFaceSegments(text, opts = {}) {
    const source = typeof text === 'string' ? text : String(text ?? '');
    const mode = opts.mode === 'downgrade' ? 'downgrade' : 'qq';
    const { maxPerBubble, nonQqFallback } = normalizeQqFaceConfig(opts);
    const allowBareName = opts.allowBareName !== false;
    const hasCandidate = allowBareName
        ? source.includes('[')
        : source.includes('[表情') || /\[face[:：]/i.test(source);
    if (!source || !hasCandidate) {
        return {
            hasFace: false,
            faceCount: 0,
            downgradedCount: 0,
            invalidCount: 0,
            plainText: source,
            segments: source ? [{ type: 'text', data: { text: source } }] : [],
        };
    }
    const segments = [];
    let textBuf = '';
    let plainBuf = '';
    let lastIndex = 0;
    let faceCount = 0;
    let downgradedCount = 0;
    let invalidCount = 0;
    const pushText = (chunk) => {
        if (!chunk)
            return;
        textBuf += chunk;
        plainBuf += chunk;
    };
    const flushTextSegment = () => {
        if (!textBuf)
            return;
        segments.push({ type: 'text', data: { text: textBuf } });
        textBuf = '';
    };
    const tagRe = allowBareName ? FACE_OR_BARE_TAG_RE : FACE_TAG_RE;
    tagRe.lastIndex = 0;
    let match;
    while ((match = tagRe.exec(source)) !== null) {
        if (match.index > lastIndex) {
            pushText(source.slice(lastIndex, match.index));
        }
        lastIndex = match.index + match[0].length;
        let face = null;
        if (allowBareName && match[3] !== undefined) {
            const bareRaw = match[3];
            if (bareRaw !== bareRaw.trim() || /^\d+$/.test(bareRaw)) {
                pushText(match[0]);
                continue;
            }
            face = BARE_FACE_BY_NAME.get(bareRaw.toLowerCase()) || null;
            if (!face) {
                pushText(match[0]);
                continue;
            }
        }
        else {
            const token = allowBareName ? match[2] : match[1];
            face = lookupQqFaceByNameOrId(token);
            if (!face) {
                invalidCount += 1;
                continue;
            }
        }
        if (mode === 'qq' && faceCount < maxPerBubble) {
            flushTextSegment();
            segments.push({ type: 'face', data: { id: String(face.id) } });
            plainBuf += nonQqFallback === 'strip' ? '' : face.emoji || '';
            faceCount += 1;
        }
        else {
            downgradedCount += 1;
            const fallback = nonQqFallback === 'strip' ? '' : face.emoji || '';
            pushText(fallback);
        }
    }
    if (lastIndex < source.length) {
        pushText(source.slice(lastIndex));
    }
    flushTextSegment();
    return {
        hasFace: faceCount > 0,
        faceCount,
        downgradedCount,
        invalidCount,
        plainText: plainBuf,
        segments,
    };
}
export function downgradeQqFacesForPlain(text, nonQqFallback = 'emoji') {
    const parsed = parseQqFaceSegments(text, {
        mode: 'downgrade',
        nonQqFallback: nonQqFallback === 'strip' ? 'strip' : 'emoji',
    });
    return parsed.plainText;
}
export function searchQqFaces({ query = '', category = '', limit = 40 } = {}) {
    const q = String(query || '')
        .trim()
        .toLowerCase();
    const cat = String(category || '')
        .trim()
        .toLowerCase();
    const cap = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(150, Math.round(Number(limit)))) : 40;
    let list = QQ_FACES;
    if (cat) {
        list = list.filter((f) => f.category === cat);
    }
    if (q) {
        list = list.filter((f) => String(f.id) === q ||
            f.name.toLowerCase().includes(q) ||
            f.usage.toLowerCase().includes(q) ||
            f.aliases.some((a) => a.toLowerCase().includes(q)));
    }
    return {
        total: list.length,
        categories: QQ_FACE_CATEGORIES,
        faces: list.slice(0, cap).map((f) => ({
            id: f.id,
            name: f.name,
            emoji: f.emoji,
            category: f.category,
            usage: f.usage,
            aliases: f.aliases,
            tag: `[表情:${f.name}]`,
        })),
    };
}
export function buildQqFacePromptHint(maxPerBubble = 5) {
    return `- QQ黄豆小表情：可在消息文本中穿插 \`[表情:名称]\`（单气泡最多${maxPerBubble}个，严禁写CQ码），常用：doge/斜眼笑/捂脸/笑哭/汪汪/喵喵/比心/委屈/可怜/点赞/吃瓜/暗中观察/叹气用无奈/敬礼/庆祝；不确定名称可调 qq_list_faces 查询。`;
}
