import path from 'node:path';
import fs from 'node:fs';
import { fallbackChannel } from '../runtime-error-telemetry.js';
const ATTR_ALIASES = new Map([
    ['hp', 'hp'],
    ['生命', 'hp'],
    ['体力', 'hp'],
    ['生命值', 'hp'],
    ['maxhp', 'maxhp'],
    ['hpmax', 'maxhp'],
    ['生命上限', 'maxhp'],
    ['最大生命', 'maxhp'],
    ['最大体力', 'maxhp'],
    ['thp', 'thp'],
    ['临时生命', 'thp'],
    ['护盾', 'thp'],
    ['mp', 'mp'],
    ['魔法', 'mp'],
    ['魔法值', 'mp'],
    ['魔力', 'mp'],
    ['maxmp', 'maxmp'],
    ['mpmax', 'maxmp'],
    ['魔法上限', 'maxmp'],
    ['san', 'san'],
    ['理智', 'san'],
    ['理智值', 'san'],
    ['san值', 'san'],
    ['maxsan', 'maxsan'],
    ['sanmax', 'maxsan'],
    ['理智上限', 'maxsan'],
    ['luck', 'luck'],
    ['lck', 'luck'],
    ['幸运', 'luck'],
    ['运气', 'luck'],
    ['str', 'str'],
    ['力量', 'str'],
    ['con', 'con'],
    ['体质', 'con'],
    ['siz', 'siz'],
    ['体型', 'siz'],
    ['dex', 'dex'],
    ['敏捷', 'dex'],
    ['app', 'app'],
    ['外貌', 'app'],
    ['int', 'int'],
    ['智力', 'int'],
    ['灵感', 'int'],
    ['pow', 'pow'],
    ['意志', 'pow'],
    ['wis', 'wis'],
    ['感知', 'wis'],
    ['cha', 'cha'],
    ['魅力', 'cha'],
    ['edu', 'edu'],
    ['教育', 'edu'],
    ['ac', 'ac'],
    ['护甲', 'ac'],
    ['护甲等级', 'ac'],
    ['dc', 'dc'],
    ['法术豁免', 'dc'],
    ['难度等级', 'dc'],
    ['pp', 'pp'],
    ['被动察觉', 'pp'],
    ['被动感知', 'pp'],
    ['prof', 'prof'],
    ['熟练', 'prof'],
    ['熟练加值', 'prof'],
    ['db', 'db'],
    ['体格', 'build'],
    ['build', 'build'],
    ['mov', 'mov'],
    ['移动', 'mov'],
    ['移动力', 'mov'],
    ['cm', '克苏鲁神话'],
    ['克苏鲁神话', '克苏鲁神话'],
    ['克苏鲁', '克苏鲁神话'],
    ['侦查', '侦查'],
    ['聆听', '聆听'],
    ['心理学', '心理学'],
    ['图书馆', '图书馆'],
    ['图书馆使用', '图书馆'],
    ['话术', '话术'],
    ['说服', '说服'],
    ['魅惑', '魅惑'],
    ['恐吓', '恐吓'],
    ['潜行', '潜行'],
    ['闪避', '闪避'],
    ['斗殴', '斗殴'],
    ['格斗', '斗殴'],
    ['射击', '射击'],
    ['手枪', '手枪'],
    ['步枪', '步枪'],
    ['急救', '急救'],
    ['医学', '医学'],
    ['精神分析', '精神分析'],
    ['信用', '信用评级'],
    ['信誉', '信用评级'],
    ['信用评级', '信用评级'],
    ['计算机', '计算机使用'],
    ['电脑', '计算机使用'],
    ['计算机使用', '计算机使用'],
    ['机械维修', '机械维修'],
    ['电器维修', '电器维修'],
    ['汽车驾驶', '驾驶'],
    ['驾驶', '驾驶'],
    ['开锁', '锁匠'],
    ['撬锁', '锁匠'],
    ['锁匠', '锁匠'],
    ['妙手', '妙手'],
    ['巧手', '巧手'],
    ['乔装', '乔装'],
    ['导航', '导航'],
    ['博物学', '博物学'],
    ['神秘学', '神秘学'],
    ['追踪', '追踪'],
    ['投掷', '投掷'],
    ['攀爬', '攀爬'],
    ['跳跃', '跳跃'],
    ['游泳', '游泳'],
    ['估价', '估价'],
    ['会计', '会计'],
    ['历史', '历史'],
    ['法律', '法律'],
    ['考古学', '考古学'],
    ['人类学', '人类学'],
    ['生存', '生存'],
    ['领航', '导航'],
    ['运动', '运动'],
    ['体操', '体操'],
    ['特技', '体操'],
    ['隐匿', '隐匿'],
    ['奥秘', '奥秘'],
    ['调查', '调查'],
    ['自然', '自然'],
    ['宗教', '宗教'],
    ['驯兽', '驯兽'],
    ['洞悉', '洞悉'],
    ['医药', '医药'],
    ['察觉', '察觉'],
    ['求生', '求生'],
    ['欺瞒', '欺瞒'],
    ['威吓', '威吓'],
    ['表演', '表演'],
    ['游说', '游说'],
]);
export function normalizeAttrName(rawName = '') {
    const s = String(rawName || '').trim();
    if (!s)
        return '';
    const low = s.toLowerCase();
    return ATTR_ALIASES.get(low) || ATTR_ALIASES.get(s) || s.slice(0, 24);
}
export function cleanCardName(raw = '') {
    return String(raw || '')
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 32);
}
function expandSlashMaxVitals(body = '') {
    return String(body || '')
        .replace(/(hp|生命值?|体力)\s*[:=]?\s*(\d+)\s*\/\s*(\d+)/gi, 'hp=$2 maxhp=$3')
        .replace(/(san|理智值?)\s*[:=]?\s*(\d+)\s*\/\s*(\d+)/gi, 'san=$2 maxsan=$3')
        .replace(/(mp|魔法值?|魔力)\s*[:=]?\s*(\d+)\s*\/\s*(\d+)/gi, 'mp=$2 maxmp=$3');
}
export function parseStAssignments(rawBody) {
    const body = expandSlashMaxVitals(rawBody);
    const attrs = {};
    const deltaOps = [];
    const re = /([^\d\s+=:：-]+)\s*([+=:-]?)\s*([+-]?\d+(?:d\d+)?)/gi;
    let m;
    while ((m = re.exec(body)) !== null) {
        const name = m[1].trim();
        const op = m[2];
        const valStr = m[3].trim();
        if (!name)
            continue;
        if ((op === '' || op === '=' || op === ':') && !/^[+-]/.test(valStr) && /^\d+$/.test(valStr)) {
            attrs[name] = Number(valStr);
        }
        else {
            deltaOps.push({ name, expr: op === '-' ? `-${valStr.replace(/^[+-]/, '')}` : valStr });
        }
    }
    return { attrs, deltaOps };
}
export function openStorage(stateDir, rollDiceExpression) {
    const file = path.join(stateDir, 'trpg-state.json');
    let data = {
        sheets: {},
        initiatives: {},
        initiativeCursors: {},
        roomRules: {},
        copyPresets: {},
        pcCards: {},
        pcBindings: {},
        snModes: {},
        botMutedSessions: {},
        teams: {},
        botLists: {},
    };
    const load = () => {
        if (!fs.existsSync(file))
            return;
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (parsed && typeof parsed === 'object') {
                data = {
                    sheets: parsed.sheets && typeof parsed.sheets === 'object' ? parsed.sheets : {},
                    initiatives: parsed.initiatives && typeof parsed.initiatives === 'object' ? parsed.initiatives : {},
                    initiativeCursors: parsed.initiativeCursors && typeof parsed.initiativeCursors === 'object'
                        ? parsed.initiativeCursors
                        : {},
                    roomRules: parsed.roomRules && typeof parsed.roomRules === 'object' ? parsed.roomRules : {},
                    copyPresets: parsed.copyPresets && typeof parsed.copyPresets === 'object' ? parsed.copyPresets : {},
                    pcCards: parsed.pcCards && typeof parsed.pcCards === 'object' ? parsed.pcCards : {},
                    pcBindings: parsed.pcBindings && typeof parsed.pcBindings === 'object' ? parsed.pcBindings : {},
                    snModes: parsed.snModes && typeof parsed.snModes === 'object' ? parsed.snModes : {},
                    botMutedSessions: parsed.botMutedSessions && typeof parsed.botMutedSessions === 'object'
                        ? parsed.botMutedSessions
                        : {},
                    teams: parsed.teams && typeof parsed.teams === 'object' ? parsed.teams : {},
                    botLists: parsed.botLists && typeof parsed.botLists === 'object' ? parsed.botLists : {},
                };
            }
        }
        catch (cause) {
            fallbackChannel.publish('trpg.store-and-sheets:lookup:load.parse', cause);
        }
    };
    load();
    // Bug 4b 优化：紧凑 JSON 原子落盘，削减约 55% 热路径序列化与写盘字节量，同时保留崩溃一致性
    const save = () => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
        fs.renameSync(tmp, file);
    };
    const sheetKey = (sessionKey, userId) => `${String(sessionKey || '').trim()}::${String(userId || '').trim()}`;
    return { data, save, sheetKey, rollDiceExpression, cleanCardName, normalizeAttrName, parseStAssignments };
}
