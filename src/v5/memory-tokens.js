export function field(item, key) {
    return item == null ? undefined : item[key];
}
export function textOf(item) {
    return String(field(item, 'content') ?? field(item, 'text') ?? '');
}
const ASCII_WORD_RE = /[a-z0-9_]{2,}/g;
const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const ZH_WORD_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;
const STOPWORDS = new Set([
    '的',
    '了',
    '是',
    '在',
    '我',
    '你',
    '他',
    '她',
    '它',
    '们',
    '这',
    '那',
    '和',
    '与',
    '或',
    '就',
    '都',
    '也',
    '很',
    '啊',
    '呢',
    '吧',
    '吗',
    '哦',
    '哈',
    '呀',
    '啦',
    '呗',
    '嘛',
    '噢',
    '嗯',
    '唉',
    '喂',
    '嘿',
    '有',
    '没',
    '不',
    '要',
    '去',
    '来',
    '说',
    '看',
    '把',
    '被',
    '给',
    '让',
    '个',
    '人',
    '什么',
    '怎么',
    '哪个',
    '哪里',
    '为什么',
    '一下',
    '一个',
    '一些',
    '今天',
    '现在',
    'the',
    'and',
    'for',
    'with',
    'that',
    'this',
    'from',
    'are',
    'was',
    'have',
    'not',
    'you',
]);
const CHITCHAT_STRIP_RE = /\[CQ:[^\]]*\]|@\S+|[\s\p{P}\p{S}~～]+/gu;
const PURE_REACTION_RE = /^(?:哈+|嘿+|嘻+|呜+|哇+|啊+|哦+|噢+|嗯+|诶+|欸+|草+|艹+|牛+|绝了|好家伙|笑死|笑哭|确实|附议|加一|\+1|6+|233+|hahaha+|haha+|lol+|lmao+|ok+|okay+|yes+|no+|hi+|hello+|hey+)+$/i;
const PURE_GREETING_OR_ACK_RE = /^(?:(?:哈+|嘿+|嘻+|哦+|噢+|嗯+|诶+|早|早安|早上好|午安|中午好|下午好|晚上好|晚安|睡了|先睡了|我睡了|去睡了|睡觉去了|困死|起床|起床了|起了|醒了|在吗|在不在|有人吗|人呢|出来聊天|冒个泡|冒泡|签到|打卡|摸鱼|吃了吗|干嘛呢|在干嘛|忙啥呢|卧槽|我靠|牛逼|太草了|好的|好滴|好嘞|好哒|收到|明白|了解|知道了|没问题|行吧|可以|算了|谢谢|多谢|感谢|辛苦|辛苦了|没事|拜拜|再见|溜了|撤了|润了)(?:大家|各位|群友|兄弟们|家人们|宝子们|猫猫|猫娘|哈基米|主人|呀|啊|啦|呢|吧|哦|噢|嘛|哈|嗯|诶|喵|呜|捏|哒|哇|吖)*)+$/i;
/**
 * 词级明细切词：
 * - 利用 Intl.Segmenter('zh-CN', { granularity: 'word' }) 提取真实多字词（如「车站」「手机」「机械」），
 *   不再对多字词拆出裸单字，彻底阻断「买了新车 -> 车站」「手机 -> 飞机/机械」单字串味；
 * - 对词典未登录专有名词（如「星穹」「吃香菜」切偏）保留相邻非全停用词二元词组（bigram）兜底；
 * - 仅当 Intl.Segmenter 判定该汉字本身是独立单字词元（且非停用词）时，才记入 singleCharTokens。
 *
 */
