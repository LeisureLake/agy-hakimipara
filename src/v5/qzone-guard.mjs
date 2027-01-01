import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function permitted(call, { files, image }) {
    const args = call?.args || {};
    const local = file => typeof file === 'string' && path.isAbsolute(file) &&
        files.includes(path.resolve(file)) && fs.lstatSync(file).isFile();
    if (call?.name === 'read_file') {
        const paths = ['Path', 'AbsolutePath', 'path', 'file_path', 'filePath', 'TargetFile']
            .filter(k => Object.hasOwn(args, k));
        return paths.length === 1 && local(args[paths[0]]);
    }
    if (!image) return false;
    if (call?.name === 'invoke_subagent') return args.TypeName === 'image-generator';
    if (call?.name === 'generate_image') return (args.ImagePaths ?? []).every(local);
    return false;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    let allowed = false;
    try {
        let raw = '';
        process.stdin.setEncoding('utf8');
        for await (const part of process.stdin) raw += part;
        const policy = JSON.parse(fs.readFileSync(new URL('./policy.json', import.meta.url), 'utf8'));
        allowed = permitted(JSON.parse(raw).toolCall, policy);
    } catch { /* Malformed input is never authorized. */ }
    process.stdout.write(JSON.stringify(allowed ? { decision: 'allow' } :
        { decision: 'deny', reason: '空间任务禁止此操作，请停止重试。' }));
}
