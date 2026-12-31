import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { access, readFile } from 'node:fs/promises';
import * as sqlite from 'node:sqlite';
                                                               

                                                                               
                          
                         
                                                            
                                                                 
                                                 
    
                
  

const SqliteDb = (sqlite                                      )['DatabaseSync']              ;

                     
                   
               
                  
 

                          
                        
                     
                           
              
                          
                    
                 
 

                      
               
               
                 
             
                
 

                      
                       
                      
                    
                   
 

const CONTROLLED_INTENTS              = [
  { intentId: '询问做法', desc: '询问具体操作步骤或方法', terms: ['怎么弄', '怎么做', '怎么搞', '怎么用', '如何', '咋弄', '咋搞', '教我', '步骤', '教程', '方法'] },
  { intentId: '评价判断', desc: '询问好不好、怎么样、值不值得', terms: ['怎么样', '好不好', '值不值', '行不行', '靠谱吗', '好用吗', '感觉如何', '评价', '好看吗'] },
  { intentId: '画图生图', desc: '生图、LoRA、ComfyUI、画图与审美', terms: ['画图', '生图', '画一张', 'lora', 'comfyui', 'krea', 'anima', '工作流', '放大', '海报', '发丝', '构图', '涂鸦', '画笔'] },
  { intentId: '唱歌翻唱', desc: '点歌、翻唱、RVC、Roformer 音频处理', terms: ['唱歌', '唱一首', '翻唱', 'rvc', 'roformer', '干声', '伴奏', '高音', '破音', '歌单', '雨爱', '此生不换'] },
  { intentId: '技术排障', desc: '报错、卡顿、连不上、超时与修 Bug', terms: ['报错', '失败', '拦截', '超时', '卡住', '卡死', '连不上', '没反应', '没出来', '修复', '补丁', '日志', '413', 'bug'] },
  { intentId: '配置运维', desc: '更新版本、改配置、开关插件、白名单', terms: ['更新', '配置', '重启', '端口', '白名单', '权限', '插件', '扩展', '控制台', '工作台', '模型', '额度', '版本'] },
  { intentId: '记忆回溯', desc: '查历史记录、群日报、旧账、图谱', terms: ['记忆', '图谱', '账本', '群日报', '历史', '以前', '之前', '记得吗', '说过', '查一下'] },
  { intentId: '游戏讨论', desc: '鸣潮、角色、实机、下棋、游戏玩法', terms: ['鸣潮', '露希尔', '卡提希娅', '芙露德莉斯', '共鸣者', '实机', '卡池', '机甲', '五子棋', '下棋', '游戏'] },
  { intentId: '行情仓位', desc: '仓位、行情、股票、基金、涨跌', terms: ['仓位', '行情', '大盘', '加仓', '减仓', '止损', '抄底', '涨跌', '收益', '持仓'] },
  { intentId: '表情整活', desc: '表情包合成、贴贴、摸摸、锤爆', terms: ['表情', '表情包', '锤爆', '摸摸', 'rua', '贴贴', '喜报', '悲报', '动图', 'gif'] },
  { intentId: '规则约束', desc: '明确要求、禁令、默认行为规范', terms: ['记住', '以后', '默认', '不许', '不要', '别再', '禁止', '只保留', '锁死', '规矩', '规范'] },
  { intentId: '反馈纠错', desc: '指出不对、歪了、扣分、表扬确认', terms: ['不对', '错了', '搞错了', '歪了', '不好', '不错', '挺好', '可以', '没问题', '稳了', '好用'] },
  { intentId: '情感安抚', desc: '疲惫、烦躁、吐槽、安慰、贴近陪伴', terms: ['烦', '累', '难受', '冷', '心疼', '摸摸头', '安慰', '辛苦', '委屈', '开心', '偏心'] },
  { intentId: '角色人设', desc: '猫耳、尾巴、纸箱、猫娘自述与称呼', terms: ['猫耳', '尾巴', '纸箱', '小鱼干', '本喵', '猫娘', '保温', '脊髓'] },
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
const POS_FEEDBACK_RE = /(好用|可以|不错|挺好|稳了|没问题|对了|赞|牛|厉害|好看|好听|不破|不卡|清楚|通畅|收到|谢谢|夸)/;
const NEG_FEEDBACK_RE = /(不对|错了|搞错|卡住|卡死|报错|失败|拦截|没出来|没反应|连不上|破音|断断续续|奇怪|歪了|不行|删了|不要了|垃圾|太慢|漏了|烦|答非所问)/;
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

function resolvePaths(config                                                      = {})             {
  const baseDir = String(config.dataDir || '').trim() || path.join(os.homedir(), '.gemini', 'agy-hakimipara');
  const stateDir = path.join(baseDir, 'state');
  return {
    memoryDbPath: String(config.memoryDbPath || '').trim() || path.join(stateDir, 'memory-v2.sqlite'),
    graphDbPath: String(config.graphDbPath || '').trim() || path.join(stateDir, 'wisdom-graph.sqlite'),
    diaryPath: String(config.diaryPath || '').trim() || path.join(baseDir, 'cat-workspace', 'cat-diary.md'),
    rolePath: String(config.rolePath || '').trim() || path.join(baseDir, 'roles', String(config.roleFile || '基米奈.md')),
  };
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
  for (const item of CONTROLLED_INTENTS) {
    let hits = 0;
    const isGeneric = item.intentId === '询问做法' || item.intentId === '评价判断';
    for (const term of item.terms) {
      if (cleanForMatch.includes(term.toLowerCase())) {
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

function initGraphSchema(db                          )       {
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);');
  const verRow = db.prepare("SELECT v FROM meta WHERE k = 'version'").get();
  const prevVer = String(verRow?.v || '');
  if (prevVer && prevVer !== '2.0.0') {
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

    CREATE TABLE IF NOT EXISTS abstract_strategies (
      strategy_id TEXT PRIMARY KEY,
      intent_id TEXT NOT NULL,
      situation_pattern TEXT NOT NULL,
      action_pattern TEXT NOT NULL,
      expected_result TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'candidate',
      scene_count INTEGER NOT NULL DEFAULT 1,
      evidence_tuple_ids_json TEXT NOT NULL,
      hit_count INTEGER NOT NULL DEFAULT 0,
      fail_count INTEGER NOT NULL DEFAULT 0,
      weight REAL NOT NULL DEFAULT 1.0,
      updated_at INTEGER NOT NULL
    );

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
  `);
}

function loadCooccurrenceGraph(memDb                          )                            {
  const adj = new Map                                 ();
  try {
    const rows = memDb.prepare('SELECT snapshot_json FROM cat_word_graphs').all();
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

                    
                    
                
                            
               
                  
              
                                   
                  
                    
 

async function collectNotes(memDb                          , diaryPath        , rolePath        )                      {
  const notes             = [];

  if (await fileExists(diaryPath)) {
    const raw = await readFile(diaryPath, 'utf8');
    const sections = raw.split(/^###\s+/m).slice(1);
    for (const sec of sections) {
      const lines = sec.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (!lines.length) continue;
      const heading = lines[0];
      const bodyLines           = [];
      let unfinished = '';
      let shareLine = '';
      for (const l of lines.slice(1)) {
        if (l.startsWith('- 未完念头：')) unfinished = l.replace(/^- 未完念头：/, '').trim();
        else if (l.startsWith('- 想跟哥哥提：')) shareLine = l.replace(/^- 想跟哥哥提：/, '').trim();
        else bodyLines.push(l);
      }
      const body = bodyLines.join(' ');
      if (SENSITIVE_FILTER_RE.test(body)) continue;
      const why = heading.replace(/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*·\s*/, '').trim();
      const content = `${why}：${body.slice(0, 140)}${unfinished ? `（未完念头：${unfinished.slice(0, 50)}）` : ''}`;
      notes.push({
        sourceKey: `diary:${heading}`,
        scope: 'global:diary',
        intentHint: '自主思考',
        kind: 'note',
        content,
        why: `触发缘由：${why}${shareLine ? '；' + shareLine.slice(0, 60) : ''}`,
        visibility: 'public',
        rawSpan: `[cat-diary] ${heading}`,
        createdAt: Date.now(),
      });
    }
  }

  try {
    const rows = memDb.prepare('SELECT id, peer_name, entry, created_at FROM role_persona_diaries').all();
    for (const r of rows) {
      const entry = String(r.entry || '').trim();
      if (!entry || SENSITIVE_FILTER_RE.test(entry)) continue;
      notes.push({
        sourceKey: `persona_diary:${r.id}`,
        scope: 'private:owner',
        intentHint: /修|卡|任务|派|改/.test(entry) ? '复盘教训' : '自主思考',
        kind: 'note',
        content: entry.slice(0, 160),
        why: `与${String(r.peer_name || '主人')}的互动手账`,
        visibility: 'private',
        rawSpan: `[role_persona_diaries#${r.id}]`,
        createdAt: Number(r.created_at) || Date.now(),
      });
    }
  } catch { /* optional table */ }

  try {
    const facts = memDb.prepare('SELECT id, scope, kind, category, content, visibility, created_at FROM memory_facts WHERE archived=0 AND COALESCE(no_inject,0)=0').all();
    for (const f of facts) {
      const content = String(f.content || '').trim();
      if (content.length < 6 || SENSITIVE_FILTER_RE.test(content)) continue;
      const isPrivate = f.visibility === 'dm' || /private/i.test(String(f.scope || ''));
      const isPresc = PRESCRIPTION_RE.test(content);
      notes.push({
        sourceKey: `mem_fact:${f.id}`,
        scope: String(f.scope || 'global'),
        intentHint: isPresc ? '复盘教训' : null,
        kind: isPresc ? 'prescription' : 'fact',
        content: content.slice(0, 140),
        why: `长期记忆(${String(f.category || f.kind || 'fact')})`,
        visibility: isPrivate ? 'private' : 'public',
        rawSpan: `[memory_facts#${f.id}]`,
        createdAt: Number(f.created_at) || Date.now(),
      });
    }
  } catch { /* optional table */ }

  if (await fileExists(rolePath)) {
    const raw = await readFile(rolePath, 'utf8');
    const blocks = raw.split(/^##+\s+/m).slice(1);
    for (const blk of blocks) {
      const lines = blk.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length < 2) continue;
      const title = lines[0];
      const text = lines.slice(1).join(' ').replace(/\s+/g, ' ');
      if (SENSITIVE_FILTER_RE.test(text) || text.length < 12) continue;
      const isRule = PRESCRIPTION_RE.test(text) || /规范|规矩|原则|边界|反思|翻唱|生图/.test(title);
      notes.push({
        sourceKey: `role:${title}`,
        scope: 'global:role',
        intentHint: isRule ? '复盘教训' : '角色人设',
        kind: isRule ? 'prescription' : 'note',
        content: `${title}：${text.slice(0, 140)}`,
        why: `角色设定条款(${title})`,
        visibility: 'public',
        rawSpan: `[role#${title}]`,
        createdAt: Date.now(),
      });
    }
  }

  return notes;
}

export async function rebuildGraph(paths            , maxEvents = 20000)                                   {
  const t0 = Date.now();
  if (!(await fileExists(paths.memoryDbPath))) {
    throw new Error('未找到账本数据库 memory-v2.sqlite');
  }
  const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
  const graphDb = new SqliteDb(paths.graphDbPath);
  initGraphSchema(graphDb);

  // Preserve both node-level and edge-level manual marks across rebuilds
  const nodeMarks = new Map                ();
  const edgeMarks = new Map                ();
  for (const row of graphDb.prepare('SELECT node_id, intent_id, delta FROM feedback_marks').all()) {
    const nid = String(row.node_id || '');
    const iid = String(row.intent_id || '');
    const d = Number(row.delta) || 0;
    if (iid) edgeMarks.set(`${iid}::${nid}`, d);
    else nodeMarks.set(nid, d);
  }

  const coGraph = loadCooccurrenceGraph(memDb);
  const notes = await collectNotes(memDb, paths.diaryPath, paths.rolePath);

  graphDb.exec('BEGIN IMMEDIATE');
  try {
    graphDb.exec(`
      DELETE FROM intent_vocab;
      DELETE FROM episodic_tuples;
      DELETE FROM concrete_nodes;
      DELETE FROM routing_edges;
      DELETE FROM abstract_strategies;
      DELETE FROM abstract_candidates;
      DELETE FROM ambiguous_feedback;
    `);

    const insVocab = graphDb.prepare('INSERT INTO intent_vocab (intent_id, description, terms_json) VALUES (?, ?, ?)');
    for (const it of CONTROLLED_INTENTS) insVocab.run(it.intentId, it.desc, JSON.stringify(it.terms));

    const events = memDb.prepare(
      'SELECT id, scope, user_id, nickname, text, is_self, created_at FROM raw_events ORDER BY scope, id ASC LIMIT ?'
    ).all(maxEvents);

    const byScope = new Map                                        ();
    for (const ev of events) {
      const sc = String(ev.scope || 'unknown');
      let list = byScope.get(sc);
      if (!list) { list = []; byScope.set(sc, list); }
      list.push(ev);
    }

    const insTuple = graphDb.prepare(`
      INSERT OR REPLACE INTO episodic_tuples
      (tuple_id, scope, source_event_id, reply_event_id, o, s, a, r, r_polarity, r_state, r_source, g, g_conf, g_secondary, needs_arbitrate, raw_span, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insNode = graphDb.prepare(`
      INSERT OR REPLACE INTO concrete_nodes
      (node_id, tuple_id, scope, kind, content, why, keywords_json, confidence, weight, neg_penalty, visibility, raw_span, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insEdge = graphDb.prepare(`
      INSERT OR REPLACE INTO routing_edges (intent_id, node_id, weight, co_boost, edge_penalty, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insCand = graphDb.prepare('INSERT OR REPLACE INTO abstract_candidates (cand_id, scope, text, tokens_json, created_at) VALUES (?, ?, ?, ?, ?)');
    const insAmb = graphDb.prepare('INSERT OR REPLACE INTO ambiguous_feedback (amb_id, tuple_id, scope, intent_id, bot_reply, follow_up, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');

    let tupleCount = 0;
    let nodeCount = 0;
    let edgeCount = 0;
    let candCount = 0;
    let feedbackFilledPass2 = 0;
    let feedbackPos = 0;
    let feedbackNeg = 0;
    let feedbackImplicitRepeat = 0;
    let ambiguousCount = 0;
    let arbitrateQueueCount = 0;

    // 频刷冷却窗：同 scope + 相同内容指纹 10 分钟内只计 1 次反馈，并做 log 阻尼
    const cooldownLastTs = new Map                ();
    const spamHitCount = new Map                ();

    const strategyBuckets = new Map          
                     
                        
                          
                       
                  
                  
                      
      ();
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
      const visibility                       = /private/i.test(scope) ? 'private' : 'public';

      for (let i = 0; i < list.length; i++) {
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

          // Pass-2 三态反馈采集（正 / 负 / 模糊 + 2 分钟重问隐式负反馈 + 10 分钟频刷阻尼）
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
              ambiguousCount++;
              insAmb.run(hashId('A', `${tupleId}:${nt}`), tupleId, scope, cls.intent, text.slice(0, 100), nt.slice(0, 100), evRes.source, evTs);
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

          insTuple.run(
            tupleId, scope, trigger ? Number(trigger.id) : Number(ev.id), Number(ev.id),
            oText.slice(0, 200), situation, text.slice(0, 200),
            rText, rPol, rState, rSource,
            cls.intent, cls.confidence, cls.secondary, cls.needsArbitrate ? 1 : 0,
            `[seq#${ev.id}] ${text.slice(0, 120)}`, evTs
          );
          tupleCount++;

          const sents = splitSentencesForNodes(text);
          for (let idx = 0; idx < sents.length; idx++) {
            const sent = sents[idx];
            const isPresc = PRESCRIPTION_RE.test(sent);
            const nodeId = hashId('N', `${tupleId}:${idx}:${sent}`);
            const kws = extractTokens(`${oText} ${sent}`).slice(0, 14);
            const nodePen = nodeMarks.get(nodeId) || 0;
            const baseWeight = Math.max(0.1, Number((1.0 + dampedDelta + nodePen).toFixed(3)));

            insNode.run(
              nodeId, tupleId, scope, isPresc ? 'prescription' : 'claim', sent,
              oText ? `回应：${oText.slice(0, 60)}` : '',
              JSON.stringify(kws), isPresc ? 0.56 : 0.52, baseWeight, nodePen,
              visibility, `[${tupleId}] ${sent}`, evTs
            );
            nodeCount++;

            if (cls.intent) {
              const coBoost = computeCoBoost(cls.intent, kws);
              const ePen = edgeMarks.get(`${cls.intent}::${nodeId}`) || 0;
              insEdge.run(cls.intent, nodeId, Math.max(0.05, Number((baseWeight + ePen).toFixed(3))), coBoost, ePen, now);
              edgeCount++;
            }
          }

          if (cls.intent && text.length >= 10) {
            const actionTag = PRESCRIPTION_RE.test(text)
              ? '给出明确规范/核实动作'
              : (/查|看|日志|配置|文件/.test(text) ? '答前先核实本地状态' : '直接按意图回应并给结论');
            const bKey = `${cls.intent}::${actionTag}`;
            let b = strategyBuckets.get(bKey);
            if (!b) {
              b = { intent: cls.intent, actionTag, scenes: new Set(), tuples: [], pos: 0, neg: 0, sampleO: oText.slice(0, 40) };
              strategyBuckets.set(bKey, b);
            }
            b.scenes.add(`${scope}:${dateStr}`);
            if (b.tuples.length < 12) b.tuples.push(tupleId);
            if (dampedDelta > 0) b.pos++;
            if (dampedDelta < 0) b.neg++;
          }
          continue;
        }

        if (text.length >= 10 && !PURE_GREETING_RE.test(text)) {
          const cls = classifyIntent(text, coGraph);
          const tupleId = `U${ev.id}`;
          const dateStr = new Date(evTs).toISOString().slice(0, 10);
          const isPresc = PRESCRIPTION_RE.test(text);

          if (!cls.intent) {
            if (text.length >= 12 && text.length <= 120 && candCount < 1500) {
              insCand.run(hashId('C', `${ev.id}:${text}`), scope, text, JSON.stringify(extractTokens(text).slice(0, 10)), evTs);
              candCount++;
            }
            continue;
          }

          insTuple.run(
            tupleId, scope, Number(ev.id), null,
            text.slice(0, 200), `${scope}|${dateStr}`, '',
            '', 0, 'neutral', 'none',
            cls.intent, cls.confidence, cls.secondary, cls.needsArbitrate ? 1 : 0,
            `[seq#${ev.id}] ${String(ev.nickname || '')}: ${text.slice(0, 120)}`, evTs
          );
          tupleCount++;

          if (isPresc || cls.confidence >= 0.55) {
            const snippet = text.slice(0, 90);
            const nodeId = hashId('N', `${tupleId}:${snippet}`);
            const kws = extractTokens(snippet).slice(0, 12);
            const nodePen = nodeMarks.get(nodeId) || 0;
            const w = Math.max(0.1, Number((0.9 + nodePen).toFixed(3)));
            insNode.run(
              nodeId, tupleId, scope, isPresc ? 'prescription' : 'fact',
              snippet, `群友提及`,
              JSON.stringify(kws), isPresc ? 0.57 : 0.52, w, nodePen,
              visibility, `[${tupleId}] ${snippet}`, evTs
            );
            nodeCount++;
            const coBoost = computeCoBoost(cls.intent, kws);
            const ePen = edgeMarks.get(`${cls.intent}::${nodeId}`) || 0;
            insEdge.run(cls.intent, nodeId, Math.max(0.05, Number((w + ePen).toFixed(3))), coBoost, ePen, now);
            edgeCount++;
          }
        }
      }
    }

    // Ingest notes
    let noteCount = 0;
    for (const n of notes) {
      const tupleId = hashId('M', n.sourceKey);
      const cls = classifyIntent(`${n.content} ${n.why}`, coGraph);
      const primaryIntent = n.intentHint || cls.intent || '自主思考';
      const kws = extractTokens(`${n.content} ${n.why}`).slice(0, 18);
      const nodeId = hashId('N', n.sourceKey);
      const nodePen = nodeMarks.get(nodeId) || 0;
      const w = Math.max(0.1, Number((1.25 + nodePen).toFixed(3)));

      insTuple.run(
        tupleId, n.scope, 0, null,
        n.why.slice(0, 160), `note|${n.visibility}`, n.content.slice(0, 200),
        '', 0, 'neutral', 'note',
        primaryIntent, 0.85, cls.intent && cls.intent !== primaryIntent ? cls.intent : null, 0,
        n.rawSpan, n.createdAt
      );
      tupleCount++;

      insNode.run(
        nodeId, tupleId, n.scope, n.kind, n.content, n.why,
        JSON.stringify(kws), 0.82, w, nodePen,
        n.visibility, n.rawSpan, n.createdAt
      );
      nodeCount++;
      noteCount++;

      const intentsToLink = new Set([primaryIntent]);
      if (cls.intent) intentsToLink.add(cls.intent);
      for (const iid of intentsToLink) {
        const coBoost = computeCoBoost(iid, kws);
        const ePen = edgeMarks.get(`${iid}::${nodeId}`) || 0;
        insEdge.run(iid, nodeId, Math.max(0.05, Number((w + ePen).toFixed(3))), coBoost, ePen, now);
        edgeCount++;
      }
    }

    const insStrat = graphDb.prepare(`
      INSERT OR REPLACE INTO abstract_strategies
      (strategy_id, intent_id, situation_pattern, action_pattern, expected_result, status, scene_count, evidence_tuple_ids_json, hit_count, fail_count, weight, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let activeStrategies = 0;
    let candidateStrategies = 0;
    for (const [bKey, b] of strategyBuckets.entries()) {
      const sc = b.scenes.size;
      const status = sc >= 2 ? 'active' : 'candidate';
      if (status === 'active') activeStrategies++; else candidateStrategies++;
      const weight = Number(Math.max(0.2, 1.0 + b.pos * 0.15 - b.neg * 0.25 + Math.min(0.6, sc * 0.1)).toFixed(3));
      const expected = b.pos > b.neg ? '正向反馈居多，可复用参考' : (b.neg > b.pos ? '曾触发负反馈，执行前需核实' : '中性参考');
      insStrat.run(
        hashId('S', bKey), b.intent, `场景(${sc}场): ${b.sampleO || b.intent}`,
        b.actionTag, expected, status, sc,
        JSON.stringify(b.tuples), b.pos, b.neg, weight, now
      );
    }

    const stats = {
      version: '2.0.0',
      builtAt: now,
      elapsedMs: Date.now() - t0,
      sourceEvents: events.length,
      tupleCount,
      nodeCount,
      edgeCount,
      noteCount,
      candCount,
      coGraphTerms: coGraph.size,
      feedbackFilledPass2,
      feedbackPos,
      feedbackNeg,
      feedbackImplicitRepeat,
      ambiguousCount,
      arbitrateQueueCount,
      activeStrategies,
      candidateStrategies,
      intentCount: CONTROLLED_INTENTS.length,
    };
    const insMeta = graphDb.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)');
    insMeta.run('stats', JSON.stringify(stats));
    insMeta.run('version', stats.version);

    graphDb.exec('COMMIT');
    memDb.close();
    graphDb.close();
    return stats;
  } catch (err) {
    try { graphDb.exec('ROLLBACK'); } catch { /* ignore */ }
    memDb.close();
    graphDb.close();
    throw err;
  }
}

/**
 * 边级或节点级负样本扣分：
 * - 指定 intentId 时仅扣该路由边 (intent_id, node_id) 的 edge_penalty，不连坐其他高层意图
 * - 不指定 intentId 时扣节点本体权重
 */
export function markBad(
  paths            ,
  nodeId        ,
  intentId = '',
  reason = 'manual_mark_bad',
  delta = -0.4,
)                          {
  const db = new SqliteDb(paths.graphDbPath);
  initGraphSchema(db);
  const now = Date.now();
  const cleanIntent = String(intentId || '').trim();

  if (cleanIntent) {
    const edge = db.prepare('SELECT weight, edge_penalty FROM routing_edges WHERE intent_id = ? AND node_id = ?').get(cleanIntent, nodeId);
    if (!edge) {
      db.close();
      return { ok: false, error: `未找到路由边 (${cleanIntent} -> ${nodeId})` };
    }
    const newPen = Number(((Number(edge.edge_penalty) || 0) + delta).toFixed(3));
    const newW = Math.max(0.05, Number(((Number(edge.weight) || 1.0) + delta).toFixed(3)));
    db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`${cleanIntent}::${nodeId}`, nodeId, cleanIntent, newPen, reason, now);
    db.prepare('UPDATE routing_edges SET weight = ?, edge_penalty = ?, updated_at = ? WHERE intent_id = ? AND node_id = ?')
      .run(newW, newPen, now, cleanIntent, nodeId);
    db.close();
    return { ok: true, scope: 'edge', intentId: cleanIntent, nodeId, newWeight: newW, newPenalty: newPen, reason };
  }

  const row = db.prepare('SELECT weight, neg_penalty FROM concrete_nodes WHERE node_id = ?').get(nodeId);
  if (!row) {
    db.close();
    return { ok: false, error: `未找到节点 ${nodeId}` };
  }
  const newPen = Number(((Number(row.neg_penalty) || 0) + delta).toFixed(3));
  const newW = Math.max(0.05, Number(((Number(row.weight) || 1.0) + delta).toFixed(3)));
  db.prepare('INSERT OR REPLACE INTO feedback_marks (mark_key, node_id, intent_id, delta, reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`node::${nodeId}`, nodeId, '', newPen, reason, now);
  db.prepare('UPDATE concrete_nodes SET weight = ?, neg_penalty = ? WHERE node_id = ?').run(newW, newPen, nodeId);
  db.prepare('UPDATE routing_edges SET weight = MAX(0.05, weight + ?), updated_at = ? WHERE node_id = ?').run(delta, now, nodeId);
  db.close();
  return { ok: true, scope: 'node', nodeId, newWeight: newW, newPenalty: newPen, reason };
}

export async function queryGraph(
  queryText        ,
  paths            ,
  scope = '',
  minConfidence = 0.4,
  maxChars = 460,
  isOwnerPrivate = false,
)           
               
                
                        
                     
                                        
                                          
                      
   {
  if (!(await fileExists(paths.graphDbPath))) {
    return { hit: false, route: 'no_db', intent: null, confidence: 0, notes: [], rawRefs: [], extraPrompt: '' };
  }
  const db = new SqliteDb(paths.graphDbPath, { readOnly: true });
  let coGraph = new Map                      ();
  if (await fileExists(paths.memoryDbPath)) {
    const memDb = new SqliteDb(paths.memoryDbPath, { readOnly: true });
    coGraph = loadCooccurrenceGraph(memDb);
    memDb.close();
  }

  const isPrivate = isOwnerPrivate === true && /^(?:qq:)?private:\d+$/i.test(String(scope || ''));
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

  const visClause = isPrivate ? '1=1' : "n.visibility = 'public'";
  let route = 'intent_edge';
  let candidates                                 = [];

  if (cls.intent && cls.confidence >= minConfidence) {
    candidates = db.prepare(`
      SELECT n.*, e.weight AS edge_weight, e.co_boost, e.edge_penalty
      FROM routing_edges e
      JOIN concrete_nodes n ON n.node_id = e.node_id
      WHERE e.intent_id = ? AND ${visClause} AND e.weight > 0.25 AND n.weight > 0.25
      ORDER BY (e.weight + e.co_boost) DESC
      LIMIT 160
    `).all(cls.intent);
  }

  if (!candidates.length || !cls.intent || cls.confidence < minConfidence) {
    route = cls.intent ? 'fallback_broad_no_edge' : 'fallback_broad';
    if (qTokens.length > 0) {
      candidates = db.prepare(`
        SELECT n.*, n.weight AS edge_weight, 0.0 AS co_boost, 0.0 AS edge_penalty
        FROM concrete_nodes n
        WHERE ${visClause} AND n.weight > 0.25
        ORDER BY n.weight DESC
        LIMIT 400
      `).all();
    }
  }

  const scored                                 = [];
  for (const row of candidates) {
    let kws           = [];
    try { kws = JSON.parse(String(row.keywords_json || '[]')); } catch { kws = []; }
    const hay = `${String(row.content || '')} ${String(row.why || '')}`.toLowerCase();
    let lexScore = 0;
    for (const [tok, tw] of expandedWeights.entries()) {
      if (kws.includes(tok) || hay.includes(tok)) lexScore += tw;
    }
    if (lexScore <= 0) continue;
    if (route.startsWith('fallback_broad') && lexScore < 0.8) continue;
    const noteBonus = row.kind === 'note' ? 1.25 : 1.0;
    const effWeight = Number(row.edge_weight ?? row.weight) || 1.0;
    const total = Number(((lexScore * 1.3 + (Number(row.co_boost) || 0) * 0.35) * effWeight * noteBonus).toFixed(3));
    if (total > 0.45) scored.push({ ...row, lexScore, total });
  }
  scored.sort((a, b) => Number(b.total) - Number(a.total));

  const notes                                 = [];
  const rawRefs                                 = [];
  const seen = new Set        ();
  for (const item of scored) {
    const key = String(item.content || '').slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    if ((item.kind === 'note' || item.kind === 'prescription') && notes.length < 2) notes.push(item);
    else if (rawRefs.length < 4) rawRefs.push(item);
    if (notes.length >= 2 && rawRefs.length >= 4) break;
  }

  let strategy                                     ;
  if (cls.intent) {
    strategy = db.prepare("SELECT * FROM abstract_strategies WHERE intent_id = ? AND status = 'active' ORDER BY weight DESC, scene_count DESC LIMIT 1").get(cls.intent);
  }
  db.close();

  const hit = Boolean(cls.intent || notes.length > 0 || rawRefs.length > 0);
  if (!hit) return { hit: false, route, intent: null, confidence: 0, notes: [], rawRefs: [], extraPrompt: '' };

  const lines           = [];
  const intentLabel = cls.intent || '泛化兜底';
  const stratPart = strategy ? ` | 策略参考:${String(strategy.action_pattern)}(${String(strategy.scene_count)}场)` : '';
  const ironyPart = cls.ironyCue ? ' | 语用:含调侃反讽' : '';
  lines.push(`[智慧图谱决策卡] 意图:${intentLabel}(${cls.confidence || 0}/${route})${stratPart}${ironyPart}`);
  for (const n of notes.slice(0, 2)) {
    const tag = n.kind === 'prescription' ? '处方' : '笔记';
    lines.push(`- [${tag}#${String(n.tuple_id)}] ${String(n.content).slice(0, 110)}`);
  }
  if (rawRefs.length > 0) {
    lines.push(`- [原话索引] ${rawRefs.map(r => String(r.tuple_id)).join(',')}（按需回溯账本）`);
  }

  let extraPrompt = lines.join('\n');
  if (extraPrompt.length > maxChars) extraPrompt = extraPrompt.slice(0, maxChars - 1) + '…';
  return { hit: true, route, intent: cls.intent, confidence: cls.confidence, notes, rawRefs, extraPrompt };
}

async function getStats(paths            )                                          {
  if (!(await fileExists(paths.graphDbPath))) return null;
  const db = new SqliteDb(paths.graphDbPath, { readOnly: true });
  const row = db.prepare("SELECT v FROM meta WHERE k = 'stats'").get();
  const topStrategies = db.prepare("SELECT intent_id, action_pattern, scene_count, hit_count, fail_count, weight FROM abstract_strategies WHERE status = 'active' ORDER BY weight DESC LIMIT 6").all();
  db.close();
  return { ...(row ? JSON.parse(String(row.v)) : {}), topStrategies };
}

export default {
  id: 'wisdom-graph',
  name: '知识智慧图谱',
  description: '面向 Agent 的三层情景-策略记忆路由插件：22 项受控意图、共现词图配平、边级负反馈与反讽三态闭环、日记世界书幂等入图，唤醒前零 Token 轻量注入决策卡。',
  version: '2.0.0',
  module: 'daily',
  capabilities: ['filesystem'],
  menuGroup: '长期记忆',
  menuAliases: ['图谱', '记忆图谱', '智慧图谱'],
  menuCommands: [
    { command: '/图谱状态', description: '查看图谱统计与转正策略' },
    { command: '/图谱查询', description: '查询图谱并预览决策卡' },
    { command: '/图谱重建', description: '幂等重建图谱（仅主人）' },
    { command: '/图谱扣分', description: '写入边级或节点级负样本（仅主人）' },
  ],
  settings: [
    { key: 'injectEnabled', label: '启用唤醒前决策卡注入', type: 'boolean', default: true },
    { key: 'minConfidence', label: '最低意图触发置信度', type: 'number', default: 0.4 },
    { key: 'roleFile', label: '角色卡文件名', type: 'text', default: '基米奈.md' },
    { key: 'dataDir', label: '数据根目录（留空自动定位）', type: 'text', default: '' },
  ],
  commands: {
    '/图谱状态': async ({ config }                ) => {
      const st = await getStats(resolvePaths(config));
      if (!st) return { handled: true, reply: '图谱尚未构建，请发送 /图谱重建 或在控制台点击重建图谱。' };
      const top = (Array.isArray(st.topStrategies) ? st.topStrategies : [])
        .slice(0, 4)
        .map((s                         ) => `· ${String(s.intent_id)} -> ${String(s.action_pattern)} (${String(s.scene_count)}场, w=${String(s.weight)})`)
        .join('\n');
      return {
        handled: true,
        reply: [
          `[知识智慧图谱 v${String(st.version || '2.0.0')}]`,
          `元组: ${String(st.tupleCount)} | 具体节点: ${String(st.nodeCount)} | 路由边: ${String(st.edgeCount)}`,
          `笔记入图: ${String(st.noteCount)} | 候选簇: ${String(st.candCount)} | 共现词表: ${String(st.coGraphTerms)}`,
          `二刷反馈 r: ${String(st.feedbackFilledPass2)} (+${String(st.feedbackPos)} / -${String(st.feedbackNeg)}, 隐式重问 ${String(st.feedbackImplicitRepeat || 0)}) | 模糊待审: ${String(st.ambiguousCount || 0)}`,
          `策略层: 转正 ${String(st.activeStrategies)} / 候选 ${String(st.candidateStrategies)}`,
          top ? `高频策略:\n${top}` : '',
        ].filter(Boolean).join('\n'),
      };
    },
    '/图谱查询': async ({ args, sessionKey, config, isOwner }                ) => {
      const q = String(args || '').trim();
      if (!q) return { handled: true, reply: '用法：/图谱查询 <问题或关键词>' };
      const res = await queryGraph(q, resolvePaths(config), sessionKey || '', Number(config.minConfidence) || 0.4, 460, isOwner === true);
      if (!res.hit) return { handled: true, reply: `未命中图谱节点（route=${res.route}）` };
      return { handled: true, reply: res.extraPrompt };
    },
    '/图谱重建': async (ctx                                        ) => {
      if (ctx.isOwner !== true) return { handled: true, reply: '仅主人可触发全量图谱重建。' };
      const st = await rebuildGraph(resolvePaths(ctx.config));
      return {
        handled: true,
        reply: `图谱重建完成 (${String(st.elapsedMs)}ms)：元组 ${String(st.tupleCount)} / 节点 ${String(st.nodeCount)} / 边 ${String(st.edgeCount)} / 笔记 ${String(st.noteCount)} / 二刷反馈 ${String(st.feedbackFilledPass2)} / 模糊待审 ${String(st.ambiguousCount)} / 转正策略 ${String(st.activeStrategies)}`,
      };
    },
    '/图谱扣分': async (ctx                                        ) => {
      if (ctx.isOwner !== true) return { handled: true, reply: '仅主人可标记负样本。' };
      const parts = String(ctx.args || '').trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return { handled: true, reply: '用法：/图谱扣分 <node_id> [意图名] [原因]' };
      const nodeId = parts[0];
      const maybeIntent = parts[1] && CONTROLLED_INTENTS.some(i => i.intentId === parts[1]) ? parts[1] : '';
      const reason = (maybeIntent ? parts.slice(2) : parts.slice(1)).join(' ') || 'owner_mark_bad';
      const res = markBad(resolvePaths(ctx.config), nodeId, maybeIntent, reason, -0.4);
      return {
        handled: true,
        reply: res.ok
          ? `已写入${res.scope === 'edge' ? `边级(${String(res.intentId)})` : '节点级'}扣分 ${nodeId} (-0.4)，当前权重=${String(res.newWeight)}`
          : String(res.error || '扣分失败'),
      };
    },
  },
  hooks: {
    onBeforeWake: async ({ sessionKey, recentUserText, config, isOwnerSession }      ) => {
      if (config?.injectEnabled === false) return {};
      const q = String(recentUserText || '').trim();
      if (!q || q.length < 2) return {};
      try {
        const res = await queryGraph(q, resolvePaths(config), sessionKey || '', Number(config?.minConfidence) || 0.4, 460, isOwnerSession === true);
        if (!res.hit || !res.extraPrompt) return {};
        return { extraPrompt: res.extraPrompt };
      } catch {
        return {};
      }
    },
  },
  actions: {
    rebuild: {
      label: '重建图谱（一刷+入图+共现+二刷反馈）',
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
  },
  setupGuide: async ({ config }                                                                 ) => {
    const p = resolvePaths(config);
    const hasMem = await fileExists(p.memoryDbPath);
    const hasGraph = await fileExists(p.graphDbPath);
    return {
      title: '知识智慧图谱 v2.0.0 使用速查',
      summary: '基于本地账本与共现词图构建的 0-Token 情景策略路由引擎，含边级负反馈、反讽三态队列与 2 分钟重问隐式负反馈。',
      checks: [
        { id: 'mem-db', label: '原始账本 memory-v2.sqlite', status: hasMem ? 'ok' : 'missing', detail: hasMem ? '已检测到账本数据库' : '未检测到账本数据库' },
        { id: 'graph-db', label: '图谱索引 wisdom-graph.sqlite', status: hasGraph ? 'ok' : 'warn', detail: hasGraph ? '图谱索引已就绪' : '请点击重建图谱初始化', actionId: 'rebuild', actionLabel: '立即重建' },
      ],
      steps: [
        { title: '重建或刷新图谱', detail: '点击「重建图谱」或在群内发送 /图谱重建，将最新聊天与日记同步入图。', actionId: 'rebuild', actionLabel: '重建图谱' },
        { title: '边级精准扣分', detail: '使用 /图谱扣分 <node_id> <意图名> [原因] 仅对单条路由边降权，不连坐其他高层意图。' },
      ],
    };
  },
}                 ;
