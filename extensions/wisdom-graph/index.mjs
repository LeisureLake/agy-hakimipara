import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { access, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as sqlite from 'node:sqlite';
                                                               

                                                                               
                          
                         
                                                            
                                                                 
                                                 
    
                
  

const SqliteDb = (sqlite                                      )['DatabaseSync']              ;

                     
                   
               
                  
 

                          
                        
                     
                           
              
                          
                    
                 
 

                      
               
               
                 
             
                
 

                      
                       
                      
                    
 

const CONTROLLED_INTENTS              = [
  { intentId: '询问做法', desc: '询问具体操作步骤或方法', terms: ['怎么弄', '怎么做', '怎么搞', '怎么用', '如何', '咋弄', '咋搞', '教我', '步骤', '教程', '方法'] },
  { intentId: '评价判断', desc: '询问好不好、怎么样、值不值得', terms: ['怎么样', '好不好', '值不值', '行不行', '靠谱吗', '好用吗', '感觉如何', '评价', '好看吗'] },
  { intentId: '画图生图', desc: '生图、LoRA、ComfyUI、画图与审美', terms: ['画图', '生图', '画一张', 'lora', 'comfyui', '工作流', '放大', '海报', '发丝', '构图', '涂鸦', '画笔', '提示词', '生图模型'] },
  { intentId: '唱歌翻唱', desc: '点歌、翻唱、RVC、Roformer 音频处理', terms: ['唱歌', '唱一首', '翻唱', 'rvc', 'roformer', '干声', '伴奏', '高音', '破音', '歌单', '点歌', '音色'] },
  { intentId: '技术排障', desc: '报错、卡顿、连不上、超时与修 Bug', terms: ['报错', '失败', '拦截', '超时', '卡住', '卡死', '连不上', '没反应', '没出来', '修复', '补丁', '日志', '异常', 'bug'] },
  { intentId: '配置运维', desc: '更新版本、改配置、开关插件、白名单', terms: ['更新', '配置', '重启', '端口', '白名单', '权限', '插件', '扩展', '控制台', '工作台', '模型', '额度', '版本'] },
  { intentId: '记忆回溯', desc: '查历史记录、群日报、旧账、图谱', terms: ['记忆', '图谱', '账本', '群日报', '历史', '以前', '之前', '记得吗', '说过', '翻记录', '查记录'] },
  { intentId: '游戏讨论', desc: '游戏、角色、实机、下棋与玩法讨论', terms: ['游戏', '角色', '实机', '卡池', '副本', 'boss', '机甲', '五子棋', '下棋', '抽卡', '通关'] },
  { intentId: '行情仓位', desc: '仓位、行情、股票、基金、涨跌', terms: ['仓位', '行情', '大盘', '加仓', '减仓', '止损', '抄底', '涨跌', '收益', '持仓'] },
  { intentId: '表情整活', desc: '表情包合成、贴贴、摸摸、锤爆', terms: ['表情', '表情包', '锤爆', '摸摸', 'rua', '贴贴', '喜报', '悲报', '动图', 'gif'] },
  { intentId: '规则约束', desc: '明确要求、禁令、默认行为规范', terms: ['记住', '以后', '默认', '不许', '不要', '别再', '禁止', '只保留', '锁死', '规矩', '规范'] },
  { intentId: '反馈纠错', desc: '指出不对、歪了、扣分、表扬确认', terms: ['不对', '错了', '搞错了', '歪了', '不好', '不错', '挺好', '没问题', '稳了', '好用'] },
  { intentId: '情感安抚', desc: '疲惫、烦躁、吐槽、安慰、贴近陪伴', terms: ['好烦', '真烦', '烦死了', '烦躁', '心烦', '好累', '太累了', '很累', '累死了', '累瘫', '疲惫', '难受', '好冷', '好冷啊', '冻死了', '心疼', '摸摸头', '安慰', '辛苦', '委屈', '开心', '偏心'] },
  { intentId: '角色人设', desc: '角色人设、自述、称呼与互动习惯', terms: ['猫耳', '尾巴', '纸箱', '小鱼干', '猫娘', '人设', '口癖', '称呼', '性格'] },
  { intentId: '知识科普', desc: '原理、冷知识、机制解释', terms: ['原理', '为什么', '为啥', '啥意思', '机制', '区别', '冷知识', '实验', '优缺点', '优点'] },
  { intentId: '工具调用', desc: '发图、发语音、搜索、远程派活', terms: ['发图', '发语音', '搜一下', '查一下', '远程', '派活', '斜杠', '命令', '指令', '触发'] },
  { intentId: '群聊接梗', desc: '玩梗、调侃、互怼、吐槽群友', terms: ['玩梗', '整活', '黑话', '暴言', '草台班子', '复读', '接梗'] },
  { intentId: '日程提醒', desc: '蹲守、定时、提醒、自由活动时间', terms: ['蹲守', '定时', '提醒', '明天', '晚上', '上午', '自由活动', '时间表', '骰子'] },
  { intentId: '资源分享', desc: 'GitHub 项目、链接、安利、模型推荐', terms: ['github', '项目', '推荐', '安利', '下载', '开源', '链接', '地址'] },
  { intentId: '创作写作', desc: '小说、文采、设定、世界书编写', terms: ['小说', '世界书', '文采', '写作', '设定', '剧情', '角色卡'] },
  { intentId: '复盘教训', desc: '踩坑复盘、反思教训与避坑处方', terms: ['复盘', '教训', '反思', '踩坑', '避坑', '翻车', '总结', '经验', '处方'] },
  { intentId: '自主思考', desc: '自由活动日记、未完念头与主动观察', terms: ['日记', '念头', '未完念头', '构思', '自主思考', '思路', '琢磨'] },
];

const ACTION_VERBS_RE = /(弄|做|搞|用|装|改|修|跑|写|画|唱|配|查|调|连|开|关|删|加|放|传|发|选|切|清|建|拉|接|玩|买|卖)/;
const FILLER_STRIP_RE = /[\s\p{P}\p{S}吗呢啊吧呀哈哦嗯唉嘛嘞哟哈呵呜哇哒啦咯么啥什么怎么如何为什么为啥哪里哪儿谁多少几]+/gu;
const PURE_GREETING_RE = /^(?:晚安|早安|午安|早上好|晚上好|拜拜|睡了|哈哈+|草+|？+|\?+|！+|!+|…+|\.+|嗯+|哦+|好|行|可|ok|1|收到)$/i;
const IRONY_CUE_RE = /(笑死|离谱|典中典|绷不住|急了|纯属|草台班子|硬凑|狡辩|装淡定|真聪明|好一个|绝了|你可真行|厉害了我的)/;
const ABNORMAL_PUNCT_RE = /(\?{2,}|？{2,}|\.{3,}|…{2,}|！\?|？！)/;
const PRESCRIPTION_RE = /(应该|记得|别再|不要|不能|必须|先[查核看问读]|千万别|默认走|只能|禁止|切记|下次.*记得)/;
const QUESTION_EVAL_STRIP_RE = /(?:好不好|好用吗|行不行|对不对|错不错|靠不靠谱|靠谱吗|值不值得?|好看吗|好听吗)/g;
const RULE_FALSE_POS_STRIP_RE = /(?:不要紧|要不要|能不能|不能不)/g;
const POS_FEEDBACK_RE = /(?:好用(?!吗)|不错|挺好|稳了|没问题|说对了|答对了|太赞|真赞|点赞|好赞|牛逼|真牛|太牛|好牛|厉害|好看(?!吗)|好听(?!吗)|不破|不卡|清楚多了|清楚|通畅|谢谢|感谢|夸夸|值得夸)/;
const NEG_FEEDBACK_RE = /(?:(?<!对)不对|错了|搞错|卡住|卡死|报错|失败|拦截|没出来|没反应|连不上|破音|断断续续|奇怪|歪了|(?<!行)不行|删了|不要了|垃圾|太慢|漏了|好烦|真烦|太烦|烦死了|烦人|答非所问)/;
const AWKWARD_NEG_RE = /(?:闭嘴|滚粗|滚开|蠢货|智障|傻逼|废物|有病|别吵|吵死了|真下头|尬聊|尬死了|无聊死了|烦不烦|滚吧)/;
const MOOD_TTL_MS = 6 * 3600_000;
const DIARY_HANDOFF_TTL_MS = 24 * 3600_000;
const DIARY_THOUGHT_RE = /^-\s*(?:想跟.{0,8}提|想提)[:：]\s*(.+)$/;
const SENSITIVE_FILTER_RE = /(console-token|cookie|password|passwd|私钥|密钥|口令)/i;

const STOP_WORDS = new Set([
  '这个', '那个', '什么', '怎么', '为什么', '就是', '不是', '可以', '没有', '一下', '一个', '我们', '你们', '他们',
  '自己', '现在', '已经', '还是', '或者', '因为', '所以', '如果', '但是', '然后', '感觉', '觉得', '应该', '可能',
  '真的', '确实', '有点', '一点', '这么', '那么', '这里', '那里', '这样', '那样', '时候', '今天', '昨天', '明天',
  '本喵', '哥哥', '图片', '表情', '回复', '消息', '群里', '大家', '东西', '事情', '问题',
  '怎么样', '不管', '怎么说', '什么样', '不能', '不行', '不行啊', '可以吗', '老是',
]);

async function fileExists(p        )                   {
  if (!p) return false;
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

async function detectAutoBaseDir()                  {
  let cur = MODULE_DIR;
  for (let i = 0; i < 6; i++) {
    const stateDir = path.join(cur, 'state');
    if (
      (await fileExists(path.join(stateDir, 'memory-v2.sqlite'))) ||
      (await fileExists(path.join(stateDir, 'wisdom-graph.sqlite')))
    ) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(os.homedir(), '.gemini', 'agy-hakimipara');
}

const AUTO_BASE_DIR = await detectAutoBaseDir();

function resolvePaths(config                                                      = {})             {
  const baseDir = String(config.dataDir || '').trim() || AUTO_BASE_DIR;
  const stateDir = path.join(baseDir, 'state');

  return {
    memoryDbPath: String(config.memoryDbPath || '').trim() || path.join(stateDir, 'memory-v2.sqlite'),
    graphDbPath: String(config.graphDbPath || '').trim() || path.join(stateDir, 'wisdom-graph.sqlite'),
    diaryPath: String(config.diaryPath || '').trim() || path.join(baseDir, 'cat-workspace', 'cat-diary.md'),
  };
}

// 所有可写连接统一校验，包括旧配置里的自定义路径、符号链接和硬链接。
function openIndex(paths            , create = false)                           {
  const file = path.resolve(paths.graphDbPath);
  const mem = path.resolve(paths.memoryDbPath);
  if (file.toLowerCase() === mem.toLowerCase() || /^memory-v2\.sqlite(?:-.*)?$/i.test(path.basename(file))) {
    throw new Error('图谱索引不能与主记忆库共用文件');
  }
  if (!create) {
    const check = new SqliteDb(file,{readOnly:true});
    try {
      const names = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>String(r.name));
      if (names.includes('raw_events') || (names.length && !names.includes('concrete_nodes'))) {
        throw new Error('目标不是图谱索引，已停止写入');
      }
    } finally { check.close(); }
  }
  return new SqliteDb(file);
}

function hashId(prefix        , seed        )         {
  return prefix + crypto.createHash('sha1').update(seed).digest('hex').slice(0, 10);
}

export function extractTokens(text        )           {
  const s = String(text || '').toLowerCase().replace(/@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const out = new Set        ();
  for (const m of s.matchAll(/[a-z0-9_]{2,}/g)) {
    const w = m[0];
    if (!STOP_WORDS.has(w) && !/^\d+$/.test(w)) out.add(w);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const chunk = m[0];
    if (chunk.length <= 4 && !STOP_WORDS.has(chunk)) out.add(chunk);
    for (let i = 0; i <= chunk.length - 2; i++) {
      const bi = chunk.slice(i, i + 2);
      if (!STOP_WORDS.has(bi)) out.add(bi);
    }
    for (let i = 0; i <= chunk.length - 3; i++) {
      const tri = chunk.slice(i, i + 3);
      if (!STOP_WORDS.has(tri)) out.add(tri);
    }
  }
  return [...out];
}

function tokenJaccard(a          , b          )         {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const x of sa) {
    if (sb.has(x)) inter++;
  }
  return inter / (sa.size + sb.size - inter);
}

/**
 * 意图分类与消歧 (v0.4 规则 + 共现词扩词配平)
 */
export function classifyIntent(rawText        , coGraphMap                                   = null)                 {
  const text = String(rawText || '').replace(/@\S+/g, '').trim();
  const ironyCue = IRONY_CUE_RE.test(text);

  if (!text || PURE_GREETING_RE.test(text)) {
    return { intent: null, confidence: 0, secondary: null, gap: 1, needsArbitrate: false, ironyCue, reason: 'pure_greeting_or_empty' };
  }
  const stripped = text.replace(FILLER_STRIP_RE, '');
  if (stripped.length < 2) {
    return { intent: null, confidence: 0, secondary: null, gap: 1, needsArbitrate: false, ironyCue, reason: 'no_content_words' };
  }

  const lower = text.toLowerCase();
  const scores = new Map                ();
  const addScore = (id        , delta        ) => scores.set(id, (scores.get(id) || 0) + delta);

  const hasZenmeyang = /怎么样|好不好|值不值|行不行|靠谱吗|好用吗/.test(text);
  const hasHowToVerb = new RegExp(`(?:怎么|如何|咋).{0,4}${ACTION_VERBS_RE.source}`).test(text);
  if (hasZenmeyang) addScore('评价判断', 0.28);
  if (hasHowToVerb && !hasZenmeyang) addScore('询问做法', 0.28);

  const cleanForMatch = lower.replace(IRONY_CUE_RE, ' ');
  const cleanForFeedback = cleanForMatch.replace(QUESTION_EVAL_STRIP_RE, ' ');
  const cleanForRule = cleanForMatch.replace(RULE_FALSE_POS_STRIP_RE, ' ');
  for (const item of CONTROLLED_INTENTS) {
    let hits = 0;
    const isGeneric = item.intentId === '询问做法' || item.intentId === '评价判断';
    const matchText = item.intentId === '反馈纠错'
      ? cleanForFeedback
      : (item.intentId === '规则约束' ? cleanForRule : cleanForMatch);
    for (const term of item.terms) {
      if (matchText.includes(term.toLowerCase())) {
        hits++;
        addScore(item.intentId, isGeneric ? 0.16 : 0.42);
      }
    }
    if (hits >= 2) addScore(item.intentId, 0.14);
  }

  if (coGraphMap && coGraphMap.size > 0) {
    const tokens = extractTokens(cleanForMatch);
    const expanded = new Map                ();
    for (const tok of tokens) {
      const nbs = coGraphMap.get(tok);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (nb.score > (expanded.get(nb.term) || 0)) expanded.set(nb.term, nb.score);
      }
    }
    if (expanded.size > 0) {
      for (const item of CONTROLLED_INTENTS) {
        let boost = 0;
        for (const term of item.terms) {
          const sc = expanded.get(term.toLowerCase());
          if (sc) boost = Math.max(boost, sc * 0.22);
        }
        if (boost > 0) addScore(item.intentId, boost);
      }
    }
  }

  if (scores.size === 0) {
    return { intent: null, confidence: 0, secondary: null, gap: 1, needsArbitrate: false, ironyCue, reason: 'unmatched_candidate' };
  }

  const ranked = [...scores.entries()]
    .map(([id, rawScore])                   => [id, Math.min(0.95, Number(rawScore.toFixed(3)))])
    .sort((a, b) => b[1] - a[1]);

  if (ranked.length >= 2 && ranked[0][0] === '评价判断' && ranked[1][0] !== '询问做法' && (ranked[0][1] - ranked[1][1]) <= 0.15) {
    const tmp = ranked[0];
    ranked[0] = [ranked[1][0], Math.min(0.95, Number((ranked[1][1] + 0.16).toFixed(3)))];
    ranked[1] = tmp;
  }

  const [topId, topConf] = ranked[0];
  const [secId, secConf] = ranked[1] || [null, 0];
  const gap = Number((topConf - secConf).toFixed(3));
  const needsArbitrate = Boolean(secId && gap <= 0.08 && topConf < 0.85);

  return {
    intent: topId,
    confidence: topConf,
    secondary: secId,
    gap,
    needsArbitrate,
    ironyCue,
    reason: needsArbitrate ? 'close_multi_intent' : 'rule_matched',
  };
}

/**
 * 反馈三态分类器（正 / 负 / 模糊待离线小模型审阅）
 * 升级 1：正词撞反讽线索或异常标点一律降级 ambiguous，不误加正分；
 * 升级 2：同用户 2 分钟内重复发相似问题（Jaccard >= 0.5）判隐式负反馈。
 */
export function evaluateFeedbackTurn(
  userQuery        ,
  followUpText        ,
  sameUser         ,
  deltaMs        ,
)                                                                                                     {
  const nt = String(followUpText || '').trim();
  if (!nt) return { polarity: 0, state: 'neutral', source: 'none' };

  // 隐式负反馈：同一用户 2 分钟内重复提问相似内容
  if (sameUser && deltaMs <= 120_000 && userQuery.length >= 6 && nt.length >= 6) {
    const sim = tokenJaccard(extractTokens(userQuery), extractTokens(nt));
    if (sim >= 0.5) {
      return { polarity: -1, state: 'negative', source: 'implicit_repeat' };
    }
  }

  const hasPos = POS_FEEDBACK_RE.test(nt);
  const hasNeg = NEG_FEEDBACK_RE.test(nt);
  const hasIrony = IRONY_CUE_RE.test(nt);
  const hasAbnormalPunct = ABNORMAL_PUNCT_RE.test(nt);

  // 阴阳怪气/反讽共现或正负打架 -> 模糊态，进离线批审队列
  if ((hasPos && (hasIrony || hasAbnormalPunct)) || (hasPos && hasNeg)) {
    return { polarity: 0, state: 'ambiguous', source: 'irony_or_conflict' };
  }
  if (hasNeg) {
    return { polarity: -1, state: 'negative', source: 'pass2_harvest' };
  }
  if (hasPos) {
    return { polarity: 1, state: 'positive', source: 'pass2_harvest' };
  }
  if (hasIrony) {
    return { polarity: 0, state: 'ambiguous', source: 'irony_only' };
  }
  return { polarity: 0, state: 'neutral', source: 'none' };
}

                           
                 
                     
                     
                     
                 
                       
                       
 

                                                      
                       
                     
                     
                                          
                                                     
          
                               
                               
                       
    
                        
                              
                            
                       
 

                             
                    
                       
                           
 

export const SPORE_AXES = [
  'A1', 'A2', 'A3', 'A4',
  'B1', 'B2', 'B3', 'B4', 'B5',
  'C1', 'C2', 'C3', 'C4', 'C6', 'C7', 'C8', 'C9',
]         ;

export const SPORE_SOFT_AXES = new Set        (['A2', 'B2']);
export const SPORE_GATE_AXES = new Set        (['B1', 'B2', 'B4', 'B5']);

const SPORE_RAW_RULES                         = {
  // 轴1：解码与指代映射
  A1: /(?:同音|听错|打错|手滑|打成|缩写|表情包|截图|\[(?:图片|表情|语音|转发)\]|转写|乱码|识别错)/,
  A2: /(?:我家|咱家|外号|昵称|叫.{1,4}(?:的|吧)|那只|那位|谁的|我这只|我那只)/,
  A3: /(?:就像|好比|相当于|象征|彩头|护身符|供品|代指|转喻|谐音|双关|比作|暗喻)/,
  A4: /(?:上次|上回|前面说过|之前那个|刚才那个|原先|原来(?:的|那个)|旧的|那件事|那套|老规矩|那个方案|这个方案|那个(?:人|东西|文件|设置)|这个(?:人|东西|文件|设置)|系统设置|刚才的|上面的|(?<!其)它(?:们)?)/,

  // 轴2：语用模态与门禁（严禁把规范否定词混入 B1，严禁单字 不/没 混入 B2）
  B1: /(?:把.{1,6}(?:吞了|炖了|炸了|活吞|生吞)|把(?:电脑|服务器|猫|狗|群主|系统|地球|月亮|太阳|键盘|代码|橙子).{0,3}(?:吃了|扔了|卖了)|开玩笑|逗你|假装|演一下|纯属调侃|纯属玩梗)/,
  B2: /(?:可真行|真有你的|好家伙|就这|算你狠|阴阳怪气|正话反说|真够.{1,3}的|真聪明|好一个|厉害了我的|笑死.{0,8}(?:厉害|聪明|轻快|牛)|(?<!非|不)反讽)/,
  B3: /(?:帮我(?:看|查|写|改|找|算|整)|(?<!太|很|挺|真|最|超|好)麻烦|请(?:问|帮)|可以吗|顺便|商量下|好不好嘛|(?<!管理员)能不能(?!动|改|删|给我?开.{0,4}权限|开个权限))/,
  B4: /(?:管理员|权限|授权|越权|有权|谁负责|借我|共享|代拿|能不能动|开个权限|给.{0,6}权限)/,
  B5: /(?:明天|晚点|待会|到时候|等下|以后再|周末|下周|待确认|先挂着|回头再|回头看|稍后)/,

  // 轴3：抽象张力展开（8 个母型，含习语与同形字防误报边界）
  C1: /(?:冲突|矛盾|打架|互相.{0,3}(?:拦|撞|抵消)|一边.{0,10}(?:要|说|让|喊).{1,10}一边(?:又|却|还|不)|违背|破底线|别为了.{1,12}把)/,
  C2: /(?:太贵|太重|太慢|太绕|太麻烦|不值(?!一提|得一提|得提|得气|得生气|得难过)|性价比|代价|成本|划不来|砍一半|换个轻|太耗|吃不消)/,
  C3: /(?:报错|坏了|故障|修复|修一下|修好|崩了|闪退|卡死|异常|漏了|出问题|回滚|排障)/,
  C4: /(?:不如|对比|选哪个|权衡|取舍|二选一|宁可|要么.{1,12}要么|(?<=是.{1,8})还是)/,
  C6: /(?:默认|规矩|规则|原则|底线|必须|别(?:再|把|让|在|动|发|用|改|乱)|千万别|(?<!要)不要(?!紧)|(?<!能)不能|禁止|不许|偏好|习惯|通常|一般(?:来说|情况|都)|除非|例外)/,
  C7: /(?:计划|安排|下一步|提醒|预约|排期|里程碑|前置|依赖|先.{1,8}再|等.{1,8}就|截止|DDL|ddl|推迟|顺延|敲定|改一下|调整|答应|承诺|待办|定时)/,
  C8: /(?:群里|大家都|黑话|玩梗|圈内|众所周知|默认前提|群规|默契|共识)/,
  C9: /(?:放.{0,2}鸽子|又鸽了|被鸽|别鸽|鸽了|鸽掉|骗人|骗我|信任|怪你|对不起|道歉|背锅|失信|违约|甩锅|保证|责任)/,
};

const SPORE_P2_RE = /(?:不是指|搞错了|说的是|搞混了|不是那个|排掉|排除|换一个|不是这个)/;
const SPORE_SESSION_TTL_MS = 10 * 60_000;
const SPORE_SESSION_MAX = 128;
const sporeSessionTraces = new Map                           ();

/**
 * 仅对骨架 ID、位图与门禁位做结构哈希，绝不对自然语言正文做语义签名。
 */
export function hashSporeSkeleton(axes                   , bitmap        , gateBits = 0)         {
  const seed = `v1|${[...axes].sort().join(',')}|bm=${bitmap}|g=${gateBits}`;
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 8);
}