export function tokenizeDetailed(text) {
    const low = String(text ?? '')
        .toLowerCase()
        .trim();
    const tokens = [];
    const wordTokens = new Set();
    const bigramTokens = new Set();
    const singleCharTokens = new Set();
    if (!low)
        return { tokens, wordTokens, bigramTokens, singleCharTokens };
    const asciiMatches = low.match(ASCII_WORD_RE);
    if (asciiMatches) {
        for (const w of asciiMatches) {
            if (!STOPWORDS.has(w)) {
                tokens.push(w);
                wordTokens.add(w);
            }
        }
    }
    const cjkRuns = low.match(CJK_RUN_RE);
    if (cjkRuns) {
        for (const run of cjkRuns) {
            const len = run.length;
            if (len === 1) {
                if (!STOPWORDS.has(run)) {
                    tokens.push(run);
                    singleCharTokens.add(run);
                }
                continue;
            }
            if (ZH_WORD_SEGMENTER) {
                for (const seg of ZH_WORD_SEGMENTER.segment(run)) {
                    if (!seg.isWordLike)
                        continue;
                    const w = seg.segment;
                    if (!w || STOPWORDS.has(w))
                        continue;
                    if (w.length >= 2) {
                        tokens.push(w);
                        wordTokens.add(w);
                    }
                    else if (w.length === 1) {
                        tokens.push(w);
                        singleCharTokens.add(w);
                    }
                }
            }
            // 滑动二元组兜底（保障「吃香菜 -> 香菜」「星穹铁道 -> 星穹」等复合词与未登录专有名词命中，绝不拆出裸单字）
            for (let i = 0; i < len - 1; i += 1) {
                const bg = run.slice(i, i + 2);
                if (STOPWORDS.has(bg))
                    continue;
                if (!STOPWORDS.has(bg[0]) || !STOPWORDS.has(bg[1])) {
                    if (!wordTokens.has(bg)) {
                        tokens.push(bg);
                        bigramTokens.add(bg);
                    }
                }
            }
        }
    }
    return { tokens, wordTokens, bigramTokens, singleCharTokens };
}
/**
 * 中英文混合分词（向后兼容返回 string[]）
 */
export function tokenizeMultilingual(text) {
    return tokenizeDetailed(text).tokens;
}
/**
 * 猫的记忆「低信息量闲聊门控」（<0.05ms 纯本地正则 + 词元检查）：
 * 过滤问候语（早安/晚安/早上好呀大家）、纯语气词/笑声（哈哈哈/666/草/笑死）、单字应答（好/嗯/在吗），
 * 避免日常水群无意义扫描 FTS 并塞入无关历史记忆拖慢云端首字延迟。
 *
 */
export function passesMemoryQueryGate(queryText) {
    const raw = String(queryText ?? '').trim();
    if (!raw)
        return false;
    const stripped = raw.replace(CHITCHAT_STRIP_RE, '').trim();
    if (!stripped)
        return false;
    // 纯数字（如 "666", "2333", "1"）或单字符（如 "好", "困", "草", "?"）不触发自动历史联想
    if (/^\d+$/.test(stripped))
        return false;
    if ([...stripped].length <= 1)
        return false;
    if (PURE_REACTION_RE.test(stripped))
        return false;
    if (PURE_GREETING_OR_ACK_RE.test(stripped))
        return false;
    const { wordTokens, bigramTokens, singleCharTokens } = tokenizeDetailed(stripped);
    if (wordTokens.size === 0 && bigramTokens.size === 0 && singleCharTokens.size === 0) {
        return false;
    }
    return true;
}
/**
 * 稀有度证据饱和映射 C = s / (s + K) ∈ [0, 1)
 */
export function computeEvidenceSaturation(evidenceRaw, k = 1.15) {
    const s = Number(evidenceRaw) || 0;
    if (s <= 0)
        return 0;
    const safeK = Math.max(0.1, Number(k) || 1.15);
    return Math.round((s / (s + safeK)) * 10000) / 10000;
}
// 每个会话状态至多保留一份短语料统计。权限、候选集、查询及最终摘要均不缓存。
export const documentStats = new WeakMap();
// Keep diversity tokens separate from BM25, whose input also contains hooks and fact keys.
const diversityTokens = new WeakMap();
export function documentTokens(text, key) {
    if (!key || typeof key !== 'object' || typeof text !== 'string' || text.length > 2048)
        return new Set(tokenizeMultilingual(text));
    const cached = diversityTokens.get(key);
    if (cached?.text === text)
        return cached.tokens;
    const tokens = new Set(tokenizeMultilingual(text));
    diversityTokens.set(key, { text, tokens });
    return tokens;
}
