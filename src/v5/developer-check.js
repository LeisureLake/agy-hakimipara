export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
export const CAPABILITY_SCAN_RULES = [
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
export const SECRET_LEAK_RULES = [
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
export const sdkVersion = '5.0.0';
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
export function developerCheck(files, syntaxChecked = false) {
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
export function developerMarkdown(report) {
    return ['# 插件自检 ' + report.tool, report.scope, 'SHA-256 ' + report.sha256,
        report.blocked ? '有阻断项' : '无已识别阻断项，仍须人工审阅',
        ...report.findings.map(item => [item.rule, item.severity, item.file + '#' + item.line, item.fix].join(' · '))].join('\n\n');
}
