/**
 * 人格卡片与沙箱预设提示词文件管理器 (src/bridge/role-preset-files.js)
 *
 * 从 src/bridge.js 渐进剥离的高内聚文件读写层：
 * - roles/<name>.md 列举、摘要统计、模式标记告警、Windows 保留名校验与原子写入
 * - cat-workspace/AGENTS.md 沙箱协议读取、历史备份轮转与安全边界体检
 */
import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { maxRoleFileBytes, roleFileStem, extractRoleMetadata, GEN1_ROLE_LINE_RE, parseRoleFrontmatter, parseRoleSections, roleCharStats } from '../role-card.js';
export const ROLE_NAME_MAX = 40;
export const ROLE_CONTENT_MAX_BYTES = maxRoleFileBytes;
export const ROLE_INJECT_MAX_CHARS_DEFAULT = 8000;
export const PRESET_NAMES = Object.freeze({ v1: 'qq-chat', v2: 'qq-chat-v2' });
const PRESET_BACKUP_KEEP = 10;
const ROLE_RESERVED_NAMES = new Set(['README']);
const WINDOWS_RESERVED_NAMES = new Set([
    'CON',
    'PRN',
    'AUX',
    'NUL',
    ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
    ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);
export function applyRoleInjectLimit(value) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return ROLE_INJECT_MAX_CHARS_DEFAULT;
    return Math.min(20000, Math.max(1000, Math.round(n)));
}
export function firstMeaningfulLine(content) {
    const { meta, body, hasFrontmatter } = parseRoleFrontmatter(String(content ?? ''));
    if (hasFrontmatter && typeof meta?.tagline === 'string' && meta.tagline.trim()) {
        return meta.tagline.trim().slice(0, 80);
    }
    for (const line of String(body ?? '').split('\n')) {
        const t = line
            .replace(/^#+\s*/, '')
            .replace(/^[-*>]+\s*/, '')
            .trim();
        if (t && t !== '---')
            return t.slice(0, 80);
    }
    return '';
}
function setupRoleFiles({ rootDir, codeRoot, stateDir, atomicWriteText, sanitizeRoleName, getRoleInjectMaxChars = () => ROLE_INJECT_MAX_CHARS_DEFAULT, }) {
    const ROLES_DIR = path.join(rootDir, 'roles');
    const PRESET_BACKUP_DIR = path.join(stateDir, 'preset-backups');
    const ROLE_PRESET_STAT_TTL_MS = 1500;
    const roleFileHotCache = new Map(); // filePath -> { content, mtimeMs, size, checkedAt }
    const presetCache = { entry: null }; // { filePath, content, mtimeMs, size, checkedAt }
    function invalidateRolePresetCache(roleName = '') {
        if (roleName) {
            roleFileHotCache.delete(path.join(ROLES_DIR, `${roleName}.md`));
        }
        else {
            roleFileHotCache.clear();
        }
        presetCache.entry = null;
    }
    return {
        ROLES_DIR,
        getRoleInjectMaxChars,
        stateDir,
        sanitizeRoleName,
        roleFileHotCache,
        ROLE_PRESET_STAT_TTL_MS,
        atomicWriteText,
        rootDir,
        presetCache,
        codeRoot,
        PRESET_BACKUP_DIR,
        invalidateRolePresetCache,
    };
}
function createRoleCatalog({ ROLES_DIR, getRoleInjectMaxChars, stateDir, }) {
    function roleNames(files) {
        return files
            .filter(f => f.endsWith('.md') && f !== 'README.md')
            .map(f => f.slice(0, -3))
            .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    }
    function listRoles() {
        try {
            return fs
                .readdirSync(ROLES_DIR)
                .filter((f) => f.endsWith('.md') && f !== 'README.md')
                .map((f) => f.slice(0, -3))
                .sort((a, b) => a.localeCompare(b, 'zh-CN'));
        }
        catch {
            return [];
        }
    }
    function roleFilePath(name) {
        return path.join(ROLES_DIR, `${name}.md`);
    }
    function roleWarnings(content, mode = 'v2') {
        const text = String(content ?? '');
        const warnings = [];
        const stats = roleCharStats(text);
        const maxChars = getRoleInjectMaxChars();
        const injected = mode === 'v1' ? stats.v1 : stats.v2;
        if (injected > maxChars) {
            warnings.push(`超出注入上限：当前模式实际注入 ${injected} 字符，只有前 ${maxChars} 字符会进入提示词（可在配置里调 role.maxInjectChars）`);
        }
        const untagged = parseRoleSections(text)
            .filter((section) => section.mode === 'all')
            .map((section) => section.lines.join('\n'))
            .join('\n');
        if (GEN1_ROLE_LINE_RE.test(untagged)) {
            warnings.push('未标记的小节里含一代仿真专用指令（[SILENT] / 空格分句 / 自动转发…），二代下这些行会被兜底过滤——建议把它们移到带 〔一代〕 标记的小节里');
        }
        if (/回复示例/.test(untagged) && /[\u4e00-\u9fff]\s+[\u4e00-\u9fff]/.test(untagged)) {
            warnings.push('“回复示例”节里的中文空格会被自动改写成逗号（二代不用空格分条），建议直接写逗号，或把该节标记为 〔一代〕');
        }
        return warnings;
    }
    function summarize(name, content, stat, meta, hasAvatar, maxChars) {
        const stats = roleCharStats(content);
        return {
            name,
            displayName: meta.name || name,
            tagline: meta.tagline || '',
            avatar: hasAvatar ? meta.avatar : '',
            hasAvatar,
            avatarCredit: meta.avatarCredit || '',
            author: meta.author || '',
            license: meta.license || '',
            anchor: meta.anchor || '',
            tags: meta.tags,
            source: meta.source || '',
            version: meta.version || '',
            hasFrontmatter: meta.hasFrontmatter,
            bytes: stat.size,
            chars: stats.bodyTotal ?? content.length,
            rawChars: content.length,
            lines: content.split('\n').length,
            mtime: stat.mtimeMs,
            excerpt: firstMeaningfulLine(content),
            injectedV1: Math.min(stats.v1, maxChars),
            injectedV2: Math.min(stats.v2, maxChars),
            charsV1: stats.v1,
            charsV2: stats.v2,
            hasModeTags: stats.v1Only > 0 || stats.v2Only > 0,
            truncated: stats.v1 > maxChars || stats.v2 > maxChars,
            warnings: roleWarnings(content).length,
        };
    }
    function unavailable(name) {
        return {
            name,
            bytes: 0,
            chars: 0,
            lines: 0,
            mtime: 0,
            excerpt: '',
            injectedV1: 0,
            injectedV2: 0,
            charsV1: 0,
            charsV2: 0,
            hasModeTags: false,
            truncated: false,
            warnings: 0,
        };
    }
    // Explicitly synchronous compatibility API for callers expecting an immediate array.
    function roleSummaries() {
        const maxChars = getRoleInjectMaxChars();
        return listRoles().map(name => {
            const file = roleFilePath(name);
            try {
                const stat = fs.statSync(file);
                const content = fs.readFileSync(file, 'utf8');
                const meta = extractRoleMetadata(content, name);
                const hasAvatar = Boolean(meta.avatar && fs.existsSync(path.join(stateDir, 'role-avatars', meta.avatar)));
                return summarize(name, content, stat, meta, hasAvatar, maxChars);
            }
            catch {
                return unavailable(name);
            }
        });
    }
    async function readSummary(name, maxChars) {
        try {
            // Keep metadata and body on one file generation even when an editor replaces the path.
            const handle = await fs.promises.open(roleFilePath(name), 'r');
            try {
                const stat = await handle.stat();
                const content = await handle.readFile('utf8');
                const meta = extractRoleMetadata(content, name);
                const avatar = meta.avatar && path.join(stateDir, 'role-avatars', meta.avatar);
                const hasAvatar = avatar ? await fs.promises.access(avatar).then(() => true, () => false) : false;
                return summarize(name, content, stat, meta, hasAvatar, maxChars);
            }
            finally {
                await handle.close();
            }
        }
        catch {
            return unavailable(name);
        }
    }
    roleSummaries.forConsole = async () => {
        const names = roleNames(await fs.promises.readdir(ROLES_DIR).catch(() => []));
        const maxChars = getRoleInjectMaxChars();
        const result = [];
        for (let i = 0; i < names.length; i += 4) {
            result.push(...await Promise.all(names.slice(i, i + 4).map(name => readSummary(name, maxChars))));
        }
        return result;
    };
    return { roleFilePath, listRoles, roleWarnings, roleSummaries };
}
function createRoleEditor({ sanitizeRoleName, roleFileHotCache, ROLE_PRESET_STAT_TTL_MS, ROLES_DIR, atomicWriteText, }, { roleFilePath }) {
    function validateRoleName(raw) {
        const candidate = String(raw ?? '');
        if (!candidate)
            throw new Error('人格名不能为空（仅限中文 / 字母 / 数字 / 横线）');
        if (WINDOWS_RESERVED_NAMES.has(candidate.toUpperCase())) {
            throw new Error(`「${candidate}」是系统保留名称（Windows 设备名），请换一个`);
        }
        const name = roleFileStem(candidate);
        if (!name)
            throw new Error('人格名无效，请检查名称及文件路径字符');
        if (ROLE_RESERVED_NAMES.has(name))
            throw new Error(`「${name}」是保留名称`);
        // A legacy file may predate the current naming rules. Only these
        // exceptional names require a disk lookup during validation.
        const supported = sanitizeRoleName(raw) === name;
        if (supported && name.length <= ROLE_NAME_MAX)
            return name;
        if (fs.existsSync(roleFilePath(name)))
            return name;
        if (!supported)
            throw new Error('人格名含有不支持的字符');
        throw new Error(`人格名过长（最多 ${ROLE_NAME_MAX} 字）`);
    }
    function validateRoleContent(raw) {
        const content = String(raw ?? '')
            .replace(/\r\n/g, '\n')
            .trim();
        if (!content)
            throw new Error('人格内容不能为空');
        const bytes = Buffer.byteLength(content, 'utf8');
        if (bytes > ROLE_CONTENT_MAX_BYTES) {
            throw new Error(`人格内容过长（${(bytes / 1024).toFixed(1)} KB，上限 ${ROLE_CONTENT_MAX_BYTES / 1024} KB）`);
        }
        return content;
    }
    function readRoleContent(name, { fresh = false, async = false } = {}) {
        const fp = roleFilePath(name);
        if (async) {
            // Do not publish an asynchronous read into a cache that a concurrent
            // successful write may already have refreshed.
            roleFileHotCache.delete(fp);
            return fs.promises.readFile(fp, 'utf8');
        }
        const now = Date.now();
        const hit = fresh ? undefined : roleFileHotCache.get(fp);
        if (hit && now - hit.checkedAt < ROLE_PRESET_STAT_TTL_MS) {
            return hit.content;
        }
        const st = fs.statSync(fp);
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
            hit.checkedAt = now;
            return hit.content;
        }
        const content = fs.readFileSync(fp, 'utf8');
        roleFileHotCache.set(fp, { content, mtimeMs: st.mtimeMs, size: st.size, checkedAt: now });
        if (roleFileHotCache.size > 64) {
            const oldest = roleFileHotCache.keys().next().value;
            if (oldest !== undefined)
                roleFileHotCache.delete(oldest);
        }
        return content;
    }
    function writeRoleContent(name, content) {
        fs.mkdirSync(ROLES_DIR, { recursive: true });
        const fp = roleFilePath(name);
        const normalized = content.endsWith('\n') || Buffer.byteLength(content) >= ROLE_CONTENT_MAX_BYTES ? content : content + '\n';
        roleFileHotCache.delete(fp);
        atomicWriteText(fp, normalized);
        try {
            const st = fs.statSync(fp);
            roleFileHotCache.set(fp, {
                content: normalized,
                mtimeMs: st.mtimeMs,
                size: st.size,
                checkedAt: Date.now(),
            });
        }
        catch (cause) {
            fallbackChannel.publish('bridge.role-preset-files:lookup:writeRoleContent.statSync', cause);
        }
    }
    return { validateRoleName, validateRoleContent, readRoleContent, writeRoleContent };
}
function createPresets({ rootDir, presetCache, ROLE_PRESET_STAT_TTL_MS, codeRoot, PRESET_BACKUP_DIR, }) {
    function knownPresetName(raw) {
        const name = String(raw ?? '').trim();
        if (!name)
            return PRESET_NAMES.v2;
        return Object.values(PRESET_NAMES).some((preset) => preset === name) ? name : null;
    }
    function catAgentsMdPath() {
        return path.join(rootDir, 'cat-workspace', 'AGENTS.md');
    }
    function readPresetPromptText(_name) {
        const file = catAgentsMdPath();
        const now = Date.now();
        if (presetCache.entry && presetCache.entry.filePath === file && now - presetCache.entry.checkedAt < ROLE_PRESET_STAT_TTL_MS) {
            return { text: presetCache.entry.content, prefix: presetCache.entry.content };
        }
        let st = null;
        try {
            st = fs.statSync(file);
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
            const fallback = path.join(codeRoot, 'cat-workspace', 'AGENTS.md');
            fs.mkdirSync(path.dirname(file), { recursive: true });
            try {
                fs.copyFileSync(fallback, file, fs.constants.COPYFILE_EXCL);
            }
            catch (cause) {
                const { code } = cause;
                if (code === 'ENOENT')
                    throw new Error('找不到隔离沙箱协议文件 cat-workspace/AGENTS.md');
                if (code !== 'EEXIST')
                    throw cause;
            }
            st = fs.statSync(file);
        }
        if (presetCache.entry && presetCache.entry.filePath === file && presetCache.entry.mtimeMs === st.mtimeMs && presetCache.entry.size === st.size) {
            presetCache.entry.checkedAt = now;
            return { text: presetCache.entry.content, prefix: presetCache.entry.content };
        }
        const content = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        presetCache.entry = { filePath: file, content, mtimeMs: st.mtimeMs, size: st.size, checkedAt: now };
        return { text: content, prefix: content };
    }
    function presetBackupPrefix(name) {
        return `${name}.AGENTS.md`;
    }
    function backupPresetFile(name) {
        presetCache.entry = null;
        const file = catAgentsMdPath();
        fs.mkdirSync(PRESET_BACKUP_DIR, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const dest = path.join(PRESET_BACKUP_DIR, `${presetBackupPrefix(name)}.${stamp}`);
        try {
            fs.copyFileSync(file, dest);
        }
        catch (cause) {
            if (cause.code === 'ENOENT' && cause.path === file)
                return null;
            throw cause;
        }
        const prefix = `${presetBackupPrefix(name)}.`;
        const backups = fs
            .readdirSync(PRESET_BACKUP_DIR)
            .filter((f) => f.startsWith(prefix))
            .sort();
        for (const stale of backups.slice(0, Math.max(0, backups.length - PRESET_BACKUP_KEEP))) {
            try {
                fs.rmSync(path.join(PRESET_BACKUP_DIR, stale));
            }
            catch (cause) {
                fallbackChannel.publish('bridge.role-preset-files:cleanup:backupPresetFile.rmSync', cause);
            }
        }
        return dest;
    }
    function listPresetBackups(name) {
        try {
            const prefix = `${presetBackupPrefix(name)}.`;
            return fs
                .readdirSync(PRESET_BACKUP_DIR)
                .filter((f) => f.startsWith(prefix))
                .sort()
                .reverse()
                .map((f) => ({ file: f, mtime: fs.statSync(path.join(PRESET_BACKUP_DIR, f)).mtimeMs }));
        }
        catch {
            return [];
        }
    }
    function presetStatus(name) {
        return {
            preset: name,
            label: 'Antigravity 猫猫沙箱协议 (cat-workspace/AGENTS.md)',
            sourceFile: 'cat-workspace/AGENTS.md',
            installed: fs.existsSync(catAgentsMdPath()),
            requiresRestart: false,
        };
    }
    function presetPromptWarnings(content) {
        const s = String(content ?? '');
        const warns = [];
        if (s.length < 200)
            warns.push('沙箱提示词较短，请确认未误删核心安全边界说明');
        if (!/onebot|qq_send_message|qq_mark_read/i.test(s)) {
            warns.push('提示词中未见常用 QQ MCP 工具说明（如 qq_send_message / qq_mark_read），二代仿真可能不知如何发言');
        }
        return warns;
    }
    return { knownPresetName, catAgentsMdPath, readPresetPromptText, backupPresetFile, listPresetBackups, presetStatus, presetPromptWarnings };
}
export function createRoleAndPresetFileManager(options) {
    const input = setupRoleFiles(options);
    const roleCatalog = createRoleCatalog(input);
    const roleEditor = createRoleEditor(input, roleCatalog);
    const presets = createPresets(input);
    return {
        ROLES_DIR: input.ROLES_DIR,
        PRESET_BACKUP_DIR: input.PRESET_BACKUP_DIR,
        listRoles: roleCatalog.listRoles,
        roleFilePath: roleCatalog.roleFilePath,
        roleWarnings: roleCatalog.roleWarnings,
        roleSummaries: roleCatalog.roleSummaries,
        validateRoleName: roleEditor.validateRoleName,
        validateRoleContent: roleEditor.validateRoleContent,
        readRoleContent: roleEditor.readRoleContent,
        writeRoleContent: roleEditor.writeRoleContent,
        knownPresetName: presets.knownPresetName,
        catAgentsMdPath: presets.catAgentsMdPath,
        readPresetPromptText: presets.readPresetPromptText,
        backupPresetFile: presets.backupPresetFile,
        listPresetBackups: presets.listPresetBackups,
        presetStatus: presets.presetStatus,
        presetPromptWarnings: presets.presetPromptWarnings,
        invalidateRolePresetCache: input.invalidateRolePresetCache,
    };
}
