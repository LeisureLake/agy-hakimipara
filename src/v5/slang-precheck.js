/**
 * 黑话 0-Token 预筛与公共网络梗只读底库 (src/v5/slang-precheck.js)
 *
 * 三层降本机制（0 额外模型 Token，零跨群隐私风险）：
 * 1. 内置只读全网公共梗词典：命中全网通用热梗时直接本地回填释义与适用场景，跳过大模型研究；
 * 2. 轻量词形与凝聚度过滤：拦截纯数字、纯标点、单字及助词起止的半截碎词；
 * 3. 跨发言人数门槛：防止单人刷屏触发黑话研究（要求 ≥2 位不同群友用过，或累计高频 ≥4 次）。
 */
import { SLANG_STATUS, slangScopeVisible } from './slang-scope.js';
import { shouldReinferSlangEntry } from './slang-matching.js';
const PUBLIC_SLANG_DICT = {
    yyds: { meaning: '“永远的神”拼音缩写，夸人或事物极强。', usage: '夸赞高光操作或极品体验时使用；严肃讨论慎用。' },
    xswl: { meaning: '“笑死我了”拼音缩写。', usage: '被逗笑或群友抖机灵时顺手接梗。' },
    awsl: { meaning: '“啊我死了”缩写，常用于看到极可爱事物时。', usage: '夸可爱图片、萌宠或二次元角色时使用。' },
    破防: { meaning: '心理防线被击穿，指被戳中痛点或情绪崩溃/感动。', usage: '调侃抽卡歪了、打游戏心态炸了时用；对方真难过时别拿来打趣。' },
    摆烂: { meaning: '事情难以挽回干脆放弃努力、顺其自然。', usage: '群友自嘲不想卷了时顺势调侃。' },
    栓q: { meaning: '英文 Thank you 的谐音，带点无奈或阴阳怪气地表达“谢谢”。', usage: '轻松吐槽倒霉事时使用。' },
    尊嘟假嘟: { meaning: '“真的假的”卖萌谐音。', usage: '对夸张八卦表示半信半疑时使用。' },
    哈基米: { meaning: '源自赛马娘魔性旋律，中文网多用来指代可爱的小猫咪。', usage: '聊猫咪或轻松卖萌场景使用。' },
    绝绝子: { meaning: '夸赞某事物“绝了”、非常棒（有时也用于反讽）。', usage: '轻松夸赞或玩梗场景。' },
    蚌埠住了: { meaning: '“绷不住了”谐音，指忍不住笑出声或心态失守。', usage: '看到离谱或爆笑内容时接话。' },
    绷不住: { meaning: '控制不住情绪，多指忍不住大笑或无语。', usage: '群聊爆笑或吐槽离谱事件时使用。' },
    遥遥领先: { meaning: '形容某方面大幅超越对手，常带玩梗吹捧意味。', usage: '夸赞某人战绩或作品碾压时调侃。' },
    纯路人: { meaning: '自称中立旁观者，常用于反串调侃。', usage: '吃瓜玩梗时用；严肃争论勿用。' },
    社死: { meaning: '“社会性死亡”简称，指当众极其尴尬丢脸。', usage: '安慰或调侃尴尬经历时使用。' },
    摸鱼: { meaning: '上班或学习期间偷偷放松、开小差。', usage: '工作日闲聊吐槽上班时使用。' },
    内卷: { meaning: '同群体内部过度竞争、投入增多但收益不增。', usage: '吐槽加班、考试或过度竞争时使用。' },
    冤种: { meaning: '指倒霉、吃亏或花冤枉钱的人（多用于自嘲）。', usage: '群友自嘲踩坑买贵时顺着附和。' },
    显眼包: { meaning: '人群中行为举止格外突出、爱搞怪抢镜的人。', usage: '熟人之间善意调侃活跃群友。' },
    电子榨菜: { meaning: '吃饭时必看用来下饭的视频、剧集或直播。', usage: '聊下饭剧、B站视频或吃饭日常时使用。' },
    情绪价值: { meaning: '能给人带来开心、安慰或正面情绪体验的价值。', usage: '聊人际互动或夸人会说话时使用。' },
    搭子: { meaning: '只围绕单一兴趣的轻量级陪伴伙伴（如饭搭子、游戏搭子）。', usage: '约饭、约游戏或找同好时使用。' },
    硬控: { meaning: '原指游戏里的强控制技能，引申为被某事物死死吸引挪不开眼。', usage: '形容被好看视频/好玩游戏迷住时使用。' },
    班味: { meaning: '上班族因疲惫无奈散发出的沧桑打工气息。', usage: '工作日吐槽疲惫或刚下班时使用。' },
    松弛感: { meaning: '面对压力或变故依然从容淡定、不紧绷的状态。', usage: '夸人淡定或聊生活态度时使用。' },
    红温: { meaning: '原指过热发红，引申为气急败坏、血压飙升。', usage: '调侃打游戏破防或被气到时用；真吵架时禁用。' },
    汗流浃背: { meaning: '形容心虚、紧张或被说中痛点时的窘迫（多带玩梗语气）。', usage: '轻松反讽或打游戏险胜/被反杀时调侃。' },
    偷感: { meaning: '行事低调小心翼翼、生怕引起别人注意的社恐气质。', usage: '熟人自嘲社恐或悄悄干大事时使用。' },
    已老实: { meaning: '经历教训后立刻认怂、乖乖听话不再折腾。', usage: '自嘲踩坑后变乖时顺手接梗。' },
    包的: { meaning: '“包在我身上 / 绝对没问题”的简短口语肯定。', usage: '爽快答应或肯定某事时使用。' },
    那咋了: { meaning: '带点理直气壮、不在乎别人看法的反问口头禅。', usage: '熟人互怼玩梗时使用；勿对认真求助者使用。' },
    草生: { meaning: '源自日语“草”（大笑），表示极其好笑。', usage: '看到搞笑内容时接梗。' },
    逆天: { meaning: '形容事物极其离谱、超出常理（可褒可贬）。', usage: '吐槽离谱操作或夸夸张实力时使用。' },
    急了: { meaning: '调侃对方情绪上头、沉不住气。', usage: '仅限熟人互损玩梗，真起争执时禁用以免拱火。' },
    典中典: { meaning: '“经典中的经典”，常用于调侃老套路或名场面复现。', usage: '熟人吐槽常见套路时使用。' },
    乐子人: { meaning: '热衷围观热闹、以寻找搞笑看点为乐的旁观者。', usage: '吃瓜闲聊时自嘲或调侃。' },
    抽象: { meaning: '形容言行荒诞离奇、难以用常理解释但很有节目效果。', usage: '评价整活内容或离谱段子时使用。' },
    吃瓜: { meaning: '围观八卦或热门事件。', usage: '群里讨论热点事件时使用。' },
    上头: { meaning: '对某事极度沉迷或情绪突然激动。', usage: '聊沉迷游戏/追剧或一时冲动消费时使用。' },
    下头: { meaning: '原本有好感却因某个细节瞬间失去兴趣。', usage: '吐槽扫兴细节时使用。' },
    真香: { meaning: '原本坚决拒绝，尝试后却彻底爱上的打脸反转。', usage: '调侃口嫌体正直时使用。' },
    社恐: { meaning: '社交恐惧症简称，指害怕和不熟的人打交道。', usage: '聊社交压力或自嘲内向时使用。' },
    寄了: { meaning: '源自游戏 GG 谐音，指彻底完了、失败了或没救了。', usage: '调侃考试/游戏失利时使用；真遇大事勿用。' },
    稳了: { meaning: '形势大好、基本锁定胜局。', usage: '夸赞靠谱操作或乐观预测时使用。' },
    摆大烂: { meaning: '“摆烂”的加强版，彻底躺平不挣扎。', usage: '轻松自嘲场景使用。' },
};
const FRAGMENT_EDGE_RE = /^[的了呢吗啊吧呀嘛哦嗯哈]|(?:的|了|着|过|吧|呢|吗|呀|啊)$/;
const NOISE_TERM_RE = /^[\d\s\p{P}\p{S}]+$/u;
export function lookupBuiltinPublicSlang(term) {
    const key = String(term || '').trim().toLowerCase();
    if (!key)
        return null;
    return PUBLIC_SLANG_DICT[key] ?? null;
}
/** 轻量 0-Token 词形凝聚度检查：过滤单字、纯符号/数字与助词起止的半截碎词。 */
export function isCohesiveSlangTerm(term) {
    const s = String(term || '').trim();
    if (s.length < 2 || s.length > 24)
        return false;
    if (NOISE_TERM_RE.test(s))
        return false;
    if (lookupBuiltinPublicSlang(s))
        return true;
    if (FRAGMENT_EDGE_RE.test(s))
        return false;
    // 过滤全是同一字符重复（如 "哈哈哈"、"6666"）
    if (new Set([...s.toLowerCase()]).size <= 1)
        return false;
    return true;
}
/** 统计候选词在 evidence 中出现过的不同发言人数量（无 sender 字段时返回 null 表示未知）。 */
export function countDistinctSlangSpeakers(entry) {
    const list = Array.isArray(entry?.evidence) ? entry.evidence : [];
    const speakers = new Set();
    let hasSenderField = false;
    for (const ev of list) {
        const sender = String(ev?.sender || '').trim();
        if (sender) {
            hasSenderField = true;
            speakers.add(sender);
        }
    }
    return hasSenderField ? speakers.size : null;
}
function classifyCandidate(entry, autoConfirm, minSpeakers) {
    const pub = lookupBuiltinPublicSlang(entry.content);
    if (pub && !String(entry.meaning || '').trim()) {
        entry.meaning = pub.meaning;
        entry.usage = entry.usage || pub.usage;
        entry.lastInferenceCount = Math.max(Number(entry.lastInferenceCount) || 0, Number(entry.count) || 1);
        if (autoConfirm)
            entry.status = SLANG_STATUS.CONFIRMED;
        return 'local';
    }
    if (!isCohesiveSlangTerm(entry.content))
        return 'drop';
    const speakers = countDistinctSlangSpeakers(entry);
    const count = Number(entry.count) || 0;
    return speakers !== null && speakers < minSpeakers && count < 4 ? 'drop' : 'research';
}
/**
 * 批量预筛待研究候选词：
 * 1) 命中内置公共梗词典：0-Token 直接回填释义，不再送大模型；
 * 2) 不满足词形凝聚度或单人低频刷屏（<2 人且 count<4）：跳过研究，节省模型调用；
 * 3) 其余高质量本群专属候选词返回给批量研究队列。
 */
