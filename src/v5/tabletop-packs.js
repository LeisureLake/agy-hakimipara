import path from 'node:path';
import { createHash } from 'node:crypto';
import yaml from 'js-yaml';
export const MAX_PACK_BYTES = 512 * 1024;
export const SAFE_PACK_EXTS = new Set(['.json', '.yaml', '.yml']);
export function sanitizePackFileName(rawName = '') {
    const base = path.basename(String(rawName || '').trim());
    const ext = path.extname(base).toLowerCase();
    if (!SAFE_PACK_EXTS.has(ext)) {
        throw new Error('题包文件仅支持 .json / .yaml / .yml 格式');
    }
    const stem = base
        .slice(0, base.length - ext.length)
        .replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/g, '_')
        .slice(0, 48);
    if (!stem)
        throw new Error('题包文件名无效');
    return `${stem}${ext}`;
}
function collectSoupHints(rawHints) {
    const hints = [];
    for (const raw of rawHints) {
        const hint = String(raw || '').trim().slice(0, 200);
        if (hint)
            hints.push(hint);
        if (hints.length === 5)
            break;
    }
    return hints;
}
function normalizeCustomSoupItem(item, fallbackPrefix = 'custom_soup', idx = 0) {
    if (!item || typeof item !== 'object')
        return null;
    const title = String(item.title || item.name || item.标题 || '')
        .trim()
        .slice(0, 48);
    const surface = String(item.surface || item.question || item.汤面 || '')
        .trim()
        .slice(0, 600);
    const bottom = String(item.bottom || item.answer || item.truth || item.汤底 || '')
        .trim()
        .slice(0, 800);
    if (!title || !surface || !bottom)
        return null;
    const category = String(item.category || item.分类 || '自定义')
        .trim()
        .slice(0, 20) || '自定义';
    const difficulty = String(item.difficulty || item.难度 || '进阶')
        .trim()
        .slice(0, 12) || '进阶';
    const hintsInput = item.hints || item.线索 || item.提示;
    const rawHints = Array.isArray(hintsInput) ? hintsInput : [];
    const hints = collectSoupHints(rawHints);
    const toStrArr = (v) => Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : [];
    const rawAns = item.answerKeywords || item.keyGroups || item.破案关键词 || [];
    const answerKeywords = Array.isArray(rawAns)
        ? rawAns
            .map((g) => Array.isArray(g) ? toStrArr(g) : typeof g === 'string' && g.trim() ? [g.trim()] : [])
            .filter((g) => g.length > 0)
        : [];
    const idSeed = String(item.id || `${fallbackPrefix}_${idx}_${title}`);
    const id = `pack_${createHash('sha256').update(idSeed).digest('hex').slice(0, 12)}`;
    return {
        id,
        title,
        category,
        difficulty,
        surface,
        bottom,
        hints,
        yesKeywords: toStrArr(item.yesKeywords || item.是关键词),
        noKeywords: toStrArr(item.noKeywords || item.否关键词),
        answerKeywords,
        custom: true,
    };
}
function normalizeCustomPairItem(item, fallbackPrefix = 'custom_uc', idx = 0) {
    if (Array.isArray(item) && item.length >= 2) {
        const c = String(item[0] || '')
            .trim()
            .slice(0, 24);
        const u = String(item[1] || '')
            .trim()
            .slice(0, 24);
        if (!c || !u || c === u)
            return null;
        const cat = item[2] ? String(item[2]).trim().slice(0, 20) : '自定义';
        const id = `uc_${createHash('sha256').update(`${fallbackPrefix}_${idx}_${c}_${u}`).digest('hex').slice(0, 12)}`;
        return { id, category: cat || '自定义', civilian: c, undercover: u, custom: true };
    }
    if (!item || typeof item !== 'object')
        return null;
    const civilian = String(item.civilian || item.wordA || item.平民词 || item.平民 || '')
        .trim()
        .slice(0, 24);
    const undercover = String(item.undercover || item.wordB || item.卧底词 || item.卧底 || '')
        .trim()
        .slice(0, 24);
    if (!civilian || !undercover || civilian === undercover)
        return null;
    const category = String(item.category || item.分类 || '自定义')
        .trim()
        .slice(0, 20) || '自定义';
    const id = `uc_${createHash('sha256').update(`${fallbackPrefix}_${idx}_${civilian}_${undercover}`).digest('hex').slice(0, 12)}`;
    return { id, category, civilian, undercover, custom: true };
}
export function parseTabletopPackDocument(rawContent, fileName = 'pack.json') {
    const str = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent);
    if (Buffer.byteLength(str, 'utf8') > MAX_PACK_BYTES) {
        throw new Error('题包体积不能超过 512 KB');
    }
    const ext = path.extname(fileName).toLowerCase();
    let doc;
    if (ext === '.yaml' || ext === '.yml') {
        doc = yaml.load(str, { schema: yaml.JSON_SCHEMA });
    }
    else {
        try {
            doc = JSON.parse(str);
        }
        catch {
            doc = yaml.load(str, { schema: yaml.JSON_SCHEMA });
        }
    }
    if (!doc || typeof doc !== 'object') {
        throw new Error('题包内容必须是有效的 JSON 或 YAML 对象');
    }
    const stem = path.basename(fileName, path.extname(fileName));
    const title = String(doc.title || doc.name || doc.题包名 || stem)
        .trim()
        .slice(0, 48) || stem;
    const rawSoups = Array.isArray(doc) ? doc : doc.soups || doc.turtleSoups || doc.海龟汤 || [];
    const rawPairs = Array.isArray(doc)
        ? []
        : doc.undercover || doc.wordPairs || doc.undercoverPairs || doc.谁是卧底 || [];
    const soups = (Array.isArray(rawSoups) ? rawSoups : [])
        .map((it, i) => normalizeCustomSoupItem(it, stem, i))
        .filter((item) => item !== null);
    const pairs = (Array.isArray(rawPairs) ? rawPairs : [])
        .map((it, i) => normalizeCustomPairItem(it, stem, i))
        .filter((item) => item !== null);
    if (soups.length === 0 && pairs.length === 0) {
        throw new Error('题包中未解析到有效的海龟汤题目（soups）或谁是卧底词对（undercover）');
    }
    return { title, soups, pairs };
}
