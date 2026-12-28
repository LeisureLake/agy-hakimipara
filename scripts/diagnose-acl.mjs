// 诊断：数据目录里哪些路径的 ACL 被切断了继承。
// 用法：
//   node scripts/diagnose-acl.mjs            # 只报告
//   node scripts/diagnose-acl.mjs --strict   # 发现"非预期"的收紧路径时以 1 退出
import fs from 'node:fs';
import path from 'node:path';
import { icacls, hasInheritedPermissionAce } from '../src/state-acl.mjs';
import { resolveDataDir } from '../src/runtime-paths.js';
const ROOT = resolveDataDir();
const STRICT = process.argv.includes('--strict');
const SKIP_DIRS = new Set(['node_modules', '.git', '.npm-cache']);
const INTENTIONAL = ['state', 'config.json'];
if (process.platform !== 'win32') {
    console.log('[diagnose-acl] 非 Windows：Windows ACL 无需诊断。');
    process.exit(0);
}
function aclOf(target) {
    const res = icacls([target], 10000);
    if (res.error)
        return { error: res.error };
    if (res.status !== 0)
        return { error: new Error(`icacls 退出码 ${res.status}`) };
    return { out: res.stdout ?? '' };
}
function isSevered(target) {
    const { out, error } = aclOf(target);
    if (error)
        return { unknown: error };
    return { severed: !hasInheritedPermissionAce(out) };
}
const severed = [];
const unreadable = [];
let spawnBlocked = false;
const walk = (dir, rel = '') => {
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return;
    }
    for (const e of entries) {
        if (SKIP_DIRS.has(e.name))
            continue;
        const abs = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        const st = isSevered(abs);
        if (st.unknown) {
            if (st.unknown.code === 'EPERM')
                spawnBlocked = true;
            unreadable.push(r);
            continue;
        }
        if (st.severed)
            severed.push({ rel: r, abs, isDir: e.isDirectory() });
        if (e.isDirectory())
            walk(abs, r);
    }
};
const rootState = isSevered(ROOT);
if (rootState.unknown?.code === 'EPERM')
    spawnBlocked = true;
console.log(`[diagnose-acl] 数据目录：${ROOT}`);
if (spawnBlocked) {
    console.log('[diagnose-acl] ⛔ 本进程无法以管道 stdio 拉起 icacls（EPERM），请在普通终端里运行。');
    process.exit(2);
}
walk(ROOT);
const isIntentional = (rel) => INTENTIONAL.some((p) => rel === p || rel.startsWith(`${p}/`));
const expected = severed.filter((s) => isIntentional(s.rel));
const unexpected = severed.filter((s) => !isIntentional(s.rel));
console.log(`\n=== 有意收紧（预期内） ===`);
console.log(`共 ${expected.length} 项。${expected.length ? '来源：src/state-acl.mjs（state/ 与 config.json）。' : ''}`);
for (const s of expected.slice(0, 6))
    console.log(`  ${s.rel}${s.isDir ? '/' : ''}`);
if (expected.length > 6)
    console.log(`  … 其余 ${expected.length - 6} 项`);
if (expected.length) {
    console.log('  ⛔ 不要对 state/ 与 config.json 执行 /inheritance:e，否则控制台令牌、OneBot 令牌与聊天记录将对本机其他登录用户可读。');
}
console.log(`\n=== 非预期收紧（应处理） ===`);
if (unexpected.length === 0) {
    console.log('  (无)');
}
else {
    for (const s of unexpected)
        console.log(`  ${s.rel}${s.isDir ? '/' : ''}`);
}
if (unreadable.length) {
    console.log(`\n=== ACL 读取失败（${unreadable.length} 项，已跳过） ===`);
    for (const r of unreadable.slice(0, 8))
        console.log(`  ${r}`);
}
process.exit(STRICT && unexpected.length > 0 ? 1 : 0);
