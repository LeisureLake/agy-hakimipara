import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../sidecars/wechat-bridge/bridge.mjs';
export * from '../../sidecars/wechat-bridge/bridge.mjs';
const here = fileURLToPath(import.meta.url);
function isEntry(file) {
    if (!file)
        return false;
    if (path.resolve(file) === here)
        return true;
    try {
        return fs.realpathSync(file) === fs.realpathSync(here);
    }
    catch {
        return false;
    }
}
if (isEntry(process.argv[1])) {
    try {
        await main();
    }
    catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