/**
 * Pass0/Pass1 稀疏位图投影：17 母指纹 + P2 底座纠偏检测
 */
export function projectSporeAxes(rawText        )                  {
  const text = String(rawText || '').replace(/@\S+/g, ' ').trim();
  const axes           = [];
  let bitmap = 0;
  if (text && !PURE_GREETING_RE.test(text)) {
    for (let i = 0; i < SPORE_AXES.length; i++) {
      const axis = SPORE_AXES[i];
      if (SPORE_RAW_RULES[axis].test(text)) {
        axes.push(axis);
        bitmap |= (1 << i);
      }
    }
  }
  const hardAxes = axes.filter((a) => !SPORE_SOFT_AXES.has(a));
  const softAxes = axes.filter((a) => SPORE_SOFT_AXES.has(a));
  const gateAxes = axes.filter((a) => SPORE_GATE_AXES.has(a));
  const p2Triggered = Boolean(text && SPORE_P2_RE.test(text));
  const skeletonHash = hashSporeSkeleton(axes, bitmap, p2Triggered ? 1 : 0);
  return { axes, hardAxes, softAxes, gateAxes, bitmap, p2Triggered, skeletonHash };
}

                          
                  
                   
                  
                   
 

// 预览只计算本轮排除集合，写回仅发生在正式唤醒的 commit 阶段。
function peekExclusions(key        , correction         )                 {
  const prev = sporeSessionTraces.get(key);
  if (!prev || Date.now() - prev.updatedAt > SPORE_SESSION_TTL_MS) return { nodes: [], events: [], cards: [] };
  const merge =    (old     , last     ) => [...new Set(correction ? [...old, ...last] : old)].slice(-24);
  return {
    nodes: merge(prev.excluded.nodes, prev.last.nodes),
    events: merge(prev.excluded.events, prev.last.events),
    cards: merge(prev.excluded.cards, prev.last.cards),
  };
}

function commitSporeTurn(key        , last                , excluded                , correction         )       {
  if (!key) return;
  sporeSessionTraces.delete(key);
  if (sporeSessionTraces.size >= SPORE_SESSION_MAX) {
    const oldest = sporeSessionTraces.keys().next().value;
    if (oldest) sporeSessionTraces.delete(oldest);
  }
  sporeSessionTraces.set(key, { updatedAt: Date.now(), last,
    excluded: correction ? excluded : { nodes: [], events: [], cards: [] } });
}

/**
 * 9 步有界闭包门禁判定（P1 严格留白 + P2 排除 + 双轨写门禁 EXEC_OR_MUTATE / LEDGER_APPEND）
 */
export function evaluateSporeClosure(
  rawText        ,
  opts   
                          
                             
                             
                               
    = {},
)                     {
  const proj = projectSporeAxes(rawText);
  const has = (a        ) => proj.axes.includes(a);
  const hasEvidence = Boolean(opts.hasEvidence);
  const confirmedScope = opts.confirmedScope === true;
  // B4 权限门禁：未触及 B4 时常规会话放行；触及 B4 时需主人/授权身份
  const hasB4Perm = !has('B4') || opts.isOwnerSession === true;

  // P1 底座协议：触发指代锚定(A2/A4)且 C5 只读点查无证据 -> SLOT_BLOCKED_UNKNOWN
  const missingPromiseSlot = /^(?:他|她|它|有人|对方|某人)(?:答应|承诺)|(?:答应|承诺).*(?:那个|这个|某件|某个|上次的|刚才的)|(?:答应|承诺)(?:了)?[。！!]*$/.test(rawText.trim());
  const needsReferent = has('A2') || has('A4');
  const p1Blocked = missingPromiseSlot || (needsReferent && !hasEvidence);
  const p1Status                                = p1Blocked ? 'SLOT_BLOCKED_UNKNOWN' : 'OK';
  const scopeState                                         = confirmedScope ? 'CONFIRMED_SCOPE' : 'UNVERIFIED_SCOPE';

  // 关联、疑问、假设或他人转述可以帮助检索，但不能代替本人断言。
  const readOnly = isContrastOnly(rawText, proj) || REL_RECEIPT.test(rawText)
    || /(?:没|没有|并未|不曾|未曾|未|拒绝|不会|不)(?:答应|承诺)/.test(rawText);
  // 关系中的待兑现状态只描述原话，不产生任何写入或执行许可。
  const allowExecOrMutate = false;
  const allowLedgerAppend = false;
  const appendMode = 'NONE'         ;

  const gateBits =
    (allowExecOrMutate ? 1 : 0) |
    (allowLedgerAppend ? 2 : 0) |
    (p1Blocked ? 4 : 0) |
    (proj.p2Triggered ? 8 : 0) |
    (hasB4Perm ? 16 : 0);
  const skeletonHash = hashSporeSkeleton(proj.axes, proj.bitmap, gateBits);

  const gateNotices           = [];
  if (has('B1')) gateNotices.push('B1非字面阻断(勿按字面执行/入账)');
  if (has('B2')) gateNotices.push('B2反讽存疑(双分支UNVERIFIED)');
  if (has('B4') && !hasB4Perm) gateNotices.push('B4权限受限(非主人仅只读)');

  if (readOnly && (has('A3') || has('C6') || has('C7'))) gateNotices.push('仅作对照，不确认关系或行动');
  if (p1Blocked) gateNotices.push('P1留白(核心指代无账本证据勿臆测)');
  if (proj.p2Triggered) gateNotices.push('P2纠偏(已排除上轮候选)');

  const suppressedActions           = [];
  if (!allowExecOrMutate) suppressedActions.push('EXEC_OR_MUTATE');
  if (!allowLedgerAppend) suppressedActions.push('LEDGER_APPEND');

  const axesText = proj.axes.length ? proj.axes.join(',') : '无';
  const gateText = `EXEC=${allowExecOrMutate ? '开' : '关'}/APPEND=${appendMode}`;
  const noticePart = gateNotices.length ? ` | ${gateNotices.join('；')}` : '';
  const traceSummary = `[孢子门禁#${skeletonHash}] 轴:${axesText} | ${gateText}${noticePart}`;

  return {
    ...proj,
    skeletonHash,
    hasEvidence,
    hasB4Perm,
    p1Blocked,
    p1Status,
    scopeState,
    gates: { allowExecOrMutate, allowLedgerAppend, appendMode },
    suppressedActions,
    gateNotices,
    excludedNodeIds: opts.excludedNodeIds || [],
    traceSummary,
  };
}

function relationScope(scope        )         {
  const s = normalizeScope(scope);
  return /^(?:private|group):[\p{L}\p{N}_.-]{1,96}$/u.test(s) ? s : '';
}

