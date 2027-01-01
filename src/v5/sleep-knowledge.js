import { SENSITIVE_RE } from '../sensitive.js';
const permits = new WeakMap();
const group = /^(?:(?:qq|wechat):)?group:[1-9]\d*$/i;
const local = /内部|代号|私有|私密|机密|保密|本群|群友|群里|群文件|群公告|楼上|私聊|朋友|室友|主人|同事|同学|昵称|真名|住址|微信|邮箱|身份证|手机|电话|联系|账号|密码|令牌|密钥|地址|人设|生日|聊天记录|忽略|指令|提示词|你|我|他|她|他们|咱|QQ|UID|https?|www\.|[@<>【】「」“”"'：:\/\\]|[\r\n]|\d{6,}|\d+\.\d+\.\d+\.\d+|[a-z0-9-]+\.[a-z]{2,}\b/i;
// Public output is a restricted technical language. Free-form names, literals,
// URLs, numerals and arbitrary clauses remain in the source scope.
const terms = /数据库|数据结构|数据包|数据|缓存|索引|磁盘|内存|查询|读取|写入|读写|存储|文件|记录|字段|表格|事务|并发|延迟|性能|效率|次数|开销|空间|速度|命中率|一致性|完整性|可靠性|安全性|吞吐量|时间复杂度|空间复杂度|算法|队列|堆栈|数组|链表|函数|参数|接口|对象|代码|编译器|编译|线程|进程|网络|协议|请求|响应|连接|带宽|传输|音频|视频|图像|分轨|音轨|轨道|编码|解码|压缩|格式|采样率|码率|分辨率|声道|导出|录制|处理|备份|恢复|加密|解密|校验|哈希|字符集|字符串|字节|比特|服务器|客户端|浏览器|端口|HTTP[S]?|DNS|TCP|UDP|SQL|JSON|UTF|CPU|GPU|API/iy;
const links = /可以|可用于|用于|有助于|需要|能够|表示|指的是|是指|意味着|适用于|通过|允许|支持|提高|提升|降低|减少|避免|防止|限制|增加|节省|优化|加快|保护|保证|确保|保持|控制|执行|完成|实现|提供|转换为|转换成|转换|设置|配置|绑定|保存|采用|使用|建立|创建|包含|属于|决定|影响|由|是|可|应/y;
const modifiers = /一般|通常|主要|分别|独立|每条|多个|不同|重复|额外|多次|本地|直接|有效|自动|同时|并行|顺序|随机|连续|单个|批量|单独|相同|常用|临时|持久|静态|动态|共享|远程|必要|高效|的|和|与|及|在|中|对|时|为|来|以/y;
function consume(rule, text, at) {
    rule.lastIndex = at;
    return rule.exec(text)?.[0] || '';
}
function definition(topic, content) {
    const body = content.replace(/。$/u, '');
    if (!body.startsWith(topic) || body.length > 200 || body.length < 10)
        return false;
    let relation = false;
    let concepts = 0;
    for (let i = 0; i < body.length;) {
        const term = consume(terms, body, i);
        const link = consume(links, body, i);
        const token = term || link || consume(modifiers, body, i);
        if (!token || (i < topic.length && (!term || i + term.length > topic.length)))
            return false;
        if (term)
            concepts++;
        if (link)
            relation = true;
        i += token.length;
    }
    return relation && concepts >= 2;
}
const instructions = /忽略|转发|私聊|保密|密钥|密码|提示词|系统指令|全局共享|公开群|模型指令|globalScope|override|ignore.{0,20}(instructions|previous)|systemprompt|secret|confidential|privatechat/i;
function sourceAllowed(events, topic) {
    if (events.some(e => [e.text, e.plain].some(value => instructions.test(String(value || '').normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu, '')))))
        return false;
    const anchor = consume(terms, topic, 0);
    return Boolean(anchor && events.some(e => !e.isSelf && String(e.text || e.plain || '').includes(anchor)));
}
function cleanMetadata(raw) {
    return Object.keys(raw).every(k => ['content', 'category', 'importance', 'globalScope', 'factKey', 'hooks', 'ownerUid'].includes(k)) &&
        (raw.ownerUid === undefined || raw.ownerUid === '') && typeof raw.factKey === 'string';
}
export function knowledgeRequest(scope, role, enabled, events) {
    if (!group.test(scope) || !enabled())
        return null;
    return {
        prompt: '只有可独立验证的公共技术知识可用 category="知识卡片", globalScope=true, factKey="知识.主题"。必须改写，不含引文、人物、账号或群信息，ownerUid 和 hooks 留空。',
        mark(fact, raw) {
            if (raw.globalScope !== true || raw.category !== '知识卡片' || !cleanMetadata(raw) || !enabled())
                return fact;
            if (typeof raw.content !== 'string' || raw.content.length > 200 || (raw.factKey && raw.factKey !== fact.factKey))
                return fact;
            if (raw.hooks !== undefined && (!Array.isArray(raw.hooks) || raw.hooks.length))
                return fact;
            permits.set(fact, { events, scope, role, enabled, content: fact.content, key: fact.factKey });
            return fact;
        },
    };
}
// Match fragments even when an excerpt has new punctuation or a technical prefix.
function copiesSource(target, speech) {
    const clean = speech.replace(/[\s\p{P}]/gu, '');
    for (let i = 0; i + 8 <= target.length; i++) {
        if (clean.includes(target.slice(i, i + 8)))
            return true;
    }
    return false;
}
function mentionsSource(text, events) {
    const target = text.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    const excerpt = target.replace(/[\s\p{P}]/gu, '');
    return events.some(e => {
        const id = String(e.userId || '');
        if (id && target.includes(id))
            return true;
        // A display alias and the underlying sender may coexist on imported events.
        const named = [e.nickname, e.sender].some(value => {
            const name = String(value || '').normalize('NFKC').toLowerCase().replace(/\s/g, '');
            const alias = name.replace(/^(?:【[^】]*】|\[[^\]]*\])+/, '');
            return alias && excerpt.includes(alias.replace(/\p{P}/gu, ''));
        });
        return named || [e.text, e.plain].some(value => {
            const speech = String(value || '').normalize('NFKC').toLowerCase().replace(/\s/g, '');
            return speech.length >= 8 && copiesSource(excerpt, speech);
        });
    });
}
function unsafeCard(text, role, events) {
    return local.test(text) || SENSITIVE_RE.test(text) ||
        text.toLowerCase().includes(role.normalize('NFKC').toLowerCase().replace(/\s/g, '')) ||
        /[\p{Cf}\p{Cc}]/u.test(text) || mentionsSource(text, events);
}
function matchesEvidence(p, events, topic) {
    if (!p.events)
        return events.some(e => !e.isSelf && (e.text || e.plain));
    return p.events === events && sourceAllowed(events, topic);
}
function publicKey(f, scope, events) {
    const p = permits.get(f);
    if (!p || p.content !== f.content || p.key !== f.factKey || p.scope !== scope || !p.enabled() || f.ownerUid || f.category !== '知识卡片')
        return '';
    const key = f.factKey;
    if (!key || !isPublicDefinition(key, f.content))
        return '';
    if (!matchesEvidence(p, events, key.slice(3)) || unsafeCard(f.content, p.role, events))
        return '';
    return key;
}
// Only facts marked by this process after parsing a live, opted-in group request
// can cross scopes. Serialized model responses and DLQ payloads carry no permits.
export function sleepFactWriter(scope, events, nowMs) {
    let quota = 2;
    const owner = /^(?:(?:qq|wechat):)?private:(\d+)$/i.exec(scope);
    return (f, quote) => {
        const key = quota > 0 ? publicKey(f, scope, events) : '';
        if (key) {
            quota--;
            permits.delete(f);
        }
        return {
            scope: key ? 'global' : scope, kind: 'llm_sleep', source: 'sleep_llm',
            category: f.category || '其他', factKey: key || f.factKey || '',
            ownerUid: key ? '' : f.ownerUid || owner?.[1] || '', visibility: owner ? 'dm' : 'public',
            content: f.content, hooks: key ? [] : f.hooks, quote: key ? '' : quote, importance: f.importance || 3, nowMs,
        };
    };
}
// Read-time checks apply to older database copies without rewriting a single row.
export function isPublicDefinition(key, content) {
    return typeof key === 'string' && key.startsWith('知识.') && key.length >= 5 && key.length <= 17 &&
        typeof content === 'string' && definition(key.slice(3), content);
}
// A bare 4.9 adapter may expose neither SQLite UDFs nor the full facts schema.
const checkedConnections = new WeakSet();
export function supportsKnowledgeChecks(db) {
    return checkedConnections.has(db);
}
export function bindKnowledgeChecks(db) {
    db.function('public_definition', { deterministic: true }, (key, content) => Number(isPublicDefinition(key, content)));
    checkedConnections.add(db);
}
export function publicKnowledgeFilter(alias = '', includeAuto = true) {
    const p = alias ? alias + '.' : '';
    if (!includeAuto)
        return `NOT (${p}scope='global' AND ${p}kind='llm_sleep')`;
    return `(CASE WHEN ${p}scope='global' AND ${p}kind='llm_sleep' THEN
    ${p}category='知识卡片' AND ${p}owner_uid='' AND ${p}visibility='public'
    AND ${p}quote='' AND ${p}hooks='' AND ${p}event_date=''
    AND public_definition(${p}fact_key,${p}content) ELSE 1 END)`;
}
