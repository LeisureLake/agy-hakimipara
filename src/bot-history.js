import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
export function botHistoryStore(dir, writeJson) {
    const file = (key) => path.join(dir, key + '-chat-history.json');
    // A new account or narrower permissions must never surface older conversations.
    function scope({ token, dm, users, groups, guilds, ownerUser, ownerQQ }) {
        return createHash('sha256')
            .update(JSON.stringify([token, dm, users, groups, guilds, ownerUser, ownerQQ]))
            .digest('hex');
    }
    return {
        clear(key) {
            fs.rmSync(file(key), { force: true });
        },
        read(key, config) {
            if (!fs.existsSync(file(key)))
                return [];
            const data = JSON.parse(fs.readFileSync(file(key), 'utf8'));
            if (data.scope !== scope(config)) {
                this.clear(key);
                return [];
            }
            return data.rows;
        },
        write(key, config, rows) {
            writeJson(file(key), { scope: scope(config), rows });
        },
    };
}