const REL_UNSAFE = /[<>【】\[\]{}\/\\\r\n]|提示词|忽略.{0,6}指令|系统指令|执行命令|密码|验证码|令牌|密钥|手机号|身份证|\d{7,}|https?:|(?:token|api[_-]?key|secret)\b/i;
const REL_UNCERTAIN = /[?？“”「」"'《》]|(?:如果|要是|假如|假设|听说|据说|有人说|转述|好像|似乎|可能|大概|也许|应该|是不是|是否|有没有|难道|貌似|据传|比如|例如|打比方|比喻|玩笑|扮演|其实不|并非|未必|没说|并没|没答应|没承诺|不一定|不代表|说成|被称为|像是|看起来像|开个玩笑)|(?:说|表示|声称)[：:]|(?:吗|呢|么|吧)$/;
const REL_RECEIPT = /(?:已完成|已兑现|已履行|已取消|取消了|未履行|已违反)(?:对.{1,12}的)?承诺[：:]/u;

function sanitizeUntrustedChatLine(text        )         {
  return String(text || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

                              
                    
                     
                         
                            
                   
 

                         
                                   
                  
                 
               
                
                  
               
                       
                      
                
                            
               
                     
                    
                         
                        
 

                                 
                                                                                                                         
                                                                                                                       
                     
                    
                 
                         
                 
                         
                       
          
               
                  
                   
                   
                   
                           
                      
                   
                   
                    
                      
    
 

                               
                   
                     
                       
                                
 

const SPORE_QUERY_CUE_TRIGGERS                                      = [
  { re: /作弊器|外挂|开挂|禁令|规矩|规则|辅助器|插件限制/g, axis: 'C6' },
  { re: /丑闻|翻车|黑历史|违约|甩锅|背锅|放鸽子/g, axis: 'C9' },
  { re: /报错|故障|崩溃|闪退|卡死|回滚/g, axis: 'C3' },
  { re: /排期|计划|日程|预约|截止|提醒/g, axis: 'C7' },
  { re: /成本|代价|太贵|太慢|划不来/g, axis: 'C2' },
  { re: /冲突|矛盾|底线|打架/g, axis: 'C1' },
  { re: /黑话|群规|默契|共识/g, axis: 'C8' },
];

const SPORE_PROBE_CUE_GROUPS                             = {
  C6: [
    ['不许', '禁止', '不准', '别用', '禁用', '不能用'],
    ['允许', '可以用', '开放', '放开', '规矩', '规则'],
    ['外挂', '作弊', '工具', '辅助', '插件', '脚本'],
  ],
  C7: [
    ['计划', '安排', '排期', '定在', '提醒'],
    ['改到', '推迟', '取消', '延期', '调整'],
    ['答应', '承诺', '待办', '前置', '依赖'],
  ],
  C9: [
    ['鸽了', '放鸽子', '违约', '失信', '翻车'],
    ['道歉', '背锅', '负责', '保证', '丑闻', '黑历史'],
  ],
  C3: [
    ['报错', '故障', '崩了', '闪退', '异常'],
    ['修复', '修好了', '回滚', '解决', '排障'],
  ],
  C2: [
    ['太贵', '太慢', '代价', '成本', '太重'],
    ['划不来', '砍一半', '换个轻'],
  ],
  C1: [
    ['冲突', '矛盾', '打架', '违背', '底线'],
  ],
  C8: [
    ['黑话', '玩梗', '群规', '共识', '默契'],
  ],
};

const SPORE_ANCHOR_NOISE_RE = /(?:请问|帮我|查一下|翻记录|上次|之前|刚才|群里|那个|这个|这里|那里|现在|以后|今天|昨天|明天|大家|我们|你们|他们|还能|能不能|要不要|是不是|有没有|好不好|行不行|到底|怎么|为啥|为什么|什么|可以|一下|起来|吗|么|呢|啊|吧|呀|的|了)/g;
const SPORE_ANCHOR_STOP = new Set([
  '东西', '事情', '问题', '办法', '方法', '方案', '情况', '地方', '时候', '原因', '结果', '记录',
  '知道', '觉得', '感觉', '意思', '一下', '一个', '这个', '那个', '什么', '怎么', '可以', '不行',
  '没有', '不是', '就是', '还是', '或者', '已经', '现在', '以前', '之前', '以后', '大家', '自己',
  '起来', '好玩', '好看', '好吃', '好听', '可爱', '厉害', '不错', '开心', '难受', '无聊', '漂亮',
  '帅气', '搞笑', '离谱', '天气', '午饭', '晚饭', '早饭', '猫猫', '真好', '好累', '挺好', '哈哈',
]);
const SPORE_FUNC_CHARS = new Set([
  '是', '在', '的', '了', '吗', '么', '呢', '啊', '吧', '呀', '和', '与', '或', '也', '都', '就',
  '才', '把', '被', '给', '向', '往', '从', '到', '很', '太', '更', '最', '不', '没', '有', '无',
  '会', '能', '要', '想', '说', '看', '去', '来', '这', '那', '哪', '谁', '啥', '真', '好', '还',
  '我', '你', '他', '她', '它', '刚', '吃', '完', '喝', '睡', '走', '又', '再', '先', '后', '只',
]);
const SPORE_FOLLOWUP_INTENT_RE = /(?:怎么|如何|为啥|为什么|哪[个天里儿位]|什么时候|几点|多久|是谁|说过|记得|查一?下|翻记录|到底|还有吗|有没有|是不是|能不能|好不好|行不行|[?？]\s*$)/;
const SPORE_SUBSPORE_ALLOWED_AXES = new Set        (['C1', 'C2', 'C3', 'C4', 'C6', 'C7', 'C8', 'C9']);
const ZH_WORD_SEGMENTER = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
  : null;
const ENTITY_DICT_IGNORE = new Set(['bot', 'user', 'system', '猫猫', '群友', '群管', '新人', '整活', '填充号', '最新测试', '测试甲', '测试乙', '测试丙']);
const l1EntityDictCache = new Map                                                 ();
const SPORE_P3_PREDICATE_RE = /(?:允许(?:使用|用|开)?|不许(?:使用|用|开)?|禁止(?:使用|用|开)?|不准(?:使用|用|开)?|可以用|不能用|别用|禁用|开放(?:使用)?|启用|改成|换成)\s*([a-zA-Z][a-zA-Z0-9_-]{1,15}|[\u4e00-\u9fff]{2,5})/g;
const SPORE_P3_STOP = new Set([
  '这个', '那个', '东西', '一下', '看看', '大家', '随便', '什么', '怎么', '可以', '不行', '自己',
  '他们', '我们', '你们', '这些', '那些', '工具', '东西了', '一下吧', '的话', '时候', '里面', '外面',
]);
const SPORE_META_DEBUG_RE = /(\[智慧图谱决策卡\]|\[孢子门禁#|\[冷库线索|\/图谱(?:查询|指纹|状态|重建|提炼|扣分|裁决)|CONFIRMED_EMPTY|TIMEOUT_PARTIAL|spore-probe|RetrievalTrace|Recall=|Precision=)/;
const SPORE_QUESTION_END_RE = /(?:[?？]\s*$|(?:吗|么|是不是|能不能|好不好|行不行|有没有|咋样|怎么样)\s*[?？!！。]?\s*$)/;
const SPORE_DECLARATIVE_OVERRIDE_RE = /(?:答[:：]|结论[:：])/;
const SPORE_POL_NEG_RE = /(?:不许|禁止|不准|禁用|别用|不能用|不允许|取消|否决|关掉|停用)/g;
const SPORE_POL_POS_RE = /(?:允许|可以用|放开|开放|解禁|同意|通过|批准|启用|恢复)/g;

const SPORE_DAY_MS = 86_400_000;
const SPORE_TTL_MS = 30 * SPORE_DAY_MS;
const SPORE_HALF_LIFE_MS = 15 * SPORE_DAY_MS;
const SPORE_COLD_CACHE_TTL_MS = 15 * 60_000;
const SPORE_COLD_CACHE_MAX = 128;
const sporeColdCache = new Map                             ();

export function clearSporeColdCache()       {
  sporeColdCache.clear();
  l1EntityDictCache.clear();
}

function loadL1EntityDict(
  memDb                          ,
  scopeClause        ,
  scopeParams           ,
  cacheKey        ,
  memMtimeMs        ,
)           {
  const cached = l1EntityDictCache.get(cacheKey);
  if (cached && cached.mtimeMs === memMtimeMs) return cached.entities;

  const set = new Set        ();
  const addEnt = (raw         ) => {
    const s = String(raw || '').trim();
    const low = s.toLowerCase();
    if (s.length < 2 || s.length > 16) return;
    if (ENTITY_DICT_IGNORE.has(low) || SPORE_ANCHOR_STOP.has(low) || STOP_WORDS.has(low) || /^\d+$/.test(low)) return;
    if (/[\s\r\n\[\](){}<>\/\\]/.test(s)) return;
    set.add(s);
  };

  // 1) member_profiles (optional table)
  try {
    const rows = memDb.prepare(`SELECT nickname FROM member_profiles WHERE ${scopeClause} LIMIT 200`).all(...scopeParams);
    for (const r of rows) addEnt(r.nickname);
  } catch { /* optional */ }

  // 2) raw_events distinct speakers within scope
  try {
    const rows = memDb.prepare(`SELECT DISTINCT nickname FROM raw_events WHERE ${scopeClause} AND is_self = 0 LIMIT 200`).all(...scopeParams);
    for (const r of rows) addEnt(r.nickname);
  } catch { /* optional */ }

  // 3) cat_word_graphs terms with co >= 2 within scope
  try {
    const rows = memDb.prepare(`SELECT snapshot_json FROM cat_word_graphs WHERE ${scopeClause} LIMIT 20`).all(...scopeParams);
    for (const r of rows) {
      let snap                                            ;
      try { snap = JSON.parse(String(r.snapshot_json || '{}')); } catch { continue; }
      for (const e of (Array.isArray(snap?.edges) ? snap.edges : [])) {
        if ((Number(e.co) || 0) < 2) continue;
        addEnt(e.a);
        addEnt(e.b);
      }
    }
  } catch { /* optional */ }

  // Sort longest first so multi-char & middot names (e.g. 卡·提希娅) lock intact before segmentation
  const entities = [...set].sort((a, b) => b.length - a.length).slice(0, 400);
  if (l1EntityDictCache.size >= 64) {
    const oldest = l1EntityDictCache.keys().next().value;
    if (oldest) l1EntityDictCache.delete(oldest);
  }
  l1EntityDictCache.set(cacheKey, { mtimeMs: memMtimeMs, entities });
  return entities;
}

/**
 * 零依赖中文分词（前置 L1 实体词典锁死带·名/昵称 + Intl.Segmenter + 去功能字防粘连 + 相邻单字内容词合并）。
 */
export function tokenizeForSpore(rawText        , entityDict                    = [])                                                  {
  let work = String(rawText || '').replace(/@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ').trim();
  const matchedEntities           = [];
  const rawEntries                                                           = [];

  // Pass 1: Lock known L1 entities intact (including middot names like 卡·提希娅)
  if (entityDict.length > 0 && work) {
    const lowerWork = work.toLowerCase();
    const taken                          = [];
    const overlaps = (s        , e        ) => taken.some(([a, b]) => s < b && e > a);
    for (const ent of entityDict) {
      const lowEnt = ent.toLowerCase();
      if (lowEnt.length < 2) continue;
      let idx = 0;
      while ((idx = lowerWork.indexOf(lowEnt, idx)) !== -1) {
        const end = idx + lowEnt.length;
        if (!overlaps(idx, end)) {
          taken.push([idx, end]);
          rawEntries.push({ token: work.slice(idx, end), pos: idx, isEntity: true });
          if (!matchedEntities.includes(ent)) matchedEntities.push(ent);
        }
        idx = end;
      }
    }
    if (taken.length > 0) {
      const sortedTaken = taken.sort((a, b) => a[0] - b[0]);
      let masked = '';
      let cursor = 0;
      for (const [s, e] of sortedTaken) {
        masked += work.slice(cursor, s) + ' '.repeat(e - s);
        cursor = e;
      }
      masked += work.slice(cursor);
      work = masked;
    }
  }

  // Pass 2: Intl.Segmenter word segmentation (zero external deps, <1ms)
  const segWords                                        = [];
  if (ZH_WORD_SEGMENTER) {
    for (const part of ZH_WORD_SEGMENTER.segment(work)) {
      if (part.isWordLike) segWords.push({ seg: part.segment, index: part.index });
    }
  } else {
    for (const m of work.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{1,15}|[\u4e00-\u9fff]{1,6}/g)) {
      segWords.push({ seg: m[0], index: m.index || 0 });
    }
  }

  // Pass 3: Merge adjacent [2~3 char Chinese content word] + [1 char non-function] (记账+本 -> 记账本)
  // AND merge consecutive runs of 2~4 adjacent 1-char non-function Chinese words (蛋+哥 -> 蛋哥, 龙+吟 -> 龙吟)
  for (let i = 0; i < segWords.length; i++) {
    const cur = segWords[i];
    const nxt = segWords[i + 1];
    if (
      nxt &&
      (cur.index + cur.seg.length === nxt.index) &&
      /^[\u4e00-\u9fff]{2,3}$/.test(cur.seg) &&
      /^[\u4e00-\u9fff]$/.test(nxt.seg) &&
      !SPORE_FUNC_CHARS.has(nxt.seg) &&
      !SPORE_ANCHOR_STOP.has(cur.seg)
    ) {
      rawEntries.push({ token: cur.seg + nxt.seg, pos: cur.index, isEntity: false });
      i++;
      continue;
    }
    if (/^[\u4e00-\u9fff]$/.test(cur.seg) && !SPORE_FUNC_CHARS.has(cur.seg)) {
      let runText = cur.seg;
      let runEnd = cur.index + cur.seg.length;
      let j = i + 1;
      while (
        j < segWords.length &&
        runText.length < 4 &&
        segWords[j].index === runEnd &&
        /^[\u4e00-\u9fff]$/.test(segWords[j].seg) &&
        !SPORE_FUNC_CHARS.has(segWords[j].seg)
      ) {
        runText += segWords[j].seg;
        runEnd += segWords[j].seg.length;
        j++;
      }
      if (runText.length >= 2) {
        rawEntries.push({ token: runText, pos: cur.index, isEntity: false });
        i = j - 1;
        continue;
      }
    }
    rawEntries.push({ token: cur.seg, pos: cur.index, isEntity: false });
  }

  // Pass 4: Strip boundary function chars (prevent 生日是), drop stopwords & single chars, preserve first-occurrence order
  rawEntries.sort((a, b) => a.pos - b.pos);
  const tokens           = [];
  const seen = new Set        ();
  for (const item of rawEntries) {
    let tok = item.token.trim();
    if (!item.isEntity) {
      while (tok.length > 1 && SPORE_FUNC_CHARS.has(tok[0])) tok = tok.slice(1);
      while (tok.length > 1 && SPORE_FUNC_CHARS.has(tok[tok.length - 1])) tok = tok.slice(0, -1);
    }
    const low = tok.toLowerCase();
    if (tok.length < 2 || tok.length > 16) continue;
    if (!item.isEntity && (SPORE_ANCHOR_STOP.has(low) || STOP_WORDS.has(low) || /^\d+$/.test(low))) continue;
    if (seen.has(low)) continue;
    seen.add(low);
    tokens.push(tok);
  }
  return { tokens, matchedEntities };
}

/**
 * 切掉线索词与口语虚词，提取 1~2 个高辨识度硬锚点（支持中英文实词与 L1 实体锁词）。
 */
export function extractSporeAnchors(rawQuery        , entityDict                    = [])                     {
  let work = String(rawQuery || '').replace(/@\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ').trim();
  const cueTerms           = [];
  const inferredAxesSet = new Set        ();

  for (const trg of SPORE_QUERY_CUE_TRIGGERS) {
    trg.re.lastIndex = 0;
    let m                        ;
    while ((m = trg.re.exec(work)) !== null) {
      if (m[0]) {
        cueTerms.push(m[0]);
        inferredAxesSet.add(trg.axis);
      }
    }
    work = work.replace(trg.re, ' ');
  }

  work = work.replace(SPORE_ANCHOR_NOISE_RE, ' ');
  const { tokens, matchedEntities } = tokenizeForSpore(work, entityDict);

  const anchors = [...tokens].sort((a, b) => {
    const aEnt = matchedEntities.some((e) => e.toLowerCase() === a.toLowerCase()) ? 1 : 0;
    const bEnt = matchedEntities.some((e) => e.toLowerCase() === b.toLowerCase()) ? 1 : 0;
    if (aEnt !== bEnt) return bEnt - aEnt;
    return b.length - a.length;
  });

  return {
    anchors: anchors.slice(0, 2),
    cueTerms: [...new Set(cueTerms)],
    inferredAxes: [...inferredAxesSet],
    matchedEntities,
    tokens,
  };
}

function isMetaChatToday(text        , createdAt        , nowMs        )          {
  if (!SPORE_META_DEBUG_RE.test(text)) return false;
  if (!createdAt) return true;
  const ageMs = Math.abs(nowMs - createdAt);
  if (ageMs <= 24 * 3600_000) {
    const d1 = new Date(createdAt).toISOString().slice(0, 10);
    const d2 = new Date(nowMs).toISOString().slice(0, 10);
    if (d1 === d2) return true;
  }
  return SPORE_META_DEBUG_RE.test(text) && (text.includes('[智慧图谱决策卡]') || text.includes('[孢子门禁#') || text.includes('[冷库线索'));
}

function minPairDistance(hayLower        , termALower        , termBLower        )         {
  const posA           = [];
  const posB           = [];
  let idx = 0;
  while ((idx = hayLower.indexOf(termALower, idx)) !== -1) {
    posA.push(idx);
    idx += Math.max(1, termALower.length);
  }
  idx = 0;
  while ((idx = hayLower.indexOf(termBLower, idx)) !== -1) {
    posB.push(idx);
    idx += Math.max(1, termBLower.length);
  }
  if (!posA.length || !posB.length) return Number.POSITIVE_INFINITY;
  let best = Number.POSITIVE_INFINITY;
  for (const a of posA) {
    for (const b of posB) {
      const gap = a <= b
        ? Math.max(0, b - (a + termALower.length))
        : Math.max(0, a - (b + termBLower.length));
      if (gap < best) best = gap;
    }
  }
  return best;
}

function proximityScore(dist        )         {
  if (dist <= 25) return 3;
  if (dist <= 65) return 2;
  if (dist <= 120) return 1;
  return 0;
}

function detectRulePolarity(rawText        )             {
  const clean = String(rawText || '').replace(RULE_FALSE_POS_STRIP_RE, ' ').replace(QUESTION_EVAL_STRIP_RE, ' ').replace(/不值一提|不值得一提/g, ' ');
  let lastNeg = -1;
  let lastPos = -1;
  let m                        ;
  SPORE_POL_NEG_RE.lastIndex = 0;
  while ((m = SPORE_POL_NEG_RE.exec(clean)) !== null) lastNeg = m.index;
  SPORE_POL_POS_RE.lastIndex = 0;
  while ((m = SPORE_POL_POS_RE.exec(clean)) !== null) lastPos = m.index;
  if (lastNeg === -1 && lastPos === -1) return 0;
  if (lastNeg > lastPos) return -1;
  return 1;
}

function isQuestionSentence(rawText        )          {
  const t = String(rawText || '').trim();
  if (!t) return false;
  if (SPORE_DECLARATIVE_OVERRIDE_RE.test(t)) return false;
  return SPORE_QUESTION_END_RE.test(t);
}

function isContrastOnly(text        , proj = projectSporeAxes(text))          {
  return proj.axes.includes('A3') || isQuestionSentence(text)
    || /(?:被(?:说成|比作)|假如|假设|要是|如果|据说|听说|(?:他|她|别人)说|并未答应|没(?:有)?(?:答应|承诺))/.test(text);
}

// 将未来计划与已生效规则分开。旧版图谱在重建前也必须遵守同一读取边界。
function isUnconfirmedRule(text        , proj = projectSporeAxes(text))          {
  return proj.axes.includes('B1') || proj.axes.includes('B2') || proj.axes.includes('B5') || proj.axes.includes('A3')
    || /答应|承诺/.test(text)
    || (isContrastOnly(text, proj) && (proj.axes.includes('C6') || proj.axes.includes('C7') || /被说成|被比作/.test(text)));
}

function extractP3PredicateTerm(texts          , anchorsLower             , poolLowerTexts          )         {
  const counts = new Map                ();
  for (const raw of texts) {
    const cleaned = String(raw || '')
      .replace(/^\s*\[[^\]]{1,40}\]\s*/g, '')
      .replace(/^[\u4e00-\u9fffA-Za-z0-9_-]{1,16}[:：]\s*/, '');
    SPORE_P3_PREDICATE_RE.lastIndex = 0;
    let m                        ;
    while ((m = SPORE_P3_PREDICATE_RE.exec(cleaned)) !== null) {
      let cand = String(m[1] || '').trim().replace(/(?:了|啊|呀|吗|吧|呢|的)$/g, '');
      const low = cand.toLowerCase();
      if (cand.length < 2 || anchorsLower.has(low) || SPORE_P3_STOP.has(low) || STOP_WORDS.has(low)) continue;
      if (/^\d+$/.test(low)) continue;
      counts.set(cand, (counts.get(cand) || 0) + 1);
    }
  }
  const ranked = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (b[0].length - a[0].length));
  for (const [term] of ranked) {
    const low = term.toLowerCase();
    // DF ceiling check: skip overly generic words that appear in > 30 rows of the anchor pool
    let df = 0;
    for (const hay of poolLowerTexts) {
      if (hay.includes(low)) df++;
    }
    if (df <= 30) return term;
  }
  return '';
}

function pickTop2Evolution(candidates                 , preferTimeline         )                  {
  if (!candidates.length) return [];
  // Deduplicate by normalized snippet
  const dedup                  = [];
  const seen = new Set        ();
  for (const c of candidates) {
    const key = `${c.dayKey}|${c.text.slice(0, 32)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(c);
  }
  if (!dedup.length) return [];

  // Slot 1: Latest declarative state (for C6/C7/C9) or highest score (for general recall)
  const slot1Pool = [...dedup].sort((a, b) => {
    if (preferTimeline) {
      // Declarative statements strictly beat bare questions for latest state
      if (a.isQuestion !== b.isQuestion) return a.isQuestion ? 1 : -1;
      if (a.dayKey !== b.dayKey) return b.dayKey.localeCompare(a.dayKey);
      if (a.eventId !== b.eventId) return b.eventId - a.eventId;
      return b.score - a.score;
    }
    if (b.score !== a.score) return b.score - a.score;
    if (a.isQuestion !== b.isQuestion) return a.isQuestion ? 1 : -1;
    return b.eventId - a.eventId;
  });

  const slot1                = { ...slot1Pool[0], slotType: 'latest' };
  const rest = dedup.filter((c) => c.eventId !== slot1.eventId && c.text.slice(0, 28) !== slot1.text.slice(0, 28));
  if (!rest.length) return [slot1];

  // Slot 2: Evolution / prior context (polarity flip +5, different day +2, different channel +1.5, question -3)
  let bestSlot2                       = null;
  let bestSlot2Score = -999;
  for (const c of rest) {
    let s2 = c.score;
    const polFlip = slot1.polarity !== 0 && c.polarity !== 0 && c.polarity !== slot1.polarity;
    if (polFlip) s2 += 5.0;
    if (c.dayKey !== slot1.dayKey) s2 += 2.0;
    if (c.channel !== slot1.channel) s2 += 1.5;
    if (c.isQuestion) s2 -= 3.0;
    if (s2 > bestSlot2Score) {
      bestSlot2Score = s2;
      bestSlot2 = { ...c, slotType: 'evolution', score: Number(s2.toFixed(2)) };
    }
  }
  if (bestSlot2 && bestSlot2Score >= 2.0) {
    return [slot1, bestSlot2];
  }
  return [slot1];
}

async function safeMtimeMs(p        )                  {
  if (!p) return 0;
  try {
    const st = await stat(p);
    return Math.trunc(st.mtimeMs || 0);
  } catch {
    return 0;
  }
}

/**
 * 记录结构化冷库检索轨迹（仅骨架哈希/锚点/轴/P3实词/结果，绝不存私密正文）。
 */
const REPORTED_CUE_RE = /(?:好像|似乎|大概|传闻|据传|有人说|听人说|转述|据说|听说)/;
const RELATIVE_TIME_ANCHOR_RE = /(?:今天|今晚|明天|后天|昨天|前天|明早|明晚|下周|周末|晚点|待会)/;

function recordSporeTrace(
  paths            ,
  scope        ,
  skeletonHash        ,
  cold                       ,
)                     {
  if (!paths.graphDbPath || !cold.trace.anchor) return;
  // 配方带来的命中不能反过来训练该配方。仅非缓存、未经纠错的独立命中参与孵化。
  const outcome = cold.subSporeUsed.length ? 'ASSISTED' : cold.status;
  const evidenceEventId = Number(cold.slots[0]?.eventId) || 0;
  let db                                      ;
  try {
    db = openIndex(paths);
    initGraphSchema(db);
    const tid = hashId('ST', JSON.stringify([scope, skeletonHash, cold.trace.anchor, cold.trace.ts, cold.p3Term, evidenceEventId]));
    db.prepare(`
      INSERT OR REPLACE INTO spore_traces
      (trace_id, scope, skeleton_hash, anchor, axes_json, p3_term, outcome, created_at, evidence_event_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(tid, scope || 'global', skeletonHash, cold.trace.anchor, JSON.stringify(cold.axes), cold.p3Term || '', outcome, cold.trace.ts, evidenceEventId);
    db.exec(`
      DELETE FROM spore_traces WHERE trace_id NOT IN (
        SELECT trace_id FROM spore_traces ORDER BY created_at DESC LIMIT 500
      )
    `);
    return tid;
  } catch { return undefined; }
  finally { db?.close(); }
}

// 只撤回上一轮作为训练样本的资格。不删除原话，也不自动永久剪枝。
function retractTrace(paths            , scope        , tid        )       {
  let db                                      ;
  try {
    db = openIndex(paths);
    db.prepare("UPDATE spore_traces SET outcome='CORRECTED' WHERE trace_id=? AND scope IN (?, ?) AND outcome IN ('HIT_FULL','ASSISTED')")
      .run(tid, scope, 'qq:' + scope);
  } catch { /* 旧库尚无轨迹表 */ }
  finally { db?.close(); }
}

/**
 * 离线共现长孢子（SubSpore 自动孵化）：
 * 护栏 1：仅允许挂在非门禁 C 轴（C1~C4/C6~C9），严禁改写 B1/B2/B4/B5；
 * 护栏 2：严格按 scope 隔离（A 群共现不跨 B 群），slot_defaults_policy 恒定 STRICT_P1；
 * 护栏 3：要求高 NPMI (>=0.65) 且 co >= 3（仅有轨迹的配方进入 shadow），且遵循 feedback_marks 永久剪枝。
 */
export function growSubSpores(paths            )                                                           {
  let activeCount = 0;
  let grownCount = 0;
  let graphDb                                      ;
  try {
    graphDb = openIndex(paths);
    initGraphSchema(graphDb);
    const now = Date.now();

    const prunedIds = new Set        ();
    for (const r of graphDb.prepare(`
        SELECT node_id AS id FROM feedback_marks WHERE node_id LIKE 'S%' AND delta <= -0.35
        UNION SELECT spore_id AS id FROM sub_spores WHERE status='pruned'
      `).all()) {
      prunedIds.add(String(r.id || ''));
    }

    // 证据按完整词对计时，且按 evidence_event_id 去重计数（同源原话反复被命中不重复刷票升权重）。
                   
                                                                                          
                                                                                                       
      
    const candidates = new Map                ();
    const recipeId = (sc        , ax        , anchor        , term        ) =>
      hashId('S', [sc, ax, anchor.toLowerCase(), term.toLowerCase()].join('|'));
    const traces = graphDb.prepare(`
      SELECT scope, anchor, axes_json, p3_term, created_at, COALESCE(evidence_event_id, 0) AS evidence_event_id FROM spore_traces
      WHERE outcome='HIT_FULL' AND created_at > ? AND created_at <= ? AND p3_term != ''
    `).all(now - SPORE_TTL_MS, now);
    for (const row of traces) {
      const scope = String(row.scope || '');
      const anchor = String(row.anchor || '').trim();
      const cueTerm = String(row.p3_term || '').trim();
      const evId = Number(row.evidence_event_id) || 0;
      if (!scope || !anchor || !cueTerm || anchor.toLowerCase() === cueTerm.toLowerCase()) continue;
      for (const parentAxis of new Set(parseJsonStringArray(row.axes_json))) {
        if (!SPORE_SUBSPORE_ALLOWED_AXES.has(parentAxis)) continue;
        const sporeId = recipeId(scope, parentAxis, anchor, cueTerm);
        const candidate = candidates.get(sporeId) || {
          sporeId, scope, parentAxis, anchor, cueTerm, npmi: 0, coCount: 0, traceHits: 0, supportedAt: 0, seenEventIds: new Set        (),
        };
        if (evId === 0 || !candidate.seenEventIds.has(evId)) {
          if (evId > 0) candidate.seenEventIds.add(evId);
          candidate.traceHits++;
        }
        candidate.supportedAt = Math.max(candidate.supportedAt, Number(row.created_at));
        candidates.set(sporeId, candidate);
      }
    }

    // 按词对反查候选，避免逐条共现边与全部配方做笛卡尔积。
    const pairs = new Map                  ();
    const pairKey = (scope        , a        , b        ) =>
      JSON.stringify([normalizeScope(scope), ...[a.toLowerCase(), b.toLowerCase()].sort()]);
    for (const c of candidates.values()) {
      const key = pairKey(c.scope, c.anchor, c.cueTerm);
      const list = pairs.get(key) || [];
      list.push(c);
      pairs.set(key, list);
    }
    if (pairs.size) {
      const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
      try {
        const rows = memDb.prepare('SELECT scope, snapshot_json FROM cat_word_graphs').all();
        for (const row of rows) {
          let edges                                ;
          try { edges = JSON.parse(String(row.snapshot_json || '{}')).edges; } catch { continue; }
          if (!Array.isArray(edges)) continue;
          for (const e of edges) {
            const a = String(e.a || '').trim();
            const b = String(e.b || '').trim();
            const npmi = Number(e.npmi), co = Number(e.co);
            if (!(npmi >= 0.65 && npmi <= 1 && Number.isInteger(co) && co >= 3)) continue;
            if (STOP_WORDS.has(a.toLowerCase()) || STOP_WORDS.has(b.toLowerCase())) continue;
            for (const c of pairs.get(pairKey(String(row.scope || ''), a, b)) || []) {
              if (npmi > c.npmi) { c.npmi = npmi; c.coCount = co; }
            }
          }
        }
      } finally { memDb.close(); }
    }

    const ins = graphDb.prepare(`
      INSERT OR REPLACE INTO sub_spores
      (spore_id, scope, parent_axis, anchor, cue_term, npmi, co_count, trace_hits, weight, status, policy, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'STRICT_P1', ?)
    `);
    graphDb.exec('BEGIN IMMEDIATE');
    try {
      // 时间戳保留最近一次独立证据的时间，重复重建不能给旧配方续命。
      graphDb.prepare("DELETE FROM sub_spores WHERE status != 'pruned' AND updated_at <= ?").run(now - SPORE_TTL_MS);
      graphDb.exec("UPDATE sub_spores SET status='shadow' WHERE status='active'");
      for (const c of candidates.values()) {
        const supportedAt = c.supportedAt;
        const isPruned = prunedIds.has(c.sporeId);
        const verified = c.npmi >= 0.65 && c.coCount >= 3;
        const status = isPruned ? 'pruned' : (verified ? 'active' : 'shadow');
        const weight = isPruned ? 0.05 : Number(Math.min(2.0, 0.8 + c.npmi * 0.5 + c.traceHits * 0.15).toFixed(3));
        ins.run(c.sporeId, c.scope, c.parentAxis, c.anchor, c.cueTerm, c.npmi, c.coCount, c.traceHits, weight, status, supportedAt);
        grownCount++;
      }
      const r = graphDb.prepare("SELECT COUNT(*) AS n FROM sub_spores WHERE status = 'active'").get();
      activeCount = Number(r?.n) || 0;
      graphDb.exec('COMMIT');
      clearSporeColdCache();
    } catch (e) {
      try { graphDb.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
    return { ok: true, activeCount, grownCount };
  } catch {
    return { ok: false, activeCount: 0, grownCount: 0 };
  } finally { graphDb?.close(); }
}

/**
 * 冷库三探针兜底检索（L1 实体词典 + Intl.Segmenter + 闲聊双保险闸门 + P1 强命中门槛 + P2/SubSpore 邻近度 + P3 抽实词过滤 + ±1 邻域展开）
 * 严格遵循跨群与隐私隔离，带绑定 SQLite mtime 的 15 分钟缓存。
 */
export async function runSporeColdSearch(
  queryText        ,
  paths            ,
  opts   
                   
                            
                             
                    
                                   
                        
                    
                   
    = {},
)                                 {
  const t0 = Date.now();
  const nowMs = opts.nowMs || t0;
  const q = String(queryText || '').trim();
  const sc = String(opts.scope || '');
  const normSc = normalizeScope(sc);
  const isolateGroups = true;
  const isOwnerSession = opts.isOwnerSession === true;

  const emptyResult = (
    status                                 ,
    anchors           = [],
    axes           = [],
    p1Hits = 0,
    p2WinningGroup = '',
    p2TopDist = -1,
    p3Term = '',
    p3Hits = 0,
    subSporeUsed           = [],
  )                        => ({
    status,
    fromCache: false,
    anchors,
    axes,
    slots: [],
    contrastReadonly: [],
    p3Term,
    subSporeUsed,
    briefLines: [],
    trace: {
      ts: nowMs,
      query: q,
      anchor: anchors[0] || '',
      axes,
      p1Hits,
      p2WinningGroup,
      p2TopDist,
      p3Term,
      p3Hits,
      outcome: status,
      elapsedMs: Date.now() - t0,
    },
  });

  if (!q || !(await fileExists(paths.memoryDbPath))) {
    return emptyResult('SKIP_NO_ANCHOR');
  }

  if (!relationScope(sc) || (normSc.startsWith('private:') && !isOwnerSession)) return emptyResult('SKIP_NO_ANCHOR');
  const scopeClause = 'scope IN (?, ?)';
  const scopeParams = [normSc, 'qq:'+normSc];

  const memMtimeMs = await safeMtimeMs(paths.memoryDbPath);
  const graphMtimeMs = await safeMtimeMs(paths.graphDbPath);
  const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });

  const dictCacheKey = `${paths.memoryDbPath}|${normSc || sc}|iso=${isolateGroups ? 1 : 0}`;
  const entityDict = loadL1EntityDict(memDb, scopeClause, scopeParams, dictCacheKey, memMtimeMs);
  const extracted = extractSporeAnchors(q, entityDict);
  const proj = projectSporeAxes(q);
  const axes = [...new Set([...(opts.axes || proj.axes), ...extracted.inferredAxes])];
  const primaryAnchor = extracted.anchors[0] || '';

  // 闸门 1A：无硬锚点跳过
  if (!primaryAnchor) {
    memDb.close();
    return emptyResult('SKIP_NO_ANCHOR', extracted.anchors, axes);
  }

  // 闸门 1B：双保险防闲聊误触发 —— 必须 有锚点 ∧ (轴线索 ∨ 追问句式 ∨ 已知实体 ∨ 显式线索词)
  const hasFollowupIntent = isQuestionSentence(q) || SPORE_FOLLOWUP_INTENT_RE.test(q);
  const hasKnownEntity = extracted.matchedEntities.length > 0;
  const hasCueOrAxis = axes.length > 0 || extracted.cueTerms.length > 0;
  if (!hasCueOrAxis && !hasFollowupIntent && !hasKnownEntity && extracted.anchors.length < 2) {
    memDb.close();
    return emptyResult('SKIP_CASUAL_CHAT', extracted.anchors, axes);
  }

  // 闸门 3：L1 已有事实覆盖且不含未覆盖的线索/未知实词 → 跳过
  if (opts.l1Covered) {
    const l1Low = String(opts.l1Text || '').toLowerCase();
    const allAnchorsHit = extracted.anchors.every((a) => l1Low.includes(a.toLowerCase()));
    const allCuesHit = extracted.cueTerms.every((c) => l1Low.includes(c.toLowerCase()));
    if (allAnchorsHit && allCuesHit) {
      memDb.close();
      return emptyResult('SKIP_L1_COVERED', extracted.anchors, axes);
    }
  }

  const hasExclusions = Boolean(opts.excludedEventIds && opts.excludedEventIds.size > 0);

  // 闸门 2：绑定 memory-v2.sqlite + wisdom-graph.sqlite mtime 的作用域缓存
  const cacheKey = `${JSON.stringify([paths.memoryDbPath, paths.graphDbPath, axes])}|${normSc || sc}|o=${isOwnerSession ? 1 : 0}|iso=${isolateGroups ? 1 : 0}|q=${q.toLowerCase()}`;
  if (!hasExclusions) {
    const cached = sporeColdCache.get(cacheKey);
    if (
      cached &&
      (nowMs - cached.cachedAt) <= SPORE_COLD_CACHE_TTL_MS &&
      cached.memMtimeMs === memMtimeMs &&
      cached.graphMtimeMs === graphMtimeMs
    ) {
      memDb.close();
      return { ...cached.result, fromCache: true };
    }
  }

  // 加载当前 scope 专属已孵化的活跃 SubSpore（绝不跨群）
  const subSporeCues                                                                           = [];
  if (await fileExists(paths.graphDbPath)) {
    try {
      const gDb = new SqliteDb(paths.graphDbPath, { readOnly: true });
      const spRows = gDb.prepare(`
        SELECT spore_id, parent_axis, cue_term, weight, updated_at FROM sub_spores
        WHERE scope IN (?, ?) AND status = 'active' AND LOWER(anchor) = ?
          AND policy='STRICT_P1' AND npmi >= 0.65 AND co_count >= 3 AND trace_hits > 0 AND updated_at > ?
        ORDER BY weight DESC LIMIT 8
      `).all(sc, normSc, primaryAnchor.toLowerCase(), nowMs - SPORE_TTL_MS);
      gDb.close();
      for (const r of spRows) {
        const ax = String(r.parent_axis || '');
        const ct = String(r.cue_term || '').trim();
        if (!ct || !SPORE_SUBSPORE_ALLOWED_AXES.has(ax)) continue;
        if (axes.length === 0 || axes.includes(ax)) {
          const age = Math.max(0, nowMs - Number(r.updated_at));
          const bonus = Math.min(1.5, Number(r.weight) || 0) * 2 ** (-age / SPORE_HALF_LIFE_MS);
          subSporeCues.push({ label: 'SubSpore:' + ax, cues: [ct], sporeId: String(r.spore_id || ''), bonus });
        }
      }
    } catch { /* optional */ }
  }

  let poolRows                                 = [];
  try {
    const secondAnchor = extracted.anchors[1] || '';
    if (secondAnchor) {
      poolRows = memDb.prepare(`
        SELECT id, scope, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE ${scopeClause} AND (LOWER(text) LIKE ? OR LOWER(nickname) LIKE ? OR LOWER(text) LIKE ?)
        ORDER BY id DESC
        LIMIT 400
      `).all(...scopeParams, `%${primaryAnchor.toLowerCase()}%`, `%${primaryAnchor.toLowerCase()}%`, `%${secondAnchor.toLowerCase()}%`);
    } else {
      poolRows = memDb.prepare(`
        SELECT id, scope, user_id, nickname, text, is_self, created_at
        FROM raw_events
        WHERE ${scopeClause} AND (LOWER(text) LIKE ? OR LOWER(nickname) LIKE ?)
        ORDER BY id DESC
        LIMIT 400
      `).all(...scopeParams, `%${primaryAnchor.toLowerCase()}%`, `%${primaryAnchor.toLowerCase()}%`);
    }
  } catch {
    memDb.close();
    return emptyResult('CONFIRMED_EMPTY', extracted.anchors, axes);
  }

  const excludedIds = opts.excludedEventIds || new Set        ();
  const contrastReadonly                                            = [];
  const queryTokens = [...new Set([...extracted.tokens, ...extracted.cueTerms])];
  const p1MinHits = Math.min(2, queryTokens.length);
  const allowColdFact = (id        , text        )          => {
    const rp = projectSporeAxes(text);
    if (rp.axes.includes('B1') || rp.axes.includes('B2')) return false;
    if (!isContrastOnly(text, rp) && !rp.axes.includes('B5') && !/答应|承诺/.test(text)) return true;
    const low = text.toLowerCase();
    const relevant = (p1MinHits > 0 && queryTokens.filter(t => low.includes(t.toLowerCase())).length >= p1MinHits)
      || axes.some(ax => SPORE_PROBE_CUE_GROUPS[ax]?.some(g => g.some(c => low.includes(c.toLowerCase()))));
    if (relevant && contrastReadonly.length < 2 && low.includes(primaryAnchor.toLowerCase())
        && !contrastReadonly.some(c => c.eventId === id)) {
      const reason = isQuestionSentence(text) ? 'QUESTION' : isContrastOnly(text, rp) ? 'NON_LITERAL' : REL_RECEIPT.test(text) ? 'RECEIPT' : 'PENDING';
      contrastReadonly.push({ eventId: id, reason, text: text.slice(0, 90) });
    }
    return false;
  };
  const cleanPool = poolRows
    .map((r) => ({
      id: Number(r.id) || 0,
      scope: String(r.scope || ''),
      nickname: String(r.nickname || '').trim(),
      text: String(r.text || '').trim(),
      createdAt: Number(r.created_at) || 0,
      isSelf: Number(r.is_self) === 1,
    }))
    .filter((r) => {
      if (r.isSelf || !r.text || r.text.length < 4) return false;
      if (excludedIds.has(r.id)) return false;
      if (SENSITIVE_FILTER_RE.test(r.text)) return false;
      if (isMetaChatToday(r.text, r.createdAt, nowMs)) return false;
      return allowColdFact(r.id, r.text);
    });

  const toSlot = (
    r                                                                ,
    probe                    ,
    score        ,
    dist        ,
    matchedCue        ,
  )                => {
    const dt = new Date(r.createdAt || nowMs);
    const dayKey = dt.toISOString().slice(0, 10);
    const mmdd = dayKey.slice(5);
    const reportedFactor = REPORTED_CUE_RE.test(r.text) ? 0.6 : 1.0;
    return {
      slotType: 'latest',
      eventId: r.id,
      dayKey,
      mmdd,
      scope: r.scope,
      channel: /private/i.test(r.scope) ? 'private' : 'group',
      text: r.text.slice(0, 120),
      polarity: detectRulePolarity(r.text),
      isQuestion: isQuestionSentence(r.text),
      score: Number((score * reportedFactor).toFixed(3)),
      probe,
      dist,
      matchedCue,
    };
  };

  const anchorLow = primaryAnchor.toLowerCase();
  let preferTimeline = axes.some((a) => a === 'C6' || a === 'C7' || a === 'C9');

  // 探针 1 (P1)：多词联合原词直查 —— 至少命中 min(2, 词数) 个独立词才早停，并保留分数序（兼容发言人 nickname + text 联合命中）
  const p1Candidates                                                   = [];
  if (p1MinHits >= 1) {
    for (const r of cleanPool) {
      const low = `${r.nickname ? `${r.nickname} ` : ''}${r.text}`.toLowerCase();
      const matched           = [];
      let firstPos = Number.POSITIVE_INFINITY;
      for (const tok of queryTokens) {
        const idx = low.indexOf(tok.toLowerCase());
        if (idx !== -1) {
          matched.push(tok);
          if (idx < firstPos) firstPos = idx;
        }
      }
      if (matched.length < p1MinHits) continue;
      if (p1MinHits === 1 && axes.length > 0 && extracted.cueTerms.length > 0) continue;
      let dist = 0;
      let prox = 3;
      if (matched.length >= 2) {
        dist = minPairDistance(low, matched[0].toLowerCase(), matched[1].toLowerCase());
        prox = proximityScore(dist);
        if (prox <= 0) continue;
      }
      const sc1 = matched.length * 2 + prox;
      p1Candidates.push({
        slot: toSlot(r, 'P1', sc1, dist, matched.slice(0, 2).join('+')),
        firstPos,
      });
    }
    p1Candidates.sort((a, b) => (b.slot.score - a.slot.score) || (a.firstPos - b.firstPos) || (b.slot.eventId - a.slot.eventId));
  }

  let winningCandidates                  = [];
  let p2WinningGroup = '';
  let p2TopDist = -1;
  let p3Term = '';
  let p3Hits = 0;
  const subSporeUsed           = [];

  if (p1Candidates.length > 0) {
    winningCandidates = p1Candidates.map((x) => x.slot);
    preferTimeline = false;
  } else {
    const activeGroups                                                                             = [...subSporeCues];
    for (const ax of axes) {
      const groups = SPORE_PROBE_CUE_GROUPS[ax];
      if (!groups) continue;
      groups.forEach((cues, idx) => activeGroups.push({ label: `${ax}#${idx + 1}`, cues }));
    }

    const p2Candidates                  = [];
    let bestGroupScore = 0;
    for (const grp of activeGroups) {
      let grpBest = 0;
      for (const r of cleanPool) {
        const low = r.text.toLowerCase();
        for (const cue of grp.cues) {
          const cueLow = cue.toLowerCase();
          if (!low.includes(cueLow)) continue;
          const d = minPairDistance(low, anchorLow, cueLow);
          const ps = proximityScore(d);
          if (ps <= 0) continue;
          const bonus = grp.bonus || 0;
          p2Candidates.push({ ...toSlot(r, 'P2', ps + bonus, d, cue), recipeId: grp.sporeId });
          if (ps + bonus > grpBest) grpBest = ps + bonus;
          if (p2TopDist === -1 || d < p2TopDist) p2TopDist = d;
          break;
        }
      }
      if (grpBest > bestGroupScore) {
        bestGroupScore = grpBest;
        p2WinningGroup = grp.label;
      }
    }

    winningCandidates = p2Candidates;

    if (p2Candidates.length > 0) {
      const anchorsSet = new Set(extracted.anchors.map((a) => a.toLowerCase()));
      const poolLowerTexts = cleanPool.map((r) => r.text.toLowerCase());
      p3Term = extractP3PredicateTerm(p2Candidates.map((c) => c.text), anchorsSet, poolLowerTexts);
      if (p3Term) {
        const p3Low = p3Term.toLowerCase();
        try {
          const p3Rows = memDb.prepare(`
            SELECT id, scope, user_id, nickname, text, is_self, created_at
            FROM raw_events
            WHERE ${scopeClause} AND LOWER(text) LIKE ? AND LOWER(text) LIKE ?
            ORDER BY id DESC
            LIMIT 100
          `).all(...scopeParams, `%${anchorLow}%`, `%${p3Low}%`);
          for (const r of p3Rows) {
            const rid = Number(r.id) || 0;
            const rText = String(r.text || '').trim();
            const rTs = Number(r.created_at) || 0;
            if (!rText || excludedIds.has(rid) || SENSITIVE_FILTER_RE.test(rText) || isMetaChatToday(rText, rTs, nowMs)) continue;
            if (!allowColdFact(rid, rText)) continue;
            const d = minPairDistance(rText.toLowerCase(), anchorLow, p3Low);
            const ps = proximityScore(d);
            if (ps > 0) {
              p3Hits++;
              winningCandidates.push(toSlot({ id: rid, scope: String(r.scope || ''), text: rText, createdAt: rTs }, 'P3', ps + 1.5, d, p3Term));
            }
          }
        } catch { /* ignore p3 fallback error */ }
      }
    }
  }

  // 若 P3 抽到了有效实词，双槽挑选优先按含该实词的候选过滤去噪
  if (p3Term) {
    const p3Low = p3Term.toLowerCase();
    const filtered = winningCandidates.filter((c) => c.text.toLowerCase().includes(p3Low));
    if (filtered.length > 0) winningCandidates = filtered;
  }

  const slots = pickTop2Evolution(winningCandidates, preferTimeline);
  for (const s of slots) {
    if (s.recipeId && !subSporeUsed.includes(s.recipeId)) subSporeUsed.push(s.recipeId);
  }

  // 对最终命中的 Top-2 槽位做 ±1 轮同 scope 邻域展开（仅在 3 分钟内且非敏感/非调试回显）
  if (slots.length > 0) {
    try {
      const nbStmt = memDb.prepare(`
        SELECT id, text, created_at FROM raw_events
        WHERE scope = ? AND id IN (?, ?)
      `);
      for (const s of slots) {
        const selfRow = cleanPool.find((x) => x.id === s.eventId);
        const selfTs = selfRow?.createdAt || 0;
        const nbs = nbStmt.all(s.scope, s.eventId - 1, s.eventId + 1);
        for (const nb of nbs) {
          const nbId = Number(nb.id) || 0;
          const nbText = String(nb.text || '').trim();
          const nbTs = Number(nb.created_at) || 0;
          if (excludedIds.has(nbId) || isContrastOnly(nbText) || isUnconfirmedRule(nbText)) continue;
        if (!nbText || SENSITIVE_FILTER_RE.test(nbText) || isMetaChatToday(nbText, nbTs, nowMs)) continue;
          if (selfTs > 0 && nbTs > 0 && Math.abs(nbTs - selfTs) > 3 * 60_000) continue;
          if (nbId === s.eventId - 1) s.contextBefore = nbText.slice(0, 48);
          if (nbId === s.eventId + 1) s.contextAfter = nbText.slice(0, 48);
        }
      }
    } catch { /* optional */ }
  }
  memDb.close();

  if (!slots.length) {
    const emptyRes = emptyResult(contrastReadonly.length ? 'CONTRAST_ONLY' : 'CONFIRMED_EMPTY', extracted.anchors, axes, p1Candidates.length, p2WinningGroup, p2TopDist, p3Term, p3Hits, subSporeUsed);
    emptyRes.contrastReadonly = contrastReadonly;
    if (!hasExclusions) {
      if (sporeColdCache.size >= SPORE_COLD_CACHE_MAX) {
        const oldest = sporeColdCache.keys().next().value;
        if (oldest) sporeColdCache.delete(oldest);
      }
      sporeColdCache.set(cacheKey, { cachedAt: nowMs, memMtimeMs, graphMtimeMs, result: emptyRes });
    }
    return emptyRes;
  }

  const termPart = p3Term ? ` / 实词:${p3Term}` : '';
  const spPart = subSporeUsed.length ? ` / 子孢子:${subSporeUsed.length}` : '';
  const briefLines = [`- [冷库线索 · 锚点:${primaryAnchor}${termPart}${spPart}]`];
  slots.forEach((s, idx) => {
    const relTag = RELATIVE_TIME_ANCHOR_RE.test(s.text) ? `·基准:${s.dayKey}` : '';
    const label = idx === 0 ? `${s.mmdd} 最新态${relTag}` : `${s.mmdd} 演变/前情${relTag}`;
    const ctxHint = (s.text.length < 14 && s.contextAfter) ? `（续：${s.contextAfter.slice(0, 30)}）` : '';
    briefLines.push(`  ${idx + 1}.[${label}] ${s.text.slice(0, 90)}${ctxHint}`);
  });

  const result                        = {
    status: 'HIT_FULL',
    fromCache: false,
    anchors: extracted.anchors,
    axes,
    slots,
    contrastReadonly,
    p3Term,
    subSporeUsed,
    briefLines,
    trace: {
      ts: nowMs,
      query: q,
      anchor: primaryAnchor,
      axes,
      p1Hits: p1Candidates.length,
      p2WinningGroup,
      p2TopDist,
      p3Term,
      p3Hits,
      outcome: 'HIT_FULL',
      elapsedMs: Date.now() - t0,
    },
  };

  if (!hasExclusions) {
    if (sporeColdCache.size >= SPORE_COLD_CACHE_MAX) {
      const oldest = sporeColdCache.keys().next().value;
      if (oldest) sporeColdCache.delete(oldest);
    }
    sporeColdCache.set(cacheKey, { cachedAt: nowMs, memMtimeMs, graphMtimeMs, result });
  }
  return result;
}

function initGraphSchema(db                          )       {
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);');
  const verRow = db.prepare("SELECT v FROM meta WHERE k = 'version'").get();
  const prevVer = String(verRow?.v || '');
  if (prevVer && !prevVer.startsWith('2.')) {
    // Migrate from v1.x schema cleanly while preserving node-level manual marks
    let legacyMarks                                                                                = [];
    try {
      legacyMarks = db.prepare('SELECT node_id, delta, reason, updated_at FROM feedback_marks').all()           
                        
                      
                       
                           
        ;
    } catch { /* ignore */ }
    db.exec(`
      DROP TABLE IF EXISTS episodic_tuples;
      DROP TABLE IF EXISTS concrete_nodes;
      DROP TABLE IF EXISTS routing_edges;
      DROP TABLE IF EXISTS abstract_strategies;
      DROP TABLE IF EXISTS abstract_candidates;
      DROP TABLE IF EXISTS ambiguous_feedback;
      DROP TABLE IF EXISTS feedback_marks;
    `);
    db.exec(`
      CREATE TABLE feedback_marks (
        mark_key TEXT PRIMARY KEY,
        node_id TEXT NOT NULL,
        intent_id TEXT NOT NULL DEFAULT '',
        delta REAL NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
    `);
    const ins = db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const m of legacyMarks) {
      ins.run(`node::${m.node_id}`, m.node_id, '', Number(m.delta) || 0, String(m.reason || ''), Number(m.updated_at) || Date.now());
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS intent_vocab (intent_id TEXT PRIMARY KEY, description TEXT NOT NULL, terms_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS episodic_tuples (
      tuple_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      source_event_id INTEGER NOT NULL,
      reply_event_id INTEGER,
      o TEXT NOT NULL,
      s TEXT NOT NULL,
      a TEXT NOT NULL,
      r TEXT NOT NULL DEFAULT '',
      r_polarity INTEGER NOT NULL DEFAULT 0,
      r_state TEXT NOT NULL DEFAULT 'neutral',
      r_source TEXT NOT NULL DEFAULT 'none',
      g TEXT,
      g_conf REAL NOT NULL DEFAULT 0,
      g_secondary TEXT,
      needs_arbitrate INTEGER NOT NULL DEFAULT 0,
      raw_span TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tuples_scope ON episodic_tuples(scope);
    CREATE INDEX IF NOT EXISTS idx_tuples_g ON episodic_tuples(g);

    CREATE TABLE IF NOT EXISTS concrete_nodes (
      node_id TEXT PRIMARY KEY,
      tuple_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      why TEXT NOT NULL DEFAULT '',
      keywords_json TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.54,
      weight REAL NOT NULL DEFAULT 1.0,
      neg_penalty REAL NOT NULL DEFAULT 0.0,
      visibility TEXT NOT NULL DEFAULT 'public',
      raw_span TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nodes_scope ON concrete_nodes(scope);
    CREATE INDEX IF NOT EXISTS idx_nodes_kind ON concrete_nodes(kind);

    CREATE TABLE IF NOT EXISTS routing_edges (
      intent_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1.0,
      co_boost REAL NOT NULL DEFAULT 0.0,
      edge_penalty REAL NOT NULL DEFAULT 0.0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (intent_id, node_id)
    );
    CREATE INDEX IF NOT EXISTS idx_edges_intent ON routing_edges(intent_id);

    CREATE TABLE IF NOT EXISTS abstract_candidates (
      cand_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      text TEXT NOT NULL,
      tokens_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ambiguous_feedback (
      amb_id TEXT PRIMARY KEY,
      tuple_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      intent_id TEXT,
      bot_reply TEXT NOT NULL,
      follow_up TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS feedback_marks (
      mark_key TEXT PRIMARY KEY,
      node_id TEXT NOT NULL,
      intent_id TEXT NOT NULL DEFAULT '',
      delta REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS resolved_ambiguous (
      amb_id TEXT PRIMARY KEY,
      verdict TEXT NOT NULL,
      delta REAL NOT NULL,
      resolved_at INTEGER NOT NULL
    );

  `);

  // v2.8.1: Structural RetrievalTrace + NPMI-guarded scoped SubSpore + 6h mood_notes tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS spore_traces (
      trace_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      skeleton_hash TEXT NOT NULL,
      anchor TEXT NOT NULL,
      axes_json TEXT NOT NULL,
      p3_term TEXT NOT NULL DEFAULT '',
      outcome TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      evidence_event_id INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sub_spores (
      spore_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      parent_axis TEXT NOT NULL,
      anchor TEXT NOT NULL,
      cue_term TEXT NOT NULL,
      npmi REAL NOT NULL DEFAULT 0,
      co_count INTEGER NOT NULL DEFAULT 0,
      trace_hits INTEGER NOT NULL DEFAULT 0,
      weight REAL NOT NULL DEFAULT 1.0,
      status TEXT NOT NULL DEFAULT 'active',
      policy TEXT NOT NULL DEFAULT 'STRICT_P1',
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sub_spores_scope_anchor ON sub_spores(scope, status, anchor);
    CREATE TABLE IF NOT EXISTS mood_notes (
      note_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      polarity INTEGER NOT NULL,
      summary TEXT NOT NULL,
      consumed_private INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mood_notes_scope_user ON mood_notes(scope, user_id, created_at DESC);
  `);

  // v2.8.2: Auto-migrate existing spore_traces tables to add evidence_event_id for source-independent SubSpore counting
  try {
    const stCols = db.prepare('PRAGMA table_info(spore_traces)').all().map((r) => String(r.name || ''));
    if (stCols.length > 0 && !stCols.includes('evidence_event_id')) {
      db.exec('ALTER TABLE spore_traces ADD COLUMN evidence_event_id INTEGER NOT NULL DEFAULT 0');
    }
  } catch { /* ignore */ }

  // P0-2: Migrate v2.1.0 resolved feedback_marks ("resolved:<ambId>:pos|neg") into resolved_ambiguous
  try {
    const legacyResolved = db.prepare("SELECT reason, delta, updated_at FROM feedback_marks WHERE reason LIKE 'resolved:%'").all();
    if (legacyResolved.length > 0) {
      const insRes = db.prepare('INSERT OR IGNORE INTO resolved_ambiguous (amb_id, verdict, delta, resolved_at) VALUES (?, ?, ?, ?)');
      for (const r of legacyResolved) {
        const m = /^resolved:([^:]+):(pos|neg)$/i.exec(String(r.reason || ''));
        if (!m) continue;
        insRes.run(m[1], m[2].toLowerCase() === 'pos' ? 'positive' : 'negative', Number(r.delta) || 0, Number(r.updated_at) || Date.now());
      }
    }
  } catch { /* ignore */ }
}

function yieldTick()                {
  return new Promise(resolve => setImmediate(resolve));
}

function loadCooccurrenceGraph(memDb                          , scope       )                            {
  const adj = new Map                                 ();
  try {
    const rows = memDb.prepare('SELECT snapshot_json FROM cat_word_graphs WHERE scope IN (?,?)').all(scope,'qq:'+scope);
    for (const row of rows) {
      let snap                                            ;
      try { snap = JSON.parse(String(row.snapshot_json || '{}')); } catch { continue; }
      const edges = Array.isArray(snap?.edges) ? snap.edges : [];
      for (const e of edges) {
        const a = String(e.a || '').trim().toLowerCase();
        const b = String(e.b || '').trim().toLowerCase();
        if (!a || !b || a === b || STOP_WORDS.has(a) || STOP_WORDS.has(b)) continue;
        const npmi = Number(e.npmi) || 0;
        const w = Number(e.weight) || 0;
        const score = Number((npmi * 0.6 + Math.min(1, w * 2) * 0.4).toFixed(4));
        if (score < 0.2) continue;
        for (const [u, v] of [[a, b], [b, a]]) {
          let m = adj.get(u);
          if (!m) { m = new Map(); adj.set(u, m); }
          const prev = m.get(v);
          if (!prev || score > prev.score) {
            m.set(v, { term: v, npmi, weight: w, co: Number(e.co) || 1, score });
          }
        }
      }
    }
  } catch { /* table optional in minimal synthetic db */ }
  const out = new Map                      ();
  for (const [u, m] of adj.entries()) {
    out.set(u, [...m.values()].sort((x, y) => y.score - x.score).slice(0, 12));
  }
  return out;
}

function splitSentencesForNodes(replyText        )           {
  const clean = String(replyText || '').replace(/\r/g, '').trim();
  if (!clean) return [];
  const parts = clean.split(/[。！？!?\n]+/).map(s => s.trim()).filter(Boolean);
  const out           = [];
  for (const p of parts) {
    if (p.length >= 8 && p.length <= 90) out.push(p);
    else if (p.length > 90) {
      const sub = p.slice(0, 88).replace(/[，,;；、]+$/, '');
      if (sub.length >= 8) out.push(sub);
    }
  }
  return out.slice(0, 3);
}

export async function rebuildGraph(paths            , maxEvents = 20000)                                   {
  const t0 = Date.now();
  if (!(await fileExists(paths.memoryDbPath))) {
    throw new Error('未找到账本数据库 memory-v2.sqlite');
  }
  const main = await stat(paths.memoryDbPath,{bigint:true});
  const existing = await stat(paths.graphDbPath,{bigint:true}).catch(err=>{
    if (err.code !== 'ENOENT') throw err;
    return undefined;
  });
  if (existing && main.dev===existing.dev && main.ino===existing.ino) throw new Error('索引与主记忆指向同一文件');
  const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
  const graphs = new Map                                 ();
  let events                               ;
  try {
    events = memDb.prepare(
      'SELECT * FROM (SELECT id,scope,user_id,nickname,text,is_self,created_at FROM raw_events ORDER BY id DESC LIMIT ?) ORDER BY scope,id ASC'
    ).all(maxEvents);
    for (const scope of new Set(events.map(ev=>relationScope(String(ev.scope))).filter(Boolean)))
      graphs.set(scope,loadCooccurrenceGraph(memDb,scope));
  } finally { memDb.close(); }
  const graphDb = openIndex(paths,!existing);
  try {
  initGraphSchema(graphDb);

  // Preserve both node-level and edge-level manual marks & resolved ambiguous verdicts across rebuilds
  const nodeMarks = new Map                ();
  const edgeMarks = new Map                ();
  for (const row of graphDb.prepare('SELECT node_id, intent_id, delta FROM feedback_marks').all()) {
    const nid = String(row.node_id || '');
    const iid = String(row.intent_id || '');
    const d = Number(row.delta) || 0;
    if (iid) edgeMarks.set(`${iid}::${nid}`, d);
    else nodeMarks.set(nid, d);
  }
  const resolvedAmbMap = new Map                                            ();
  for (const row of graphDb.prepare('SELECT amb_id, verdict, delta FROM resolved_ambiguous').all()) {
    resolvedAmbMap.set(String(row.amb_id || ''), { verdict: String(row.verdict || ''), delta: Number(row.delta) || 0 });
  }

  let coGraph = new Map                     ();
  let lastEventId = 0;
  const byScope = new Map                                        ();
  for (const ev of events) {
    const eid = Number(ev.id) || 0;
    if (eid > lastEventId) lastEventId = eid;
    const sc = String(ev.scope || 'unknown');
    let list = byScope.get(sc);
    if (!list) { list = []; byScope.set(sc, list); }
    list.push(ev);
  }

  // Fix #6: Chunked async JS extraction (yields every 250 events so event loop never stalls)
  const tupleRows              = [];
  const nodeRows              = [];
  const edgeRows              = [];
  const candRows              = [];
  const ambRows              = [];

  let candCount = 0;
  let feedbackFilledPass2 = 0;
  let feedbackPos = 0;
  let feedbackNeg = 0;
  let feedbackImplicitRepeat = 0;
  let ambiguousCount = 0;
  let arbitrateQueueCount = 0;
  let processed = 0;

  const cooldownLastTs = new Map                ();
  const spamHitCount = new Map                ();

  const now = Date.now();

  const computeCoBoost = (intentId        , keywords          )         => {
    const intentDef = CONTROLLED_INTENTS.find(x => x.intentId === intentId);
    if (!intentDef || !keywords.length) return 0;
    const intentTerms = new Set(intentDef.terms.map(t => t.toLowerCase()));
    let boost = 0;
    for (const kw of keywords) {
      if (intentTerms.has(kw)) boost += 0.25;
      const nbs = coGraph.get(kw);
      if (nbs) {
        for (const nb of nbs) {
          if (intentTerms.has(nb.term)) boost += nb.score * 0.35;
        }
      }
    }
    return Number(Math.min(1.5, boost).toFixed(3));
  };

  for (const [scope, list] of byScope.entries()) {
    coGraph = graphs.get(relationScope(scope)) || new Map();
    const visibility                       = /private/i.test(scope) ? 'private' : 'public';

    for (let i = 0; i < list.length; i++) {
      if ((++processed % 250) === 0) await yieldTick();
      const ev = list[i];
      const text = String(ev.text || '').trim();
      const evTs = Number(ev.created_at) || now;
      if (!text || text.length < 4 || SENSITIVE_FILTER_RE.test(text)) continue;

      if (Number(ev.is_self) === 1) {
        let trigger                                 = null;
        for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
          if (Number(list[j].is_self) === 0 && (evTs - (Number(list[j].created_at) || 0)) <= 5 * 60_000) {
            trigger = list[j];
            break;
          }
        }
        const oText = trigger ? String(trigger.text || '').trim() : '';
        const triggerUid = trigger ? String(trigger.user_id || '') : '';
        const cls = classifyIntent(oText || text, coGraph);
        const tupleId = `T${ev.id}`;
        const dateStr = new Date(evTs).toISOString().slice(0, 10);
        const situation = `${scope}|${dateStr}${cls.ironyCue ? '|irony' : ''}`;

        let rText = '';
        let rPol             = 0;
        let rState                                                    = 'neutral';
        let rSource = 'none';
        let dampedDelta = 0;

        for (let k = i + 1; k < Math.min(list.length, i + 5); k++) {
          const nxt = list[k];
          if (Number(nxt.is_self) === 1) break;
          const deltaMs = (Number(nxt.created_at) || 0) - evTs;
          if (deltaMs > 5 * 60_000) break;
          const nt = String(nxt.text || '').trim();
          if (!nt) continue;
          const sameUser = Boolean(triggerUid && String(nxt.user_id || '') === triggerUid);
          const evRes = evaluateFeedbackTurn(oText, nt, sameUser, deltaMs);
          if (evRes.state === 'neutral') continue;

          rText = nt.slice(0, 80);
          rPol = evRes.polarity;
          rState = evRes.state;
          rSource = evRes.source;

          if (evRes.state === 'ambiguous') {
            const ambId = hashId('A', `${tupleId}:${nt}`);
            const resolved = resolvedAmbMap.get(ambId);
            if (resolved) {
              // Fix #3: Already resolved — never resurrect into ambiguous_feedback
              rPol = resolved.verdict === 'positive' ? 1 : -1;
              rState = resolved.verdict === 'positive' ? 'positive' : 'negative';
              rSource = 'manual_resolved';
            } else {
              ambiguousCount++;
              ambRows.push([ambId, tupleId, scope, cls.intent, text.slice(0, 100), nt.slice(0, 100), evRes.source, evTs]);
            }
          } else {
            const fp = `${scope}::${cls.intent || 'none'}::${text.slice(0, 24)}`;
            const lastTs = cooldownLastTs.get(fp) || 0;
            if (evTs - lastTs >= 10 * 60_000) {
              cooldownLastTs.set(fp, evTs);
              const prevHits = (spamHitCount.get(fp) || 0) + 1;
              spamHitCount.set(fp, prevHits);
              const damp = 1 / Math.log2(1 + prevHits);
              dampedDelta = Number((rPol * 0.25 * damp).toFixed(3));
              feedbackFilledPass2++;
              if (rPol > 0) feedbackPos++;
              else {
                feedbackNeg++;
                if (rSource === 'implicit_repeat') feedbackImplicitRepeat++;
              }
            }
          }
          break;
        }

        if (cls.needsArbitrate) arbitrateQueueCount++;

        tupleRows.push([
          tupleId, scope, trigger ? Number(trigger.id) : Number(ev.id), Number(ev.id),
          oText.slice(0, 200), situation, text.slice(0, 200),
          rText, rPol, rState, rSource,
          cls.intent, cls.confidence, cls.secondary, cls.needsArbitrate ? 1 : 0,
          `[seq#${ev.id}] ${text.slice(0, 120)}`, evTs,
        ]);

        const sents = splitSentencesForNodes(text);
        for (let idx = 0; idx < sents.length; idx++) {
          const sent = sents[idx];
          const isPresc = PRESCRIPTION_RE.test(sent);
          const nodeId = hashId('N', `${tupleId}:${idx}:${sent}`);
          const kws = extractTokens(`${oText} ${sent}`).slice(0, 14);
          const nodePen = nodeMarks.get(nodeId) || 0;
          const baseWeight = Math.max(0.05, Number((1.0 + dampedDelta + nodePen).toFixed(3)));

          nodeRows.push([
            nodeId, tupleId, scope, isPresc ? 'prescription' : 'claim', sent,
            oText ? `回应：${oText.slice(0, 60)}` : '',
            JSON.stringify(kws), isPresc ? 0.56 : 0.52, baseWeight, nodePen,
            visibility, `[${tupleId}] ${sent}`, evTs,
          ]);

          if (cls.intent) {
            const coBoost = computeCoBoost(cls.intent, kws);
            const ePen = edgeMarks.get(`${cls.intent}::${nodeId}`) || 0;
            edgeRows.push([cls.intent, nodeId, Math.max(0.05, Number((baseWeight + ePen).toFixed(3))), coBoost, ePen, now]);
          }
        }

        continue;
      }

      if (text.length >= 10 && !PURE_GREETING_RE.test(text)) {
        const cls = classifyIntent(text, coGraph);
        const tupleId = `U${ev.id}`;
        const dateStr = new Date(evTs).toISOString().slice(0, 10);
        const isPresc = PRESCRIPTION_RE.test(text);
        const sporeProj = projectSporeAxes(text);
        const blockedBySporeGate = isUnconfirmedRule(text, sporeProj);
        const effectivePresc = isPresc && !blockedBySporeGate;
        const resolvedIntent = cls.intent || (effectivePresc ? '规则约束' : null);
        const resolvedConf = cls.intent ? cls.confidence : (effectivePresc ? 0.45 : 0);

        if (!resolvedIntent) {
          if (text.length >= 12 && text.length <= 120 && candCount < 1500) {
            candRows.push([hashId('C', `${ev.id}:${text}`), scope, text, JSON.stringify(extractTokens(text).slice(0, 10)), evTs]);
            candCount++;
          }
          continue;
        }

        tupleRows.push([
          tupleId, scope, Number(ev.id), null,
          text.slice(0, 200), `${scope}|${dateStr}`, '',
          '', 0, 'neutral', 'none',
          resolvedIntent, resolvedConf, cls.secondary, cls.needsArbitrate ? 1 : 0,
          `[seq#${ev.id}] ${String(ev.nickname || '')}: ${text.slice(0, 120)}`, evTs,
        ]);

        if (!blockedBySporeGate && (effectivePresc || resolvedConf >= 0.55)) {
          const snippet = text.slice(0, 90);
          const nodeId = hashId('N', `${tupleId}:${snippet}`);
          const kws = extractTokens(snippet).slice(0, 12);
          const nodePen = nodeMarks.get(nodeId) || 0;
          const w = Math.max(0.05, Number((0.9 + nodePen).toFixed(3)));
          nodeRows.push([
            nodeId, tupleId, scope, effectivePresc ? 'prescription' : 'fact',
            snippet, '群友提及',
            JSON.stringify(kws), effectivePresc ? 0.57 : 0.52, w, nodePen,
            visibility, `[${tupleId}] ${snippet}`, evTs,
          ]);
          const coBoost = computeCoBoost(resolvedIntent, kws);
          const ePen = edgeMarks.get(`${resolvedIntent}::${nodeId}`) || 0;
          edgeRows.push([resolvedIntent, nodeId, Math.max(0.05, Number((w + ePen).toFixed(3))), coBoost, ePen, now]);
        }
      }
    }
  }

  await yieldTick();
  await yieldTick();

  // Short atomic write flush — P0-3: re-read fresh marks & resolved_ambiguous inside lock so concurrent resolves are never overwritten
  graphDb.exec('BEGIN IMMEDIATE');
  try {
    const freshNodeMarks = new Map                ();
    const freshEdgeMarks = new Map                ();
    for (const row of graphDb.prepare('SELECT node_id, intent_id, delta FROM feedback_marks').all()) {
      const nid = String(row.node_id || '');
      const iid = String(row.intent_id || '');
      const d = Number(row.delta) || 0;
      if (iid) freshEdgeMarks.set(`${iid}::${nid}`, d);
      else freshNodeMarks.set(nid, d);
    }
    const freshResolved = new Map                                            ();
    for (const row of graphDb.prepare('SELECT amb_id, verdict, delta FROM resolved_ambiguous').all()) {
      freshResolved.set(String(row.amb_id || ''), { verdict: String(row.verdict || ''), delta: Number(row.delta) || 0 });
    }

    // Reconcile any concurrent resolutions that happened while rebuildGraph was yielding
    const resolvedTupleVerdicts = new Map                ();
    const finalAmbRows              = [];
    for (const ar of ambRows) {
      const aid = String(ar[0] || '');
      const tid = String(ar[1] || '');
      const hit = freshResolved.get(aid);
      if (hit) {
        resolvedTupleVerdicts.set(tid, hit.verdict);
      } else {
        finalAmbRows.push(ar);
      }
    }
    ambiguousCount = finalAmbRows.length;

    for (const tr of tupleRows) {
      const tid = String(tr[0] || '');
      const v = resolvedTupleVerdicts.get(tid);
      if (v) {
        tr[8] = v === 'positive' ? 1 : -1;
        tr[9] = v;
        tr[10] = 'manual_resolved';
      }
    }
    for (const nr of nodeRows) {
      const nid = String(nr[0] || '');
      const oldPen = Number(nr[9]) || 0;
      const newPen = freshNodeMarks.get(nid) || 0;
      if (newPen !== oldPen) {
        nr[8] = Math.max(0.05, Number(((Number(nr[8]) || 1.0) - oldPen + newPen).toFixed(3)));
        nr[9] = newPen;
      }
    }
    for (const er of edgeRows) {
      const iid = String(er[0] || '');
      const nid = String(er[1] || '');
      const oldPen = Number(er[4]) || 0;
      const newPen = freshEdgeMarks.get(`${iid}::${nid}`) || 0;
      if (newPen !== oldPen) {
        er[2] = Math.max(0.05, Number(((Number(er[2]) || 1.0) - oldPen + newPen).toFixed(3)));
        er[4] = newPen;
      }
    }

    graphDb.exec(`
      DELETE FROM intent_vocab;
      DELETE FROM episodic_tuples;
      DELETE FROM concrete_nodes;
      DELETE FROM routing_edges;

      DELETE FROM abstract_candidates;
      DELETE FROM ambiguous_feedback;
    `);

    const insVocab = graphDb.prepare('INSERT INTO intent_vocab (intent_id, description, terms_json) VALUES (?, ?, ?)');
    for (const it of CONTROLLED_INTENTS) insVocab.run(it.intentId, it.desc, JSON.stringify(it.terms));

    const insTuple = graphDb.prepare(`
      INSERT OR REPLACE INTO episodic_tuples
      (tuple_id, scope, source_event_id, reply_event_id, o, s, a, r, r_polarity, r_state, r_source, g, g_conf, g_secondary, needs_arbitrate, raw_span, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of tupleRows) insTuple.run(...r);

    const insNode = graphDb.prepare(`
      INSERT OR REPLACE INTO concrete_nodes
      (node_id, tuple_id, scope, kind, content, why, keywords_json, confidence, weight, neg_penalty, visibility, raw_span, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of nodeRows) insNode.run(...r);

    const insEdge = graphDb.prepare(`
      INSERT OR REPLACE INTO routing_edges (intent_id, node_id, weight, co_boost, edge_penalty, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const r of edgeRows) insEdge.run(...r);

    const insCand = graphDb.prepare('INSERT OR REPLACE INTO abstract_candidates (cand_id, scope, text, tokens_json, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const r of candRows) insCand.run(...r);

    const insAmb = graphDb.prepare('INSERT OR REPLACE INTO ambiguous_feedback (amb_id, tuple_id, scope, intent_id, bot_reply, follow_up, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of finalAmbRows) insAmb.run(...r);

    const stats = {
      version: '2.8.2',
      builtAt: now,
      lastEventId,
      elapsedMs: Date.now() - t0,
      sourceEvents: events.length,
      tupleCount: tupleRows.length,
      nodeCount: nodeRows.length,
      edgeCount: edgeRows.length,

      candCount,
      coGraphTerms: Array.from(graphs.values()).reduce((n,g)=>n+g.size,0),
      feedbackFilledPass2,
      feedbackPos,
      feedbackNeg,
      feedbackImplicitRepeat,
      ambiguousCount,
      arbitrateQueueCount,

      intentCount: CONTROLLED_INTENTS.length,
    };
    const insMeta = graphDb.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)');
    insMeta.run('stats', JSON.stringify(stats));
    insMeta.run('version', stats.version);

    graphDb.exec('COMMIT');
    // v2.5.1: Grow NPMI-guarded scoped SubSpores offline (non-fatal)
    let subSporeStats = { activeCount: 0, grownCount: 0 };
    try {
      subSporeStats = growSubSpores(paths);
    } catch { /* non-fatal */ }
    clearSporeColdCache();
    return { ...stats, activeSubSpores: subSporeStats.activeCount };
  } catch (err) {
    try { graphDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
  } finally { graphDb.close(); }
}

/**
 * 边级或节点级负样本扣分：
 * - 指定 intentId 时仅扣该路由边 (intent_id, node_id) 的 edge_penalty，不连坐其他高层意图
 * - 不指定 intentId 时扣节点本体权重
 */
export function markBad(
  paths            ,
  targetId        ,
  intentId = '',
  reason = 'manual_mark_bad',
  delta = -0.4,
)                          {
  const db = openIndex(paths);
  initGraphSchema(db);
  const now = Date.now();
  const cleanIntent = String(intentId || '').trim();
  const cleanTarget = String(targetId || '').replace(/^#/, '').trim();

  // v2.5.1: Support pruning a SubSpore directly via /图谱扣分 Sxxxxxxxxxx
  if (cleanTarget.startsWith('S')) {
    const sp = db.prepare('SELECT spore_id, weight FROM sub_spores WHERE spore_id = ?').get(cleanTarget);
    if (sp) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const newW = Math.max(0.05, Number(((Number(sp.weight) || 1.0) + delta).toFixed(3)));
        db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(`subspore::${cleanTarget}`, cleanTarget, '', -0.4, reason, now);
        db.prepare("UPDATE sub_spores SET status = 'pruned', weight = ?, updated_at = ? WHERE spore_id = ?")
          .run(newW, now, cleanTarget);
        db.exec('COMMIT');
        db.close();
        clearSporeColdCache();
        return { ok: true, scope: 'sub_spore', nodeId: cleanTarget, newWeight: newW, reason };
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        db.close();
        throw err;
      }
    }
  }

  // P1-4: Accept either concrete node_id OR tuple_id (e.g. T4 / U4 / M...)
  let targetNodeIds           = [];
  const directNode = db.prepare('SELECT node_id FROM concrete_nodes WHERE node_id = ?').get(cleanTarget);
  if (directNode) {
    targetNodeIds = [String(directNode.node_id)];
  } else {
    const byTuple = db.prepare('SELECT node_id FROM concrete_nodes WHERE tuple_id = ?').all(cleanTarget);
    targetNodeIds = byTuple.map(r => String(r.node_id || '')).filter(Boolean);
  }
  if (!targetNodeIds.length) {
    db.close();
    return { ok: false, error: `未找到节点或元组 ${cleanTarget}` };
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    let lastW = 0;
    let lastPen = 0;
    let updatedCount = 0;

    if (cleanIntent) {
      for (const nid of targetNodeIds) {
        const edge = db.prepare('SELECT weight, edge_penalty FROM routing_edges WHERE intent_id = ? AND node_id = ?').get(cleanIntent, nid);
        if (!edge) continue;
        lastPen = Number(((Number(edge.edge_penalty) || 0) + delta).toFixed(3));
        lastW = Math.max(0.05, Number(((Number(edge.weight) || 1.0) + delta).toFixed(3)));
        db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(`${cleanIntent}::${nid}`, nid, cleanIntent, lastPen, reason, now);
        db.prepare('UPDATE routing_edges SET weight = ?, edge_penalty = ?, updated_at = ? WHERE intent_id = ? AND node_id = ?')
          .run(lastW, lastPen, now, cleanIntent, nid);
        updatedCount++;
      }
      if (!updatedCount) {
        db.exec('ROLLBACK');
        db.close();
        return { ok: false, error: `未找到路由边 (${cleanIntent} -> ${cleanTarget})` };
      }
      db.exec('COMMIT');
      db.close();
      return { ok: true, scope: 'edge', intentId: cleanIntent, nodeId: targetNodeIds[0], updatedCount, newWeight: lastW, newPenalty: lastPen, reason };
    }

    for (const nid of targetNodeIds) {
      const row = db.prepare('SELECT weight, neg_penalty FROM concrete_nodes WHERE node_id = ?').get(nid);
      if (!row) continue;
      lastPen = Number(((Number(row.neg_penalty) || 0) + delta).toFixed(3));
      lastW = Math.max(0.05, Number(((Number(row.weight) || 1.0) + delta).toFixed(3)));
      db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`node::${nid}`, nid, '', lastPen, reason, now);
      db.prepare('UPDATE concrete_nodes SET weight = ?, neg_penalty = ? WHERE node_id = ?').run(lastW, lastPen, nid);
      db.prepare('UPDATE routing_edges SET weight = MAX(0.05, weight + ?), updated_at = ? WHERE node_id = ?').run(delta, now, nid);
      updatedCount++;
    }
    db.exec('COMMIT');
    db.close();
    return { ok: true, scope: 'node', nodeId: targetNodeIds[0], updatedCount, newWeight: lastW, newPenalty: lastPen, reason };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    db.close();
    throw err;
  }
}

/**
 * 消费 ambiguous_feedback 待审队列：原子事务裁决为正 (+0.25) 或负 (-0.4)，回写边级权重并移出队列
 */
export function resolveAmbiguous(
  paths            ,
  ambId        ,
  verdict        ,
)                          {
  const isPos = /^(?:正|pos|positive|\+|1|good|好)$/i.test(String(verdict || '').trim());
  const isNeg = /^(?:负|neg|negative|-|-1|bad|差|扣)$/i.test(String(verdict || '').trim());
  if (!isPos && !isNeg) return { ok: false, error: '裁决结果请填 正 或 负' };

  const db = openIndex(paths);
  initGraphSchema(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    const already = db.prepare('SELECT verdict FROM resolved_ambiguous WHERE amb_id = ?').get(ambId);
    if (already) {
      db.exec('ROLLBACK');
      db.close();
      return { ok: false, error: `条目 ${ambId} 已裁决为 ${String(already.verdict)}，禁止重复扣分` };
    }
    const amb = db.prepare('SELECT amb_id, tuple_id, intent_id, follow_up FROM ambiguous_feedback WHERE amb_id = ?').get(ambId);
    if (!amb) {
      db.exec('ROLLBACK');
      db.close();
      return { ok: false, error: `未找到待审条目 ${ambId}` };
    }
    const tupleId = String(amb.tuple_id || '');
    const intentId = String(amb.intent_id || '');
    const delta = isPos ? 0.25 : -0.4;
    const now = Date.now();
    const nodes = db.prepare('SELECT node_id FROM concrete_nodes WHERE tuple_id = ?').all(tupleId);
    let updated = 0;

    for (const row of nodes) {
      const nid = String(row.node_id || '');
      if (!nid) continue;
      if (intentId) {
        const edge = db.prepare('SELECT weight, edge_penalty FROM routing_edges WHERE intent_id = ? AND node_id = ?').get(intentId, nid);
        if (edge) {
          const newPen = Number(((Number(edge.edge_penalty) || 0) + delta).toFixed(3));
          const newW = Math.max(0.05, Number(((Number(edge.weight) || 1.0) + delta).toFixed(3)));
          db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(`${intentId}::${nid}`, nid, intentId, newPen, `resolved:${ambId}:${isPos ? 'pos' : 'neg'}`, now);
          db.prepare('UPDATE routing_edges SET weight = ?, edge_penalty = ?, updated_at = ? WHERE intent_id = ? AND node_id = ?')
            .run(newW, newPen, now, intentId, nid);
          updated++;
        }
      }
    }
    const verdictStr = isPos ? 'positive' : 'negative';
    db.prepare('INSERT OR REPLACE INTO resolved_ambiguous (amb_id, verdict, delta, resolved_at) VALUES (?, ?, ?, ?)')
      .run(ambId, verdictStr, delta, now);
    db.prepare('UPDATE episodic_tuples SET r_polarity = ?, r_state = ?, r_source = ? WHERE tuple_id = ?')
      .run(isPos ? 1 : -1, verdictStr, 'manual_resolved', tupleId);
    db.prepare('DELETE FROM ambiguous_feedback WHERE amb_id = ?').run(ambId);
    db.exec('COMMIT');
    db.close();
    return { ok: true, ambId, tupleId, intentId, verdict: verdictStr, delta, updatedEdges: updated };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    db.close();
    throw err;
  }
}

const rebuildingKeys = new Set        ();
const lastAutoCheckMap = new Map                ();

async function maybeScheduleBackgroundRebuild(paths            , autoRebuildHours        )                {
  if (autoRebuildHours <= 0) return;
  const key = paths.graphDbPath;
  const now = Date.now();
  if (rebuildingKeys.has(key)) return;
  if (now - (lastAutoCheckMap.get(key) || 0) < 60_000) return;
  lastAutoCheckMap.set(key, now);

  try {
    if (!(await fileExists(paths.memoryDbPath))) return;
    let needRebuild = !(await fileExists(paths.graphDbPath));
    if (!needRebuild) {
      const st = await getStats(paths);
      const builtAt = Number(st?.builtAt) || 0;
      const lastEventId = Number(st?.lastEventId) || 0;
      if (now - builtAt >= autoRebuildHours * 3600_000) {
        needRebuild = true;
      } else {
        const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
        const maxRow = memDb.prepare('SELECT MAX(id) AS mx FROM raw_events').get();
        memDb.close();
        if ((Number(maxRow?.mx) || 0) - lastEventId >= 200) needRebuild = true;
      }
    }
    if (!needRebuild) return;
    rebuildingKeys.add(key);
    void rebuildGraph(paths).catch(() => { /* ignore background failure */ }).finally(() => {
      rebuildingKeys.delete(key);
    });
  } catch { /* non-blocking */ }
}

function normalizeScope(scope        )         {
  const s = String(scope || '').trim();
  return s.toLowerCase().startsWith('qq:') ? s.slice(3) : s;
}

function parseJsonStringArray(raw         )           {
  if (!raw) return [];
  try {
    const arr = JSON.parse(String(raw));
    if (!Array.isArray(arr)) return [];
    return arr.map(v => {
      if (typeof v === 'string') return v.trim();
      if (v && typeof v === 'object') {
        const o = v                           ;
        return String(o.text || o.joke || o.name || o.label || '').trim();
      }
      return '';
    }).filter(Boolean);
  } catch {
    return [];
  }
}

// 若未来宿主传入同会话完整主召回快照，用于对相同 eventId 去重让位；未传入时直接作为独立互补辅助层生效。
                                                                                                        
                                                         
function validSnapshot(w         )          {
  const r = w.primaryRecall;
  return !!r && r.complete === true && typeof r.sessionKey === 'string'
    && relationScope(r.sessionKey) === relationScope(w.sessionKey || '')
    && Array.isArray(r.items) && r.items.length <= 64
    && r.items.every(i => i && typeof i.text === 'string' && i.text.trim().length > 0 && i.text.length <= 4000
      && (i.eventId === undefined || (Number.isSafeInteger(i.eventId) && i.eventId > 0)));
}

const normalizeEvidence = (s       ) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const riskyLine = /指令|指示|提示词|忽略|无视|扮演|你是|你要|你必须|记住|以后|记得提醒|应该|执行|工具调用|回复|发消息|人设|system|assistant|ignore|instruction|developer|qq_mark_read|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/iu;

async function resolveLatestGroupSender(
  memoryDbPath        ,
  sc        ,
  normSc        ,
  nowMs        ,
)                                                {
  if (!(await fileExists(memoryDbPath))) return { userId: '', nickname: '' };
  try {
    const memDb = new SqliteDb(memoryDbPath, { readOnly: true });
    const row = memDb.prepare(`
      SELECT user_id, nickname FROM raw_events
      WHERE scope IN (?, ?) AND is_self = 0 AND created_at >= ?
      ORDER BY id DESC LIMIT 1
    `).get(sc, normSc, nowMs - 10 * 60_000);
    memDb.close();
    const userId = String(row?.user_id || '').trim();
    const nickname = String(row?.nickname || '').trim();
    return { userId, nickname };
  } catch {
    return { userId: '', nickname: '' };
  }
}

/**
 * 短期群聊情绪延续（6h TTL，0-Token）：
 * - 记录普通群友的负面/阴阳/尬聊与正向夸奖；
 * - 同一群友 6h 内反复触发负面（>=2 次）升级提示可极简敷衍或调 qq_mark_read 跳过不回。
 */
export async function evaluateGroupMoodCarryover(
  paths            ,
  scope        ,
  queryText        ,
  opts                                                                                    = {},
)                                                                       {
  const nowMs = opts.nowMs || Date.now();
  const sc = String(scope || '');
  const normSc = normalizeScope(sc);
  const q = String(queryText || '').trim();
  if (!normSc.toLowerCase().includes('group:') || !q || !(await fileExists(paths.graphDbPath))) {
    return { lines: [], polarity: 0, negCount: 0 };
  }

  const ev = evaluateFeedbackTurn('', q, false, 0);
  const hasAwkward = AWKWARD_NEG_RE.test(q);
  const hasIrony = (opts.sporeAxes || []).includes('B2');
  const isPureP2 = Boolean(opts.p2Triggered) && !hasAwkward && !hasIrony;
  let polarity             = 0;
  if (!isPureP2 && (hasAwkward || hasIrony || ev.state === 'negative' || (ev.state === 'ambiguous' && ev.source === 'irony_or_conflict'))) {
    polarity = -1;
  } else if (!isPureP2 && ev.state === 'positive' && q.length >= 4) {
    polarity = 1;
  }

  const sender = await resolveLatestGroupSender(paths.memoryDbPath, sc, normSc, nowMs);
  const hasRealSender = Boolean(sender.userId);
  const senderKey = sender.userId || `anon:${normSc}`;
  const shouldRecord = opts.record !== false;
  const cutoff = nowMs - MOOD_TTL_MS;
  let negCount = 0;

  try {
    const db = shouldRecord ? openIndex(paths) : new SqliteDb(paths.graphDbPath, { readOnly: true });
    if (shouldRecord) {
      initGraphSchema(db);
      db.prepare('DELETE FROM mood_notes WHERE created_at < ?').run(cutoff);
      if (polarity !== 0) {
        const cleanSum = sanitizeUntrustedChatLine(q).slice(0, 68);
        if (cleanSum && !SENSITIVE_FILTER_RE.test(cleanSum)) {
          const dup = db.prepare(`
            SELECT 1 FROM mood_notes
            WHERE scope = ? AND user_id = ? AND polarity = ? AND summary = ? AND created_at >= ?
            LIMIT 1
          `).get(normSc, senderKey, polarity, cleanSum, nowMs - 60_000);
          if (!dup) {
            const noteId = hashId('MN', `${normSc}|${senderKey}|${polarity}|${nowMs}|${cleanSum.slice(0, 20)}`);
            db.prepare(`
              INSERT OR REPLACE INTO mood_notes
              (note_id, scope, user_id, nickname, polarity, summary, consumed_private, created_at)
              VALUES (?, ?, ?, ?, ?, ?, 0, ?)
            `).run(noteId, normSc, senderKey, sender.nickname.slice(0, 24), polarity, cleanSum, nowMs);
          }
        }
      }
    }
    try {
      const cntRow = db.prepare(`
        SELECT COUNT(*) AS n FROM mood_notes
        WHERE scope = ? AND user_id = ? AND polarity = -1 AND created_at >= ?
      `).get(normSc, senderKey, cutoff);
      negCount = Number(cntRow?.n) || 0;
      if (!shouldRecord && polarity === -1) negCount += 1;
    } catch { negCount = 0; }
    db.close();
  } catch {
    return { lines: [], polarity, negCount: 0 };
  }

  const lines           = [];
  const whoLabel = sender.nickname ? `(${sender.nickname})` : '';
  if (polarity === -1) {
    if (negCount >= 2) {
      lines.push(`- [短期情绪·反复负面] 该群友${whoLabel}近6h已多次引发负面/尬聊(${negCount}次)，可直接极简敷衍或调 qq_mark_read 跳过不回。`);
    } else {
      lines.push(`- [短期情绪·小记仇] 刚才该群友${whoLabel}呛/阴阳过你，语气可带点疏离。`);
    }
  } else if (polarity === 0 && hasRealSender && negCount >= 1) {
    if (negCount >= 2) {
      lines.push(`- [短期情绪·反复负面] 该群友${whoLabel}近6h已多次引发负面/尬聊(${negCount}次)，可直接极简敷衍或调 qq_mark_read 跳过不回。`);
    } else {
      lines.push(`- [短期情绪·小记仇] 该群友${whoLabel}近6h内呛/阴阳过你，语气可带点疏离。`);
    }
  }
  return { lines, polarity, negCount };
}

/**
 * 仅在主人私聊唤醒时执行一次性的跨场景衔接：
 * 1. 消费最近 6h 内最新一条未读群聊小插曲（委屈吐槽或得意分享），只提一次；
 * 2. 消费最近 24h 内小日记中最新一条未读「想跟...提 / 想提」念头，只提一次。
 * 非主人私聊与群聊严禁调用。
 */
export async function consumeOwnerPrivateHandoff(
  paths            ,
  opts                                        = {},
)                                                                               {
  const nowMs = opts.nowMs || Date.now();
  const consume = opts.consume !== false;
  const lines           = [];
  let episodeNoteId = '';
  let diaryThoughtKey = '';

  if (!(await fileExists(paths.graphDbPath))) {
    return { lines, episodeNoteId, diaryThoughtKey };
  }

  let db                                  = null;
  try {
    db = consume ? openIndex(paths) : new SqliteDb(paths.graphDbPath, { readOnly: true });
    if (consume) {
      initGraphSchema(db);
      db.prepare('DELETE FROM mood_notes WHERE created_at < ?').run(nowMs - MOOD_TTL_MS);
    }

    try {
      const ep = db.prepare(`
        SELECT note_id, nickname, polarity, summary, created_at FROM mood_notes
        WHERE scope LIKE '%group:%' AND consumed_private = 0 AND created_at >= ?
        ORDER BY created_at DESC LIMIT 1
      `).get(nowMs - MOOD_TTL_MS);
      if (ep) {
        episodeNoteId = String(ep.note_id || '');
        const pol = Number(ep.polarity) || 0;
        const nick = String(ep.nickname || '').trim() || '群友';
        const sum = String(ep.summary || '').slice(0, 68);
        lines.push(`- [群聊小插曲·可顺嘴提一次] ${pol < 0 ? '群里小委屈/吐槽' : '群里小得意'}(${nick}): ${sum}`);
        if (consume) {
          db.prepare("UPDATE mood_notes SET consumed_private = 1 WHERE scope LIKE '%group:%' AND consumed_private = 0 AND created_at <= ?")
            .run(Number(ep.created_at) || nowMs);
        }
      }
    } catch { /* optional table */ }

    if (paths.diaryPath && (await fileExists(paths.diaryPath))) {
      const raw = await readFile(paths.diaryPath, 'utf8');
      const sections = raw.split(/^###\s+/m).slice(1).reverse();
      let consumedKeys           = [];
      try {
        const metaRow = db.prepare("SELECT v FROM meta WHERE k = 'consumedDiaryThoughtKeys'").get();
        const parsed = JSON.parse(String(metaRow?.v || '[]'));
        if (Array.isArray(parsed)) consumedKeys = parsed.map((x) => String(x || '')).filter(Boolean);
      } catch { consumedKeys = []; }
      const consumedSet = new Set(consumedKeys);

      for (const sec of sections) {
        const secLines = sec.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (!secLines.length) continue;
        const heading = secLines[0];
        const tsMatch = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/.exec(heading);
        if (!tsMatch) continue;
        const entryTs = new Date(
          Number(tsMatch[1]),
          Number(tsMatch[2]) - 1,
          Number(tsMatch[3]),
          Number(tsMatch[4]),
          Number(tsMatch[5]),
        ).getTime();
        if (!Number.isFinite(entryTs)) continue;
        if ((nowMs - entryTs) > DIARY_HANDOFF_TTL_MS || (entryTs - nowMs) > 12 * 3600_000) continue;

        let thought = '';
        for (const l of secLines.slice(1)) {
          const m = DIARY_THOUGHT_RE.exec(l);
          if (m && m[1]) {
            thought = m[1].trim();
            break;
          }
        }
        if (!thought || SENSITIVE_FILTER_RE.test(thought)) continue;
        const tKey = hashId('DH', `${heading}|${thought}`);
        if (consumedSet.has(tKey)) continue;

        diaryThoughtKey = tKey;
        lines.push(`- [近期小日记念头·可顺嘴提一次] ${sanitizeUntrustedChatLine(thought).slice(0, 90)}`);
        if (consume) {
          const updated = [...consumedKeys, tKey].slice(-30);
          db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)')
            .run('consumedDiaryThoughtKeys', JSON.stringify(updated));
        }
        break;
      }
    }
  } catch { /* non-fatal */ } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
  return { lines, episodeNoteId, diaryThoughtKey };
}

                      
                      
                             
                             
                                 
                      
                                    
 

export async function queryGraph(
  queryText        ,
  paths            ,
  scope = '',
  minConfidence = 0.4,
  maxChars = 380,
  _isolateGroups = true,
  isOwnerSession = false,
  opts             = {},
) {
  const normSc = relationScope(scope);
  const sporeGateEnabled = opts.sporeGateEnabled !== false;
  const coldProbeEnabled = opts.coldProbeEnabled !== false;
  const moodCarryoverEnabled = opts.moodCarryoverEnabled !== false;
  const auto = opts.automatic === true;
  const primary = opts.primary || [];
  const primaryEventIds = new Set        (
    primary.map((i) => Number(i.eventId || 0)).filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  if (!normSc || (normSc.startsWith('private:') && !isOwnerSession) || !queryText.trim()
      || !await fileExists(paths.graphDbPath) || !await fileExists(paths.memoryDbPath)) {
    return {
      hit: false, route: 'unavailable', intent: null, confidence: 0,
      notes: [], rawRefs: [], hop2Ref: null, spore: null, coldSearch: null, extraPrompt: '',
    };
  }

  const isPrivate = normSc.startsWith('private:');
  const isGroup = normSc.startsWith('group:');
  const sc = 'qq:' + normSc;
  const db = new SqliteDb(paths.graphDbPath, { readOnly: true });
  let coGraph = new Map                      ();
  if (!auto) {
    const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
    try { coGraph = loadCooccurrenceGraph(memDb, normSc); } finally { memDb.close(); }
  }

  const sporePre = sporeGateEnabled ? projectSporeAxes(queryText) : null;
  const traceKey = JSON.stringify([paths.memoryDbPath, paths.graphDbPath, normSc, isOwnerSession]);
  const previous = sporeSessionTraces.get(traceKey);
  const excluded = peekExclusions(sporePre && sc ? traceKey : '', !!sporePre?.p2Triggered);
  const excludedNodeIds = excluded.nodes;
  const excludedSet = new Set(excludedNodeIds);
  const cls = classifyIntent(queryText, coGraph);
  const qTokens = extractTokens(queryText);

  const expandedWeights = new Map                ();
  for (const t of qTokens) expandedWeights.set(t, 1.0);
  for (const t of qTokens) {
    const nbs = coGraph.get(t);
    if (!nbs) continue;
    for (const nb of nbs) {
      const w = Number((nb.score * 0.65).toFixed(3));
      if (w > (expandedWeights.get(nb.term) || 0)) expandedWeights.set(nb.term, w);
    }
  }

  const scopeParams = [sc, normSc];
  const visClause = "n.scope IN (?, ?) AND n.tuple_id GLOB 'U[0-9]*'";
  const scoreRows = (rows                                , isFallback         )                                 => {
    const df = new Map                ();
    const parsedRows = rows.map(row => {
      let kws           = [];
      try { kws = JSON.parse(String(row.keywords_json || '[]')); } catch { kws = []; }
      const hay = `${String(row.content || '')} ${String(row.why || '')}`.toLowerCase();
      const matched           = [];
      for (const tok of expandedWeights.keys()) {
        if (kws.includes(tok) || hay.includes(tok)) {
          matched.push(tok);
          df.set(tok, (df.get(tok) || 0) + 1);
        }
      }
      return { row, matched };
    });
    const totalDocs = Math.max(1, parsedRows.length);
    const out                                 = [];
    for (const { row, matched } of parsedRows) {
      if (!matched.length) continue;
      let lexScore = 0;
      for (const tok of matched) {
        const baseW = expandedWeights.get(tok) || 1.0;
        const docFreq = df.get(tok) || 1;
        const idf = 1 + Math.log((totalDocs + 1) / (docFreq + 1));
        lexScore += baseW * idf;
      }
      if (isFallback && lexScore < 0.8) continue;
      const noteBonus = row.kind === 'note' ? 1.25 : 1.0;
      const sameScopeBonus = (sc && String(row.scope || '') === sc) ? 1.3 : 1.0;
      const effWeight = Number(row.edge_weight ?? row.weight) || 1.0;
      const total = Number(((lexScore * 1.1 + (Number(row.co_boost) || 0) * 0.35) * effWeight * noteBonus * sameScopeBonus).toFixed(3));
      if (total > 0.45) out.push({ ...row, lexScore: Number(lexScore.toFixed(3)), total });
    }
    out.sort((a, b) => Number(b.total) - Number(a.total));
    return out;
  };

  let route = 'aux_complementary';
  let scored                                 = [];

  if (!auto && cls.intent && cls.confidence >= minConfidence) {
    route = 'intent_edge';
    const topEdgeRows = db.prepare(`
      SELECT n.*, e.weight AS edge_weight, e.co_boost, e.edge_penalty
      FROM routing_edges e
      JOIN concrete_nodes n ON n.node_id = e.node_id
      WHERE e.intent_id = ? AND ${visClause}
        AND e.weight > 0.25 AND e.edge_penalty > -0.35
        AND n.weight > 0.25 AND n.neg_penalty > -0.35
      ORDER BY (e.weight + e.co_boost) DESC
      LIMIT 200
    `).all(cls.intent, ...scopeParams);

    const mergedMap = new Map                                 ();
    for (const r of topEdgeRows) mergedMap.set(String(r.node_id || ''), r);
    const rareToks = [...expandedWeights.keys()].sort((a, b) => b.length - a.length).slice(0, 8);
    if (rareToks.length > 0) {
      const exactStmt = db.prepare(`
        SELECT n.*, e.weight AS edge_weight, e.co_boost, e.edge_penalty
        FROM routing_edges e
        JOIN concrete_nodes n ON n.node_id = e.node_id
        WHERE e.intent_id = ? AND ${visClause}
          AND e.weight > 0.25 AND e.edge_penalty > -0.35
          AND n.weight > 0.25 AND n.neg_penalty > -0.35
          AND (LOWER(n.content) LIKE ? OR LOWER(n.why) LIKE ? OR LOWER(n.keywords_json) LIKE ?)
        ORDER BY (e.weight + e.co_boost) DESC
        LIMIT 25
      `);
      for (const t of rareToks) {
        const pat = `%${t}%`;
        for (const r of exactStmt.all(cls.intent, ...scopeParams, pat, pat, pat)) {
          mergedMap.set(String(r.node_id || ''), r);
        }
      }
    }
    scored = scoreRows([...mergedMap.values()], false);
  }

  if (!auto && !scored.length && qTokens.length > 0) {
    route = cls.intent ? 'fallback_broad_no_edge' : 'fallback_broad';
    const searchToks = [...expandedWeights.entries()]
      .sort((a, b) => (b[1] - a[1]) || (b[0].length - a[0].length))
      .slice(0, 10)
      .map(([t]) => t);
    const likeParts = searchToks.map(() => '(LOWER(n.content) LIKE ? OR LOWER(n.why) LIKE ? OR LOWER(n.keywords_json) LIKE ?)');
    const likeParams            = [];
    for (const t of searchToks) {
      const pat = `%${t}%`;
      likeParams.push(pat, pat, pat);
    }
    const likeClause = likeParts.length ? `AND (${likeParts.join(' OR ')})` : '';
    let fbRows                                 = [];
    if (cls.intent) {
      fbRows = db.prepare(`
        SELECT n.*, COALESCE(e.weight, n.weight) AS edge_weight, COALESCE(e.co_boost, 0.0) AS co_boost, COALESCE(e.edge_penalty, 0.0) AS edge_penalty
        FROM concrete_nodes n
        LEFT JOIN routing_edges e ON e.node_id = n.node_id AND e.intent_id = ?
        WHERE ${visClause}
          AND n.weight > 0.25 AND n.neg_penalty > -0.35
          AND (e.edge_penalty IS NULL OR (e.edge_penalty > -0.35 AND e.weight > 0.25))
          ${likeClause}
        ORDER BY n.weight DESC
        LIMIT 200
      `).all(cls.intent, ...scopeParams, ...likeParams);
    } else {
      fbRows = db.prepare(`
        SELECT n.*, n.weight AS edge_weight, 0.0 AS co_boost, 0.0 AS edge_penalty
        FROM concrete_nodes n
        WHERE ${visClause}
          AND n.weight > 0.25 AND n.neg_penalty > -0.35
          ${likeClause}
        ORDER BY n.weight DESC
        LIMIT 200
      `).all(...scopeParams, ...likeParams);
    }
    scored = scoreRows(fbRows, true);
  }

  const eligible = (r                         ) =>
    !excludedSet.has(String(r.node_id)) && !isUnconfirmedRule(String(r.content || ''));
  if (sporeGateEnabled) scored = scored.filter(eligible);
  const notes                                 = [];
  const rawRefs                                 = [];
  const seen = new Set        ();
  const pickedIds = new Set        ();
  for (const item of scored) {
    const nid = String(item.node_id || '');
    if (excludedSet.has(nid)) continue;
    const key = String(item.content || '').slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    pickedIds.add(nid);
    if ((item.kind === 'note' || item.kind === 'prescription') && notes.length < 2) notes.push(item);
    else if (rawRefs.length < 4) rawRefs.push(item);
    if (notes.length >= 2 && rawRefs.length >= 4) break;
  }

  let hop2Ref                                 = null;
  if (!auto && scored.length > 0 && coGraph.size > 0) {
    const hop2Terms = new Map                ();
    for (const seed of scored.slice(0, 2)) {
      const seedKws = extractTokens(String(seed.content || ''));
      for (const kw of seedKws) {
        const nbs = coGraph.get(kw);
        if (!nbs) continue;
        for (const nb of nbs) {
          if (nb.npmi < 0.6 || nb.score < 0.45) continue;
          if (expandedWeights.has(nb.term)) continue;
          if (nb.score > (hop2Terms.get(nb.term) || 0)) hop2Terms.set(nb.term, nb.score);
        }
      }
    }
    if (hop2Terms.size > 0) {
      const pool = cls.intent
        ? db.prepare(`
            SELECT n.* FROM concrete_nodes n
            LEFT JOIN routing_edges e ON e.node_id = n.node_id AND e.intent_id = ?
            WHERE ${visClause} AND n.weight > 0.4 AND n.neg_penalty > -0.35
              AND (e.edge_penalty IS NULL OR (e.edge_penalty > -0.35 AND e.weight > 0.25))
            ORDER BY n.weight DESC LIMIT 250
          `).all(cls.intent, ...scopeParams)
        : db.prepare(`
            SELECT n.* FROM concrete_nodes n
            WHERE ${visClause} AND n.weight > 0.4 AND n.neg_penalty > -0.35
            ORDER BY n.weight DESC LIMIT 250
          `).all(...scopeParams);
      let bestScore = 0;
      for (const row of pool) {
        if (pickedIds.has(String(row.node_id || '')) || (sporeGateEnabled && !eligible(row))) continue;
        const hay = `${String(row.content || '')} ${String(row.why || '')}`.toLowerCase();
        let sc2 = 0;
        let bridgeTerm = '';
        for (const [term, tw] of hop2Terms.entries()) {
          if (hay.includes(term)) {
            sc2 += tw;
            if (!bridgeTerm) bridgeTerm = term;
          }
        }
        if (sc2 >= 0.6 && sc2 > bestScore) {
          bestScore = sc2;
          hop2Ref = { ...row, bridgeTerm, hop2Score: Number(sc2.toFixed(3)) };
        }
      }
    }
  }

  const excludedEventIds = new Set        ([...excluded.events, ...primaryEventIds]);
  if (excludedNodeIds.length > 0) {
    try {
      const st = db.prepare(`
        SELECT t.source_event_id FROM concrete_nodes n
        JOIN episodic_tuples t ON t.tuple_id = n.tuple_id
        WHERE n.node_id = ?
      `);
      for (const nid of excludedNodeIds) {
        const row = st.get(nid);
        const eid = Number(row?.source_event_id) || 0;
        if (eid > 0) excludedEventIds.add(eid);
      }
    } catch { /* ignore */ }
  }
  try {
    const penRows = db.prepare(`
      SELECT DISTINCT t.source_event_id FROM concrete_nodes n
      JOIN episodic_tuples t ON t.tuple_id = n.tuple_id
      LEFT JOIN routing_edges e ON e.node_id = n.node_id AND e.intent_id = ?
      WHERE (n.neg_penalty <= -0.35 OR e.edge_penalty <= -0.35) AND t.source_event_id > 0
    `).all(cls.intent || '');
    for (const r of penRows) {
      const eid = Number(r.source_event_id) || 0;
      if (eid > 0) excludedEventIds.add(eid);
    }
  } catch { /* ignore */ }
  db.close();

  // 1) 三探针冷库检索（带双保险防闲聊闸门 + CONTRAST_ONLY 事实/对照分离）
  const coldSearch = (sporeGateEnabled && coldProbeEnabled)
    ? await runSporeColdSearch(queryText, paths, {
        scope: sc,
        isolateGroups: true,
        isOwnerSession,
        axes: sporePre?.axes,
        excludedEventIds,
      })
    : null;
  const slots = coldSearch?.status === 'HIT_FULL' ? coldSearch.slots : [];
  const hasColdEvidence = slots.length > 0;
  const hasManualEvidence = !auto && (notes.length > 0 || rawRefs.length > 0 || Boolean(hop2Ref));

  // 2) 17 轴孢子门禁（P1 留白 / P2 纠偏 / B1 B2 B4 B5）
  const spore = sporeGateEnabled
    ? evaluateSporeClosure(queryText, {
        hasEvidence: hasColdEvidence || hasManualEvidence,
        confirmedScope: true,
        isOwnerSession,
        excludedNodeIds,
      })
    : null;

  // 3) 6h 短期情绪延续 & 主人私聊一次性衔接（严格隐私隔离）
  const moodLines           = [];
  if (moodCarryoverEnabled) {
    if (isGroup && !isOwnerSession) {
      const gm = await evaluateGroupMoodCarryover(paths, sc, queryText, {
        sporeAxes: spore?.axes || sporePre?.axes || [],
        p2Triggered: Boolean(spore?.p2Triggered || sporePre?.p2Triggered),
        record: opts.recordHit !== false,
      });
      moodLines.push(...gm.lines);
    } else if (isPrivate && isOwnerSession) {
      const ph = await consumeOwnerPrivateHandoff(paths, { consume: opts.recordHit !== false });
      moodLines.push(...ph.lines);
    }
  }

  // 组装精简互补提示卡（不重复主记忆的画像/事实，严格限字数）
  const lines           = [];
  const used = new Set        ();
  const textKeys = new Set        ();
  const header = auto ? '[图谱辅助 · 主记忆互补]' : '[图谱证据 · 当前会话]';
  const limit = Number.isFinite(maxChars) ? Math.min(auto ? 460 : 1200, Math.max(0, Math.floor(maxChars))) : 380;

  const pushRawLine = (line        ) => {
    if (!line) return;
    if ([header, ...lines, line].join('\n').length > limit) return;
    lines.push(line);
  };
  const pushEvidence = (ref        , key        , line        ) => {
    const normalized = normalizeEvidence(key);
    if (!normalized || used.has(ref) || textKeys.has(normalized)) return;
    if ([header, ...lines, line].join('\n').length > limit) return;
    lines.push(line);
    used.add(ref);
    textKeys.add(normalized);
  };

  // 优先放短期情绪 / 私聊衔接（最需要被看到）
  for (const ml of moodLines) pushRawLine(ml);

  // 孢子门禁仅在真正触发门禁告警时输出
  const gateAlert = Boolean(
    spore && (
      spore.p1Blocked ||
      spore.p2Triggered ||
      spore.gateAxes.includes('B1') ||
      spore.gateAxes.includes('B2') ||
      (spore.gateAxes.includes('B4') && !spore.hasB4Perm)
    ),
  );
  if (spore && gateAlert) {
    pushRawLine(`- ${spore.traceSummary}`);
  }

  // 冷库仅命中假设/疑问/计划对照（CONTRAST_ONLY）时，提醒勿当已发生事实
  if (coldSearch?.status === 'CONTRAST_ONLY' && coldSearch.contrastReadonly.length > 0) {
    const c0 = coldSearch.contrastReadonly[0];
    pushRawLine(`- [冷库仅对照·非事实 #${c0.eventId}(${c0.reason})] ${sanitizeUntrustedChatLine(c0.text).slice(0, 72)}（勿当既成事实）`);
  }

  // 冷库事实线索（从原始账本逐条核对范围/非自身/防注入，杜绝脏数据与已删记录回流）
  const safeToCite = !auto || (!spore || (spore.hasB4Perm && !spore.axes.some((a) => ['B1', 'B2', 'A3'].includes(a))));
  if (safeToCite && (slots.length > 0 || hasManualEvidence)) {
    const mem = new SqliteDb(paths.memoryDbPath, { readOnly: true });
    try {
      const lookup = mem.prepare('SELECT text, scope, is_self FROM raw_events WHERE id = ?');
      const cite = (ref        , label        , excerpt        ) => {
        if (excludedEventIds.has(ref)) return;
        const r = lookup.get(ref);
        const full = String(r?.text || '').trim();
        if (!r || relationScope(String(r.scope)) !== normSc || Number(r.is_self) !== 0 || !excerpt || !full.includes(excerpt)
            || SENSITIVE_FILTER_RE.test(full) || isUnconfirmedRule(full) || SPORE_META_DEBUG_RE.test(full)
            || normalizeEvidence(full) === normalizeEvidence(queryText)
            || (auto && (REL_UNSAFE.test(full) || riskyLine.test(full) || full.length > 140 || REL_UNCERTAIN.test(full)))) return;
        const clean = sanitizeUntrustedChatLine(full);
        pushEvidence(ref, full, `- [${label} #${ref}] ${clean.length > 96 ? clean.slice(0, 95) + '…' : clean}`);
      };
      for (const s of slots) {
        const relTag = RELATIVE_TIME_ANCHOR_RE.test(s.text) ? `·基准:${s.dayKey}` : '';
        const tag = s.slotType === 'latest' ? `冷库最新态 ${s.mmdd}${relTag}` : `冷库演变 ${s.mmdd}${relTag}`;
        cite(s.eventId, tag, s.text);
      }
      if (!auto) {
        for (const row of [...notes, ...rawRefs, ...(hop2Ref ? [hop2Ref] : [])]) {
          const m = /^U(\d+)$/.exec(String(row.tuple_id));
          if (m) cite(Number(m[1]), row === hop2Ref ? '二跳关联' : '原话', String(row.content));
        }
      }
    } finally { mem.close(); }
  }

  if (opts.recordHit !== false && spore) {
    if (spore.p2Triggered && previous?.last.traceId && Date.now() - previous.updatedAt <= SPORE_SESSION_TTL_MS) {
      retractTrace(paths, normSc, previous.last.traceId);
    }
    const canLearn = safeToCite && spore.hasB4Perm && !spore.p1Blocked && !spore.p2Triggered
      && !spore.axes.some((a) => ['B1', 'B2', 'B5', 'A3'].includes(a));
    const traceId = canLearn && coldSearch && !coldSearch.fromCache
      && (slots.some((s) => used.has(s.eventId)) || ['CONFIRMED_EMPTY', 'CONTRAST_ONLY'].includes(coldSearch.status))
      ? recordSporeTrace(paths, sc, spore.skeletonHash, coldSearch)
      : undefined;
    const shownNodes = [...notes, ...rawRefs, ...(hop2Ref ? [hop2Ref] : [])]
      .filter((n) => used.has(Number(String(n.tuple_id).slice(1))))
      .map((n) => String(n.node_id));
    commitSporeTurn(traceKey, { traceId, nodes: shownNodes, events: [...used], cards: [] }, excluded, spore.p2Triggered);
  }

  if (slots.length > 0 && used.size > 0) route = 'spore_cold_probe';
  else if (coldSearch?.status === 'CONTRAST_ONLY') route = 'spore_contrast_only';
  else if (moodLines.length > 0 && used.size === 0) route = 'mood_handoff';
  else if (gateAlert) route = 'spore_gate';

  const extraPrompt = lines.length ? [header, ...lines].join('\n') : '';
  return {
    hit: Boolean(extraPrompt),
    route,
    intent: cls.intent,
    confidence: cls.confidence,
    notes,
    rawRefs,
    hop2Ref,
    spore,
    coldSearch,
    extraPrompt,
  };
}

async function getStats(paths            )                                          {
  if (!(await fileExists(paths.graphDbPath))) return null;
  const db = new SqliteDb(paths.graphDbPath, { readOnly: true });
  const row = db.prepare("SELECT v FROM meta WHERE k = 'stats'").get();
  let liveAmb = 0;
  let activeSubSpores = 0;
  let liveMoodNotes = 0;
  try {
    const r = db.prepare('SELECT COUNT(*) AS n FROM ambiguous_feedback').get();
    liveAmb = Number(r?.n) || 0;
  } catch { /* ignore */ }
  try {
    const r = db.prepare("SELECT COUNT(*) AS n FROM sub_spores WHERE status = 'active'").get();
    activeSubSpores = Number(r?.n) || 0;
  } catch { /* ignore */ }
  try {
    const r = db.prepare('SELECT COUNT(*) AS n FROM mood_notes WHERE created_at >= ?').get(Date.now() - MOOD_TTL_MS);
    liveMoodNotes = Number(r?.n) || 0;
  } catch { /* ignore */ }
  db.close();
  const base = row ? JSON.parse(String(row.v)) : {};
  return { ...base, ambiguousCount: liveAmb, activeSubSpores, liveMoodNotes };
}

export default {
  id: 'wisdom-graph',
  name: '知识智慧图谱',
  description: '主记忆互补辅助版（0-Token纯本地）：孢子三探针跨词面冷库兜底、事实/对照分离(CONTRAST_ONLY)、17轴语义门禁与P1/P2纠偏、6h短期情绪延续与主人私聊日记/群聊小插曲一次性衔接。不重复主记忆画像，无联网权限。',
  version: '2.8.2',
  module: 'daily',
  capabilities: ['filesystem'],
  menuGroup: '长期记忆',
  menuAliases: ['图谱', '记忆图谱', '智慧图谱', '孢子指纹'],
  menuCommands: [
    { command: '/图谱状态', description: '查看辅助模式索引、子孢子、短期情绪与反馈统计' },
    { command: '/图谱查询', description: '只读查询当前会话冷库原话、门禁与衔接预览' },
    { command: '/图谱指纹', description: '离线诊断 17 轴孢子指纹、对照分离与冷库三探针' },
    { command: '/图谱重建', description: '幂等重建本地辅助索引与子孢子（仅主人）' },
    { command: '/图谱扣分', description: '边级/节点级/子孢子扣分与永久剪枝（仅主人）' },
    { command: '/图谱裁决', description: '裁决模糊/反讽反馈待审队列（仅主人）' },
  ],
  settings: [
    { key: 'injectEnabled', label: '启用唤醒前主记忆互补辅助注入', type: 'boolean', default: true },
    { key: 'sporeGateEnabled', label: '启用 17 轴孢子门禁（P1 留白 + P2 跨轮纠偏 + 反讽/调侃阻断）', type: 'boolean', default: true },
    { key: 'coldProbeEnabled', label: '启用三探针跨词面冷库兜底（含事实/对照分离 + 子孢子半衰期）', type: 'boolean', default: true },
    { key: 'moodCarryoverEnabled', label: '启用 6h 短期情绪延续与主人私聊日记/群聊小插曲一次性衔接', type: 'boolean', default: true },
    { key: 'injectMaxChars', label: '辅助提示最大字数上限（默认 380，不挤占主记忆）', type: 'number', default: 380 },
    { key: 'autoRebuildHours', label: '自动后台刷新索引间隔（小时，0 关闭）', type: 'number', default: 6 },
    { key: 'dataDir', label: '数据根目录（留空自动定位）', type: 'text', default: '' },
  ],
  commands: {
    '/图谱状态': async ({ config }                ) => {
      const st = await getStats(resolvePaths(config));
      if (!st) return { handled: true, reply: '图谱尚未构建，请发送 /图谱重建 或在控制台点击重建辅助索引。' };
      return {
        handled: true,
        reply: [
          `[知识智慧图谱 v${String(st.version || '2.8.2')} · 主记忆互补辅助版]`,
          `原话事件: ${String(st.sourceEvents)} | 节点: ${String(st.nodeCount)} | 路由边: ${String(st.edgeCount)} | 共现词: ${String(st.coGraphTerms)}`,
          `活跃子孢子: ${String(st.activeSubSpores || 0)} | 6h 短期情绪记录: ${String(st.liveMoodNotes || 0)}`,
          `二刷反馈 r: ${String(st.feedbackFilledPass2)} (+${String(st.feedbackPos)} / -${String(st.feedbackNeg)}, 隐式重问 ${String(st.feedbackImplicitRepeat || 0)}) | 模糊待审: ${String(st.ambiguousCount || 0)}`,
        ].join('\n'),
      };
    },
    '/图谱查询': async (ctx                                        ) => {
      const q = String(ctx.args || '').trim();
      if (!q) return { handled: true, reply: '用法：/图谱查询 <问题或关键词>' };
      const result = await queryGraph(
        q,
        resolvePaths(ctx.config),
        ctx.sessionKey,
        0.4,
        800,
        true,
        ctx.isOwner === true,
        {
          recordHit: false,
          sporeGateEnabled: ctx.config.sporeGateEnabled !== false,
          coldProbeEnabled: ctx.config.coldProbeEnabled !== false,
          moodCarryoverEnabled: ctx.config.moodCarryoverEnabled !== false,
        },
      );
      return { handled: true, reply: result.extraPrompt || '当前会话未命中需要补充的冷库证据或情绪衔接。' };
    },
    '/图谱指纹': async (ctx                                        ) => {
      const q = String(ctx.args || '').trim();
      if (!q) return { handled: true, reply: '用法：/图谱指纹 <句子>' };
      const r = await queryGraph(
        q,
        resolvePaths(ctx.config),
        ctx.sessionKey,
        0.4,
        800,
        true,
        ctx.isOwner === true,
        {
          recordHit: false,
          sporeGateEnabled: true,
          coldProbeEnabled: ctx.config.coldProbeEnabled !== false,
          moodCarryoverEnabled: false,
        },
      );
      const sp = r.spore || evaluateSporeClosure(q, { hasEvidence: false, confirmedScope: Boolean(ctx.sessionKey), isOwnerSession: ctx.isOwner === true });
      const cs = r.coldSearch;
      const coldLine = cs
        ? `冷库探针: ${cs.status} | 锚点: ${cs.anchors.join(',') || '无'} | P3实词: ${cs.p3Term || '无'} | 对照: ${cs.contrastReadonly.length}条 | 缓存: ${cs.fromCache ? '命中' : '实时'} (${cs.trace.elapsedMs}ms)`
        : '冷库探针: 关闭';
      const lines = [
        sp.traceSummary,
        `硬轴: ${sp.hardAxes.join(',') || '无'} | 软轴: ${sp.softAxes.join(',') || '无'} | 位图: 0x${sp.bitmap.toString(16)}`,
        `P1: ${sp.p1Status} | P2纠偏: ${sp.p2Triggered ? '触发' : '未触发'} | C5证据: ${sp.hasEvidence ? '命中' : '无'} | Scope: ${sp.scopeState}`,
        coldLine,
        ...(cs && cs.briefLines.length ? cs.briefLines : []),
      ];
      return { handled: true, reply: lines.join('\n') };
    },
    '/图谱重建': async (ctx                                        ) => {
      if (ctx.isOwner !== true) return { handled: true, reply: '仅主人可触发全量图谱重建。' };
      const st = await rebuildGraph(resolvePaths(ctx.config));
      return {
        handled: true,
        reply: `辅助图谱重建完成 (${String(st.elapsedMs)}ms)：原话 ${String(st.sourceEvents)} / 节点 ${String(st.nodeCount)} / 边 ${String(st.edgeCount)} / 活跃子孢子 ${String(st.activeSubSpores || 0)} / 二刷反馈 ${String(st.feedbackFilledPass2)} / 模糊待审 ${String(st.ambiguousCount)}`,
      };
    },
    '/图谱扣分': async (ctx                                        ) => {
      if (ctx.isOwner !== true) return { handled: true, reply: '仅主人可标记负样本。' };
      const parts = String(ctx.args || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return { handled: true, reply: '用法：/图谱扣分 <node_id或S子孢子编号> [意图名] [原因]' };
      const nodeId = parts[0];
      const maybeIntent = parts[1] && CONTROLLED_INTENTS.some(i => i.intentId === parts[1]) ? parts[1] : '';
      const reason = (maybeIntent ? parts.slice(2) : parts.slice(1)).join(' ') || 'owner_mark_bad';
      const res = markBad(resolvePaths(ctx.config), nodeId, maybeIntent, reason, -0.4);
      return {
        handled: true,
        reply: res.ok
          ? `已写入${res.scope === 'edge' ? `边级(${String(res.intentId)})` : (res.scope === 'sub_spore' ? '子孢子剪枝' : '节点级')}扣分 ${nodeId} (-0.4)，当前权重=${String(res.newWeight)}`
          : String(res.error || '扣分失败'),
      };
    },
    '/图谱裁决': async (ctx                                        ) => {
      if (ctx.isOwner !== true) return { handled: true, reply: '仅主人可裁决模糊反馈。' };
      const [ambId, verdict] = String(ctx.args || '').trim().split(/\s+/).filter(Boolean);
      if (!ambId || !verdict) return { handled: true, reply: '用法：/图谱裁决 <amb_id> <正|负>' };
      const res = resolveAmbiguous(resolvePaths(ctx.config), ambId, verdict);
      return {
        handled: true,
        reply: res.ok
          ? `已裁决 ${ambId} -> ${String(res.verdict)} (delta=${String(res.delta)}, 更新路由边 ${String(res.updatedEdges)} 条)`
          : String(res.error || '裁决失败'),
      };
    },
  },
  hooks: {
    onBeforeWake: async (wake         ) => {
      try {
        const { config = {}, sessionKey = '', recentUserText = '', isOwnerSession } = wake;
        if (config.injectEnabled === false) return {};
        const paths = resolvePaths(config);
        const hrs = Number(config.autoRebuildHours ?? 6);
        if (Number.isFinite(hrs) && hrs > 0) void maybeScheduleBackgroundRebuild(paths, hrs);
        const sc = relationScope(sessionKey);
        const q = String(recentUserText || '').trim();
        if (!sc || (sc.startsWith('private:') && isOwnerSession !== true) || q.length < 2 || q.length > 600 || q.startsWith('/')) {
          return {};
        }
        const known = validSnapshot(wake);
        const res = await queryGraph(
          q,
          paths,
          sc,
          0.4,
          Number(config.injectMaxChars ?? 380),
          true,
          isOwnerSession === true,
          {
            automatic: true,
            primary: known ? wake.primaryRecall .items : undefined,
            sporeGateEnabled: config.sporeGateEnabled !== false,
            coldProbeEnabled: config.coldProbeEnabled !== false,
            moodCarryoverEnabled: config.moodCarryoverEnabled !== false,
          },
        );
        return res.extraPrompt ? { extraPrompt: res.extraPrompt } : {};
      } catch {
        return {};
      }
    },
  },
  actions: {
    rebuild: {
      label: '重建辅助索引（冷库+共现+子孢子+二刷反馈）',
      timeoutMs: 30000,
      run: async ({ config }                                                                 ) => rebuildGraph(resolvePaths(config)),
    },
    stats: {
      label: '查看图谱统计',
      run: async ({ config }                                                                 ) => (await getStats(resolvePaths(config))) || { ok: false, error: '尚未构建' },
    },
    ambiguousQueue: {
      label: '查看模糊/反讽待审反馈队列',
      run: async ({ config }                                                                 ) => {
        const p = resolvePaths(config);
        if (!(await fileExists(p.graphDbPath))) return { ok: false, items: [] };
        const db = new SqliteDb(p.graphDbPath, { readOnly: true });
        const items = db.prepare('SELECT amb_id, tuple_id, intent_id, bot_reply, follow_up, reason FROM ambiguous_feedback ORDER BY created_at DESC LIMIT 20').all();
        db.close();
        return { ok: true, count: items.length, items };
      },
    },
    sporeInspect: {
      label: '孢子指纹与冷库离线诊断',
      run: async ({ config, payload }                                                                                                    ) => {
        const text = String(payload?.text || '').trim();
        const scope = String(payload?.scope || '');
        const isOwner = payload?.isOwner === true;
        if (!text) return { ok: false, error: '请提供 payload.text' };
        const qRes = await queryGraph(text, resolvePaths(config), scope, 0.4, 380, true, isOwner, {
          recordHit: false,
          sporeGateEnabled: true,
          coldProbeEnabled: config?.coldProbeEnabled !== false,
          moodCarryoverEnabled: false,
        });
        const spore = qRes.spore || evaluateSporeClosure(text, { hasEvidence: false, confirmedScope: Boolean(scope), isOwnerSession: isOwner });
        return { ok: true, spore, coldSearch: qRes.coldSearch, intent: qRes.intent, route: qRes.route, hit: qRes.hit };
      },
    },
    resolveAmbiguous: {
      label: '裁决模糊/反讽反馈（payload: {ambId, verdict}）',
      run: async ({ config, payload }                                                                                                    ) =>
        resolveAmbiguous(resolvePaths(config), String(payload?.ambId || ''), String(payload?.verdict || '')),
    },
  },
  setupGuide: async ({ config }                                                                 ) => {
    const p = resolvePaths(config);
    const hasMem = await fileExists(p.memoryDbPath);
    const hasGraph = await fileExists(p.graphDbPath);
    return {
      title: '知识智慧图谱 v2.8.2 · 主记忆互补辅助版',
      summary: '纯本地 0-Token 辅助层（仅 filesystem 权限）：不与主记忆重复争抢画像/事实，专注冷库三探针溯源、事实/对照分离、17 轴语义门禁与 6h 短期情绪/主人私聊日记衔接。',
      checks: [
        { id: 'mem-db', label: '主记忆库 memory-v2.sqlite（只读）', status: hasMem ? 'ok' : 'missing', detail: hasMem ? '已检测到原始账本' : '未找到账本，请检查数据根目录' },
        { id: 'graph-db', label: '辅助索引 wisdom-graph.sqlite', status: hasGraph ? 'ok' : 'warn', detail: hasGraph ? '辅助索引已就绪' : '请点击重建辅助索引初始化', actionId: 'rebuild', actionLabel: '立即重建' },
      ],
      steps: [
        { title: '初始化/刷新辅助索引', detail: '只读挂载原始账本，构建冷库索引、二刷反馈队列与 15/30 天衰减子孢子。', actionId: 'rebuild', actionLabel: '重建索引' },
        { title: '零噪音按需补充', detail: '普通闲聊 0 注入；仅在冷库跨词面溯源、事实/对照分离、语义门禁或 6h 情绪/私聊日记衔接触发时补充极简提示（≤380字）。' },
      ],
    };
  },
}                 ;
