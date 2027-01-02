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
export function developerPack(files) {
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
export async function developerUnpack(data) {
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
export async function developerDigest(data) {
    const digest = await crypto.subtle.digest('SHA-256', data.slice());
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}
export async function developerDirectory(files) {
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
