const maxBytes = 50 * 1024 * 1024;
const maxArchive = 20 * 1024 * 1024;
const maxEntries = 500;
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
function demand(t) {
  if (!t)
    throw Error("ZIP 损坏、链接、路径冲突、格式不支持或超过限制");
}
const crcTable = Uint32Array.from({ length: 256 }, (t, e) => {
  for (let n = 0; n < 8; n++)
    e = e >>> 1 ^ (e & 1 ? 3988292384 : 0);
  return e;
});
function checksum(t) {
  let e = 4294967295;
  for (const n of t)
    e = e >>> 8 ^ crcTable[(e ^ n) & 255];
  return (e ^ 4294967295) >>> 0;
}
function pathLedger() {
  const t = /* @__PURE__ */ new Map(), e = /* @__PURE__ */ new Set();
  return (n) => {
    const o = n.replace(/\/$/, "").split("/");
    demand(n.length <= 500 && o.length <= 30);
    for (const [l, c] of o.entries()) {
      demand(!!c && !/[. ]$|[\\:\u0000-\u001f*?"<>|]|^(con|nul|aux|prn|com\d|lpt\d)(\.|$)/i.test(c));
      const i = o.slice(0, l + 1).join("/").normalize("NFC").toLowerCase();
      const r = l === o.length - 1;
      const s = !r || n.endsWith("/") ? "dir" : "file";
      demand(!t.has(i) || t.get(i) === s);
      t.set(i, s);
      if (r) {
        demand(!e.has(i));
        e.add(i);
      }
    }
  };
}
function developerPack(t) {
  const e = pathLedger();
  const n = Array.from(t, ([a, d]) => {
    e(a);
    return { name: utf8.encode(a), data: d, crc: checksum(d), offset: 0 };
  });
  const o = n.reduce((a, d) => a + 76 + 2 * d.name.length + d.data.length, 22);
  demand(o <= maxArchive && n.length <= maxEntries);
  const l = new Uint8Array(o), c = new DataView(l.buffer);
  let i = 0;
  function r(a) {
    c.setUint16(i, a, true);
    i += 2;
  }
  function s(a) {
    c.setUint32(i, a, true);
    i += 4;
  }
  function f(a) {
    l.set(a, i);
    i += a.length;
  }
  function h(a) {
    r(20);
    r(2048);
    r(0);
    r(0);
    r(33);
    s(a.crc);
    s(a.data.length);
    s(a.data.length);
    r(a.name.length);
    r(0);
  }
  for (const a of n) {
    a.offset = i;
    s(67324752);
    h(a);
    f(a.name);
    f(a.data);
  }
  const u = i;
  for (const a of n) {
    s(33639248);
    r(20);
    h(a);
    r(0);
    r(0);
    r(0);
    s(0);
    s(a.offset);
    f(a.name);
  }
  const g = i - u;
  s(101010256);
  r(0);
  r(0);
  r(n.length);
  r(n.length);
  s(g);
  s(u);
  r(0);
  return l;
}
async function unpackBytes(t, e, n) {
  if (e === 0) {
    demand(t.length === n);
    return t;
  }
  demand(e === 8 && n <= Math.max(1024 * 1024, t.length * 250));
  const o = new Blob([t.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const l = new Uint8Array(n);
  let c = 0;
  for await (const i of o) {
    demand(i.byteLength <= n - c);
    l.set(i, c);
    c += i.byteLength;
  }
  demand(c === n);
  return l;
}
function zipReader(t) {
  demand(t.length <= maxArchive && t.length >= 22);
  const e = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const n = (s) => e.getUint16(s, true);
  const o = (s) => e.getUint32(s, true);
  const l = (s, f) => decoder.decode(t.subarray(s, s + f));
  let c = t.length - 22;
  while (c >= 0 && t.length - c <= 65557 && o(c) !== 101010256)
    c--;
  demand(c >= 0 && o(c) === 101010256 && n(c + 20) === t.length - c - 22 && o(c + 4) === 0);
  const i = n(c + 10), r = o(c + 16);
  demand(i > 0 && i === n(c + 8) && i <= maxEntries && r + o(c + 12) === c);
  return { short: n, word: o, name: l, count: i, start: r, end: c };
}
function fetchEntry(t, e) {
  const { short: n, word: o, name: l, start: c, end: i } = t;
  demand(o(e) === 33639248 && n(e + 34) === 0);
  const r = n(e + 8), s = n(e + 10), f = o(e + 16), h = o(e + 20), u = o(e + 24);
  const g = o(e + 38) >>> 16 & 61440;
  demand([0, 16384, 32768].includes(g) && !(o(e + 38) & 1024) && (r & ~2062) === 0);
  const a = o(e + 42);
  demand(a + 30 <= c && o(a) === 67324752 && n(a + 8) === s && n(a + 6) === r);
  const d = e + 46 + n(e + 28) + n(e + 30) + n(e + 32);
  const p = a + 30 + n(a + 26) + n(a + 28);
  demand(d <= i && p + h <= c);
  const m = l(e + 46, n(e + 28));
  demand(m === l(a + 30, n(a + 26)));
  if (!(r & 8))
    demand(o(a + 14) === f && o(a + 18) === h && o(a + 22) === u);
  return { path: m, offset: p, local: a, length: h, size: u, method: s, crc: f, next: d };
}
async function developerUnpack(t) {
  const e = zipReader(t);
  const n = pathLedger(), o = [];
  let l = 0, c = e.start;
  for (let s = 0; s < e.count; s++) {
    const f = fetchEntry(e, c);
    n(f.path);
    l += f.size;
    demand(l <= maxBytes);
    c = f.next;
    o.push(f);
  }
  demand(c === e.end);
  const i = /* @__PURE__ */ new Map();
  let r = 0;
  for (const s of o.sort((f, h) => f.local - h.local)) {
    demand(s.local >= r);
    r = s.offset + s.length;
    const f = await unpackBytes(t.subarray(s.offset, r), s.method, s.size);
    demand(checksum(f) === s.crc);
    if (!s.path.endsWith("/"))
      i.set(s.path, f);
    else
      demand(f.length === 0);
  }
  return i;
}
async function developerDigest(t) {
  const e = await crypto.subtle.digest("SHA-256", t.slice());
  return Array.from(new Uint8Array(e), (n) => n.toString(16).padStart(2, "0")).join("");
}
async function developerDirectory(t) {
  demand(t.length > 0 && t.length <= maxEntries);
  const e = /* @__PURE__ */ new Map();
  let n = 0;
  const o = pathLedger();
  const l = t[0].webkitRelativePath.split("/")[0];
  for (const c of t) {
    const [i, ...r] = c.webkitRelativePath.split("/");
    demand(!!l && i === l);
    const s = r.join("/");
    o(s);
    n += c.size;
    demand(n <= maxBytes);
    const f = new Uint8Array(await c.arrayBuffer());
    demand(f.length === c.size);
    e.set(s, f);
  }
  return e;
}
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CAPABILITY_SCAN_RULES = [
  {
    cap: "network",
    patterns: [/\bfetch\s*\(/, /['"](?:node:)?https?['"]/, /['"](?:node:)?net['"]/],
    hint: "检测到网络请求 API (fetch / http / net)"
  },
  {
    cap: "filesystem",
    patterns: [/['"](?:node:)?fs(?:\/promises)?['"]/],
    hint: "检测到文件系统 API (node:fs)"
  },
  {
    cap: "process",
    patterns: [/['"](?:node:)?child_process['"]/],
    hint: "检测到进程启动 API (node:child_process)"
  },
  {
    cap: "dynamic-code",
    patterns: [/\beval\s*\(/, /\bnew\s+Function\b/, /['"](?:node:)?vm['"]/],
    hint: "检测到动态代码执行 API (eval / Function / vm)"
  }
];
const SECRET_LEAK_RULES = [
  {
    label: "GitHub 个人访问令牌 (ghp_ / github_pat_)",
    re: /\b(?:ghp_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,})\b/
  },
  { label: "OpenAI / 兼容平台密钥 (sk-)", re: /\bsk-[A-Za-z0-9_-]{28,}\b/ },
  {
    label: "Bilibili 登录凭据 (SESSDATA / bili_jct)",
    re: /\b(?:SESSDATA=[A-Za-z0-9%._-]{16,}|bili_jct=[0-9a-f]{32})\b/i
  },
  { label: "私钥区块 (PRIVATE KEY)", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];
const sdkVersion = "5.0.0";
const entryNames = ["index.mjs", "index.js"];
const grants = /* @__PURE__ */ new Set(["network", "filesystem", "process", "dynamic-code", "onebot", "plugin-config", "external-mcp"]);
const manifestName = "extension.json";
function cleanFile(t) {
  if (SECRET_LEAK_RULES.some((e) => e.re.test(t)))
    return "[敏感文件名]";
  return t.replace(/[^\p{L}\d_./-]/gu, "_").slice(-120);
}
function readManifest(t, e) {
  for (const n of [manifestName, "README.md", "LICENSE"]) {
    if (!t.get(n)?.length)
      e("PKG01", n, "补充非空文件");
  }
  try {
    const n = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(t.get(manifestName)));
    if (n && typeof n === "object" && !Array.isArray(n))
      return n;
  } catch {
    e("MAN01", manifestName, "请使用 UTF-8 JSON 对象");
    return {};
  }
  e("MAN01", manifestName, "清单根节点必须是对象");
  return {};
}
function validateManifest(t, e) {
  for (const n of ["id", "name", "description", "author", "license", "version", "module"]) {
    if (typeof t[n] !== "string" || !t[n].trim())
      e("MAN02", manifestName, "缺少文本字段 " + n);
  }
  if (!/^(?!test-)[a-z][a-z0-9-]{1,39}$/.test(String(t.id)) || t.placeholder === true)
    e("MAN03", manifestName, "使用小写字母开头的 2–40 位非占位 ID");
  if (!SEMVER_RE.test(String(t.version)))
    e("MAN04", manifestName, "版本须符合 x.y.z");
  if (t.api !== 1)
    e("MAN05", manifestName, "新投稿使用数字 api 1");
  if (!["daily", "behavior", "channels", "ops"].includes(String(t.module)))
    e("MAN06", manifestName, "请使用规范模块名", 1, "advice");
  if (!Array.isArray(t.capabilities) || t.capabilities.some((n) => !grants.has(n))) {
    e("MAN07", manifestName, "最小化声明 capabilities 数组，无权限填写 []");
    return /* @__PURE__ */ new Set();
  }
  return new Set(t.capabilities);
}
function scanEntry(t, e, n, o) {
  if (!/export\s+default\b|module\.exports\s*=/.test(e))
    o("JS01", t, "未识别入口导出，请在本地核对默认导出", 1, "local");
  for (const l of ["id", "version"]) {
    const c = new RegExp("(?:^|[,{])\\s*" + l + '\\s*:\\s*["\\x27]([^"\\x27]+)["\\x27]').exec(e);
    if (c && c[1] !== n[l])
      o("JS02", t, "核对入口与清单的 " + l, 1, "advice");
  }
}
function checkCode(t, e, n, o) {
  const l = (s) => 1 + (e.slice(0, s).match(/\n/g)?.length ?? 0);
  for (const s of CAPABILITY_SCAN_RULES) {
    if (n.has(s.cap))
      continue;
    const f = s.patterns.find((h) => h.test(e));
    if (f)
      o("CAP01", t, "移除不必要的调用或声明 " + s.cap, l(e.search(f)));
  }
  const c = e.search(/\b\w+Sync\s*\(/);
  if (c >= 0)
    o("IO01", t, "避免在消息回调内进行同步操作", l(c), "advice");
  const i = e.search(/\b(?:new\s+Buffer\s*\(|process\.binding\s*\()/);
  if (i >= 0)
    o("JS03", t, "改用稳定的 Node 公共接口", l(i), "advice");
  const r = e.split(/\r?\n/).filter((s) => s.trim());
  if (r.some((s) => s.length > 2e3) || r.length > 5 && e.length / r.length > 400)
    o("JS04", t, "请提交可审阅的未压缩源码");
}
function scanFile(t, e, n, o) {
  if (/(^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|node_modules(?:\/|$)|[^/]*\.(?:pem|key|p12|map|sqlite|log)$|config\.json$)/i.test(t))
    o("PKG02", t, "删除敏感文件、依赖目录或构建残留");
  if (/(^|\/)(?:package(?:-lock)?\.json|requirements\.txt)$/i.test(t))
    o("DEP01", t, "本机核对第三方依赖与安装行为，未执行安装", 1, "local");
  if (!/\.(?:[mc]?js|json|md|txt|ya?ml|toml|py|ts|html|css|sh)$/i.test(t))
    return;
  const l = new TextDecoder("utf-8", { fatal: true }).decode(e);
  for (const c of SECRET_LEAK_RULES) {
    const i = l.search(c.re);
    if (i >= 0)
      o("SEC01", t, "移除疑似凭据并轮换密钥", 1 + (l.slice(0, i).match(/\n/g)?.length ?? 0));
  }
  if (/\.[mc]?js$/i.test(t))
    checkCode(t, l, n, o);
}
function developerCheck(t, e = false) {
  const n = [];
  const o = (r, s, f, h = 1, u = "block") => {
    n.push({ rule: r, severity: u, file: cleanFile(s), line: h, fix: f });
  };
  const l = readManifest(t, o);
  const c = validateManifest(l, o);
  const i = entryNames.find((r) => t.has(r));
  if (!i)
    o("PKG03", "index.mjs", "请提供 index.mjs 或 index.js");
  else
    scanEntry(i, new TextDecoder().decode(t.get(i)), l, o);
  for (const [r, s] of t)
    scanFile(r, s, c, o);
  if (!e)
    o("LOCAL01", "*.js", "语法尚未检查，请在本机执行 npm run check", 1, "local");
  return {
    tool: sdkVersion,
    scope: "清单、源码静态模式与敏感文件。未验证行为、授权或兼容性。",
    files: t.size,
    blocked: n.some((r) => r.severity === "block"),
    findings: n
  };
}
function developerMarkdown(t) {
  return [
    "# 插件自检 " + t.tool,
    t.scope,
    "SHA-256 " + t.sha256,
    t.blocked ? "有阻断项" : "无已识别阻断项，仍须人工审阅",
    ...t.findings.map((e) => [e.rule, e.severity, e.file + "#" + e.line, e.fix].join(" · "))
  ].join("\n\n");
}
async function developerAudit(t, e) {
  if (!t.length || t.length > 500)
    throw Error("文件数超出范围");
  if (!e && (t.length !== 1 || t[0].size > 20 * 1024 * 1024))
    throw Error("压缩包超出范围");
  const n = e ? null : new Uint8Array(await t[0].arrayBuffer());
  const o = n ? await developerUnpack(n) : await developerDirectory(t);
  const l = n ? await developerDigest(n) : await developerDirectoryHash(o);
  const c = { ...developerCheck(o), sha256: l };
  return { json: JSON.stringify(c, null, 2), md: developerMarkdown(c) };
}
async function developerDirectoryHash(t) {
  const e = [];
  for (const n of Array.from(t.keys()).sort()) {
    e.push([n, await developerDigest(t.get(n))]);
  }
  return developerDigest(new TextEncoder().encode(JSON.stringify(e)));
}
self.onmessage = async (t) => {
  try {
    self.postMessage(await developerAudit(t.data.files, t.data.dir));
  } catch {
    self.postMessage({ error: "未完成检查。请核对路径、链接、重复项、编码、ZIP 完整性、格式与容量。" });
  }
};