export function precheckResearchCandidates(candidates, opts = {}) {
    const minSpeakers = Math.max(1, Number(opts.minDistinctSpeakers) || 2);
    const autoConfirm = opts.autoConfirm === true;
    const buckets = { local: [], drop: [], research: [] };
    for (const entry of Array.isArray(candidates) ? candidates : []) {
        if (entry?.content)
            buckets[classifyCandidate(entry, autoConfirm, minSpeakers)].push(entry);
    }
    const suffix = (buckets.local.length ? `，公梗 0-Token 秒解 ${buckets.local.length} 条` : '') +
        (buckets.drop.length ? `，预筛过滤 ${buckets.drop.length} 条` : '');
    return {
        resolvedLocally: buckets.local,
        filteredOut: buckets.drop,
        toResearch: buckets.research,
        logSuffix: suffix,
    };
}
export { unsafeSlangTeaching } from './slang-scope.js';
// Local research is optional. Do not load the public dictionary for prompt
// retrieval, inline teaching or empty extractions.
export function planSlangResearch(entries, researchable, scope, settings) {
    const policy = { thresholds: settings?.inferenceThresholds };
    const researchCandidates = researchable.filter((entry) => !String(entry.meaning || '').trim() && shouldReinferSlangEntry(entry, policy));
    const queuedIds = new Set(researchCandidates.map((e) => e.id || e.content));
    const reinferCandidates = [];
    for (const entry of entries || []) {
        if (!entry || !slangScopeVisible(entry.scope, scope))
            continue;
        const k = entry.id || entry.content;
        if (queuedIds.has(k))
            continue;
        if (shouldReinferSlangEntry(entry, policy)) {
            reinferCandidates.push(entry);
            queuedIds.add(k);
            if (reinferCandidates.length >= 3)
                break;
        }
    }
    const allResearchCandidates = [...researchCandidates, ...reinferCandidates];
    const pre = precheckResearchCandidates(allResearchCandidates, {
        autoConfirm: settings?.autoConfirm === true,
    });
    return { ...pre, reinferCount: reinferCandidates.length };
}
