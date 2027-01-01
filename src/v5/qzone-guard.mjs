// Standalone hook copied into a private, per-turn CLI workspace (PR #392).
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export function permitted(call, policy) {
    const args = call?.args ?? {};
    const local = (file) => typeof file === 'string' && path.isAbsolute(file) &&
        file === path.resolve(file) && policy.files.includes(file);
    if (call?.name === 'read_file') {
        const keys = ['Path', 'AbsolutePath', 'path', 'file_path', 'filePath', 'TargetFile'].filter(k => Object.hasOwn(args, k));
        return keys.length === 1 && local(args[keys[0]]);
    }
    if (policy.image !== true)
        return false;
    if (call?.name === 'invoke_subagent')
        return args.TypeName === 'image-generator';
    const refs = args.ImagePaths === undefined ? [] : args.ImagePaths;
    return call?.name === 'generate_image' && Array.isArray(refs) && refs.every(local);
}
async function authorize() {
    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const part of process.stdin) {
        raw += part;
        if (raw.length > 1048576)
            return false;
    }
    const policy = JSON.parse(await readFile(new URL('./policy.json', import.meta.url), 'utf8'));
    if (!Array.isArray(policy.files) || !permitted(JSON.parse(raw).toolCall, policy))
        return false;
    for (const file of policy.files) {
        const stat = await lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || await realpath(file) !== file)
            return false;
    }
    return true;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const ok = await authorize().catch(() => false);
    process.stdout.write(JSON.stringify(ok ? { decision: 'allow' } :
        { decision: 'deny', reason: '空间任务禁止此操作，请停止重试。' }));
}
