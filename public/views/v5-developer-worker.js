// Pure Web APIs, used by both the browser's disposable Worker and the offline Node 24 packer.
const maxBytes = 50 * 1024 * 1024;
const maxArchive = 20 * 1024 * 1024;
const maxEntries = 500;
const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
function demand(ok) {
    if (!ok)
        throw Error('ZIP 损坏、链接、路径冲突、格式不支持或超过限制');
}
const crcTable = Uint32Array.from({ length: 256 }, (_, seed) => {
    for (let bit = 0; bit < 8; bit++)
        seed = (seed >>> 1) ^ ((seed & 1) ? 0xedb88320 : 0);
    return seed;
});
function checksum(data) {
    let value = 0xffffffff;
    for (const b of data)
        value = (value >>> 8) ^ crcTable[(value ^ b) & 255];
    return (value ^ 0xffffffff) >>> 0;
}
function pathLedger() {
    const paths = new Map(), declared = new Set();
    return (name) => {
        const parts = name.replace(/\/$/, '').split('/');
        demand(name.length <= 500 && parts.length <= 30);
        for (const [i, part] of parts.entries()) {
            demand(!!part && !/[. ]$|[\\:\u0000-\u001f*?"<>|]|^(con|nul|aux|prn|com\d|lpt\d)(\.|$)/i.test(part));
            const key = parts.slice(0, i + 1).join('/').normalize('NFC').toLowerCase();
            const leaf = i === parts.length - 1;
            const kind = (!leaf || name.endsWith('/')) ? 'dir' : 'file';
            demand(!paths.has(key) || paths.get(key) === kind);
            paths.set(key, kind);
            if (leaf) {
                demand(!declared.has(key));
                declared.add(key);
            }
        }
    };
}
function developerPack(files) {
    const check = pathLedger();
    const entries = Array.from(files, ([path, data]) => {
        check(path);
        return { name: utf8.encode(path), data, crc: checksum(data), offset: 0 };
    });
    const size = entries.reduce((n, f) => n + 76 + 2 * f.name.length + f.data.length, 22);
    demand(size <= maxArchive && entries.length <= maxEntries);
    const out = new Uint8Array(size), view = new DataView(out.buffer);
    let pos = 0;
    function u16(n) { view.setUint16(pos, n, true); pos += 2; }
    function u32(n) { view.setUint32(pos, n, true); pos += 4; }
    function push(value) { out.set(value, pos); pos += value.length; }
    function header(f) {
        u16(20);
        u16(0x800);
        u16(0);
        u16(0);
        u16(33);
        u32(f.crc);
        u32(f.data.length);
        u32(f.data.length);
        u16(f.name.length);
        u16(0);
    }
    for (const f of entries) {
        f.offset = pos;
        u32(0x04034b50);
        header(f);
        push(f.name);
        push(f.data);
    }
    const start = pos;
    for (const f of entries) {
        u32(0x02014b50);
        u16(20);
        header(f);
        u16(0);
        u16(0);
        u16(0);
        u32(0);
        u32(f.offset);
        push(f.name);
    }
    const length = pos - start;
    u32(0x06054b50);
    u16(0);
    u16(0);
    u16(entries.length);
    u16(entries.length);
    u32(length);
    u32(start);
    u16(0);
    return out;
}
async function unpackBytes(raw, method, size) {
    if (method === 0) {
        demand(raw.length === size);
        return raw;
    }
    demand(method === 8 && size <= Math.max(1024 * 1024, raw.length * 250));
    const input = new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const output = new Uint8Array(size);
    let count = 0;
    for await (const chunk of input) {
        demand(chunk.byteLength <= size - count);
        output.set(chunk, count);
        count += chunk.byteLength;
    }
    demand(count === size);
    return output;
}
function zipReader(data) {
    demand(data.length <= maxArchive && data.length >= 22);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const short = (i) => view.getUint16(i, true);
    const word = (i) => view.getUint32(i, true);
    const name = (i, n) => decoder.decode(data.subarray(i, i + n));
    let end = data.length - 22;
    while (end >= 0 && data.length - end <= 65557 && word(end) !== 0x06054b50)
        end--;
    demand(end >= 0 && word(end) === 0x06054b50 && short(end + 20) === data.length - end - 22 && word(end + 4) === 0);
    const count = short(end + 10), start = word(end + 16);
    demand(count > 0 && count === short(end + 8) && count <= maxEntries && start + word(end + 12) === end);
    return { short, word, name, count, start, end };
}
function fetchEntry(reader, p) {
    const { short, word, name, start, end } = reader;
    demand(word(p) === 0x02014b50 && short(p + 34) === 0);
    const flags = short(p + 8), method = short(p + 10), crc = word(p + 16), length = word(p + 20), size = word(p + 24);
    const kind = (word(p + 38) >>> 16) & 0xf000;
    demand([0, 0x4000, 0x8000].includes(kind) && !(word(p + 38) & 1024) && (flags & ~0x80e) === 0);
    const local = word(p + 42);
    demand(local + 30 <= start && word(local) === 0x04034b50 && short(local + 8) === method && short(local + 6) === flags);
    const next = p + 46 + short(p + 28) + short(p + 30) + short(p + 32);
    const offset = local + 30 + short(local + 26) + short(local + 28);
    demand(next <= end && offset + length <= start);
    const path = name(p + 46, short(p + 28));
    demand(path === name(local + 30, short(local + 26)));
    if (!(flags & 8))
        demand(word(local + 14) === crc && word(local + 18) === length && word(local + 22) === size);
    return { path, offset, local, length, size, method, crc, next };
}
async function developerUnpack(data) {
    const reader = zipReader(data);
    const check = pathLedger(), entries = [];
    let total = 0, p = reader.start;
    for (let i = 0; i < reader.count; i++) {
        const item = fetchEntry(reader, p);
        check(item.path);
        total += item.size;
        demand(total <= maxBytes);
        p = item.next;
        entries.push(item);
    }
    demand(p === reader.end);
    const files = new Map();
    let last = 0;
    for (const item of entries.sort((a, b) => a.local - b.local)) {
        demand(item.local >= last);
        last = item.offset + item.length;
        const bytes = await unpackBytes(data.subarray(item.offset, last), item.method, item.size);
        demand(checksum(bytes) === item.crc);
        if (!item.path.endsWith('/'))
            files.set(item.path, bytes);
        else
            demand(bytes.length === 0);
    }
    return files;
}
async function developerDigest(data) {
    const digest = await crypto.subtle.digest('SHA-256', data.slice());
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}
async function developerDirectory(files) {
    demand(files.length > 0 && files.length <= maxEntries);
    const result = new Map();
    let size = 0;
    const check = pathLedger();
    const root = files[0].webkitRelativePath.split('/')[0];
    for (const file of files) {
        const [base, ...parts] = file.webkitRelativePath.split('/');
        demand(!!root && base === root);
        const name = parts.join('/');
        check(name);
        size += file.size;
        demand(size <= maxBytes);
        const data = new Uint8Array(await file.arrayBuffer());
        demand(data.length === file.size);
        result.set(name, data);
    }
    return result;
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CAPABILITY_SCAN_RULES = [
    {
        cap: 'network',
        patterns: [/\bfetch\s*\(/, /['"](?:node:)?https?['"]/, /['"](?:node:)?net['"]/],
        hint: '检测到网络请求 API (fetch / http / net)',
    },
    {
        cap: 'filesystem',
        patterns: [/['"](?:node:)?fs(?:\/promises)?['"]/],
        hint: '检测到文件系统 API (node:fs)',
    },
    {
        cap: 'process',
        patterns: [/['"](?:node:)?child_process['"]/],
        hint: '检测到进程启动 API (node:child_process)',
    },
    {
        cap: 'dynamic-code',
        patterns: [/\beval\s*\(/, /\bnew\s+Function\b/, /['"](?:node:)?vm['"]/],
        hint: '检测到动态代码执行 API (eval / Function / vm)',
    },
];
const SECRET_LEAK_RULES = [
    {
        label: 'GitHub 个人访问令牌 (ghp_ / github_pat_)',
        re: /\b(?:ghp_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,})\b/,
    },
    { label: 'OpenAI / 兼容平台密钥 (sk-)', re: /\bsk-[A-Za-z0-9_-]{28,}\b/ },
    {
        label: 'Bilibili 登录凭据 (SESSDATA / bili_jct)',
        re: /\b(?:SESSDATA=[A-Za-z0-9%._-]{16,}|bili_jct=[0-9a-f]{32})\b/i,
    },
    { label: '私钥区块 (PRIVATE KEY)', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];
// One read-only static contract shared by the marketplace, the offline SDK and the browser Worker.
const sdkVersion = '5.0.0';
const entryNames = ['index.mjs', 'index.js'];
const grants = new Set(['network', 'filesystem', 'process', 'dynamic-code', 'onebot', 'plugin-config', 'external-mcp']);
const manifestName = 'extension.json';
function cleanFile(file) {
    if (SECRET_LEAK_RULES.some(r => r.re.test(file)))
        return '[敏感文件名]';
    return file.replace(/[^\p{L}\d_./-]/gu, '_').slice(-120);
}
function readManifest(files, issue) {
    for (const file of [manifestName, 'README.md', 'LICENSE']) {
        if (!files.get(file)?.length)
            issue('PKG01', file, '补充非空文件');
    }
    try {
        const obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get(manifestName)));
        if (obj && typeof obj === 'object' && !Array.isArray(obj))
            return obj;
    }
    catch {
        issue('MAN01', manifestName, '请使用 UTF-8 JSON 对象');
        return {};
    }
    issue('MAN01', manifestName, '清单根节点必须是对象');
    return {};
}
function validateManifest(data, issue) {
    for (const field of ['id', 'name', 'description', 'author', 'license', 'version', 'module']) {
        if (typeof data[field] !== 'string' || !data[field].trim())
            issue('MAN02', manifestName, '缺少文本字段 ' + field);
    }
    if (!/^(?!test-)[a-z][a-z0-9-]{1,39}$/.test(String(data.id)) || data.placeholder === true)
        issue('MAN03', manifestName, '使用小写字母开头的 2–40 位非占位 ID');
    if (!SEMVER_RE.test(String(data.version)))
        issue('MAN04', manifestName, '版本须符合 x.y.z');
    if (data.api !== 1)
        issue('MAN05', manifestName, '新投稿使用数字 api 1');
    if (!['daily', 'behavior', 'channels', 'ops'].includes(String(data.module)))
        issue('MAN06', manifestName, '请使用规范模块名', 1, 'advice');
    if (!Array.isArray(data.capabilities) || data.capabilities.some(c => !grants.has(c))) {
        issue('MAN07', manifestName, '最小化声明 capabilities 数组，无权限填写 []');
        return new Set();
    }
    return new Set(data.capabilities);
}
function scanEntry(file, source, meta, issue) {
    if (!/export\s+default\b|module\.exports\s*=/.test(source))
        issue('JS01', file, '未识别入口导出，请在本地核对默认导出', 1, 'local');
    for (const key of ['id', 'version']) {
        const literal = new RegExp('(?:^|[,{])\\s*' + key + '\\s*:\\s*["\\x27]([^"\\x27]+)["\\x27]').exec(source);
        if (literal && literal[1] !== meta[key])
            issue('JS02', file, '核对入口与清单的 ' + key, 1, 'advice');
    }
}
function checkCode(file, source, allowed, issue) {
    const line = (offset) => 1 + (source.slice(0, offset).match(/\n/g)?.length ?? 0);
    for (const rule of CAPABILITY_SCAN_RULES) {
        if (allowed.has(rule.cap))
            continue;
        const pattern = rule.patterns.find(p => p.test(source));
        if (pattern)
            issue('CAP01', file, '移除不必要的调用或声明 ' + rule.cap, line(source.search(pattern)));
    }
    const sync = source.search(/\b\w+Sync\s*\(/);
    if (sync >= 0)
        issue('IO01', file, '避免在消息回调内进行同步操作', line(sync), 'advice');
    const legacy = source.search(/\b(?:new\s+Buffer\s*\(|process\.binding\s*\()/);
    if (legacy >= 0)
        issue('JS03', file, '改用稳定的 Node 公共接口', line(legacy), 'advice');
    const lengths = source.split(/\r?\n/).filter(s => s.trim());
    if (lengths.some(s => s.length > 2000) || (lengths.length > 5 && source.length / lengths.length > 400))
        issue('JS04', file, '请提交可审阅的未压缩源码');
}
function scanFile(file, bytes, allowed, issue) {
    if (/(^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|node_modules(?:\/|$)|[^/]*\.(?:pem|key|p12|map|sqlite|log)$|config\.json$)/i.test(file))
        issue('PKG02', file, '删除敏感文件、依赖目录或构建残留');
    if (/(^|\/)(?:package(?:-lock)?\.json|requirements\.txt)$/i.test(file))
        issue('DEP01', file, '本机核对第三方依赖与安装行为，未执行安装', 1, 'local');
    if (!/\.(?:[mc]?js|json|md|txt|ya?ml|toml|py|ts|html|css|sh)$/i.test(file))
        return;
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    for (const rule of SECRET_LEAK_RULES) {
        const offset = source.search(rule.re);
        if (offset >= 0)
            issue('SEC01', file, '移除疑似凭据并轮换密钥', 1 + (source.slice(0, offset).match(/\n/g)?.length ?? 0));
    }
    if (/\.[mc]?js$/i.test(file))
        checkCode(file, source, allowed, issue);
}
function developerCheck(files, syntaxChecked = false) {
    const findings = [];
    const issue = (rule, file, fix, line = 1, severity = 'block') => {
        findings.push({ rule, severity, file: cleanFile(file), line, fix });
    };
    const meta = readManifest(files, issue);
    const allowed = validateManifest(meta, issue);
    const entry = entryNames.find(k => files.has(k));
    if (!entry)
        issue('PKG03', 'index.mjs', '请提供 index.mjs 或 index.js');
    else
        scanEntry(entry, new TextDecoder().decode(files.get(entry)), meta, issue);
    for (const [file, bytes] of files)
        scanFile(file, bytes, allowed, issue);
    if (!syntaxChecked)
        issue('LOCAL01', '*.js', '语法尚未检查，请在本机执行 npm run check', 1, 'local');
    return { tool: sdkVersion, scope: '清单、源码静态模式与敏感文件。未验证行为、授权或兼容性。', files: files.size,
        blocked: findings.some(row => row.severity === 'block'), findings };
}
function developerMarkdown(report) {
    return ['# 插件自检 ' + report.tool, report.scope, 'SHA-256 ' + report.sha256,
        report.blocked ? '有阻断项' : '无已识别阻断项，仍须人工审阅',
        ...report.findings.map(item => [item.rule, item.severity, item.file + '#' + item.line, item.fix].join(' · '))].join('\n\n');
}

async function developerAudit(files, dir) {
    if (!files.length || files.length > 500)
        throw Error('文件数超出范围');
    if (!dir && (files.length !== 1 || files[0].size > 20 * 1024 * 1024))
        throw Error('压缩包超出范围');
    const archive = dir ? null : new Uint8Array(await files[0].arrayBuffer());
    const content = archive ? await developerUnpack(archive) : await developerDirectory(files);
    const sha256 = archive ? await developerDigest(archive) : await developerDirectoryHash(content);
    const report = { ...developerCheck(content), sha256 };
    return { json: JSON.stringify(report, null, 2), md: developerMarkdown(report) };
}
async function developerDirectoryHash(content) {
    const records = [];
    for (const name of Array.from(content.keys()).sort()) {
        records.push([name, await developerDigest(content.get(name))]);
    }
    return developerDigest(new TextEncoder().encode(JSON.stringify(records)));
}
self.onmessage = async (event) => {
    try {
        self.postMessage(await developerAudit(event.data.files, event.data.dir));
    }
    catch {
        self.postMessage({ error: '未完成检查。请核对路径、链接、重复项、编码、ZIP 完整性、格式与容量。' });
    }
};
