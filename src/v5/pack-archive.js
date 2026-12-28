import zlib from 'node:zlib';
/** Both legacy pack formats depend on the order, PAX filenames and fixed timestamps for repeatable SHA-256 checksums. */
function formatPaxRecord(key, value) {
    const payload = `${key}=${value}\n`;
    let digits = String(Buffer.byteLength(payload, 'utf8') + 3).length;
    while (true) {
        const totalBytes = digits + 1 + Buffer.byteLength(payload, 'utf8');
        const actualDigits = String(totalBytes).length;
        if (actualDigits === digits) {
            return Buffer.from(`${totalBytes} ${payload}`, 'utf8');
        }
        digits = actualDigits;
    }
}
function writeTarOctal(buf, offset, length, value) {
    const str = Math.max(0, Number(value) || 0).toString(8);
    const padded = str.padStart(length - 1, '0').slice(-(length - 1));
    buf.write(padded, offset, length - 1, 'ascii');
    buf[offset + length - 1] = 0;
}
function buildUstarHeader({ name, size, typeFlag = '0', mode = 0o644, mtime = 0, }) {
    const hdr = Buffer.alloc(512, 0);
    const safeAsciiName = String(name || 'entry')
        .replace(/[^\x20-\x7e]/g, '_')
        .slice(0, 99);
    hdr.write(safeAsciiName, 0, Math.min(99, Buffer.byteLength(safeAsciiName, 'ascii')), 'ascii');
    writeTarOctal(hdr, 100, 8, mode);
    writeTarOctal(hdr, 108, 8, 0);
    writeTarOctal(hdr, 116, 8, 0);
    writeTarOctal(hdr, 124, 12, size);
    writeTarOctal(hdr, 136, 12, mtime);
    hdr.fill(0x20, 148, 156);
    hdr[156] = String(typeFlag || '0').charCodeAt(0);
    hdr.write('ustar\0', 257, 6, 'ascii');
    hdr.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1)
        sum += hdr[i];
    const chk = sum.toString(8).padStart(6, '0').slice(-6);
    hdr.write(chk, 148, 6, 'ascii');
    hdr[154] = 0;
    hdr[155] = 0x20;
    return hdr;
}
function padTo512(buf) {
    const rem = buf.length % 512;
    return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(512 - rem, 0)]);
}
export function appendPackFile(blocks, packId, idx, rel, body) {
    const entryPath = `${packId}/${rel}`;
    const paxPayload = Buffer.concat([
        formatPaxRecord('path', entryPath),
        formatPaxRecord('size', String(body.length)),
    ]);
    const paxHdr = buildUstarHeader({
        name: `PaxHeader/${packId}_${idx}`,
        size: paxPayload.length,
        typeFlag: 'x',
        mode: 0o644,
        mtime: 0,
    });
    const fileHdr = buildUstarHeader({
        name: `${packId}/file_${String(idx).padStart(4, '0')}`,
        size: body.length,
        typeFlag: '0',
        mode: 0o644,
        mtime: 0,
    });
    blocks.push(paxHdr, padTo512(paxPayload), fileHdr, padTo512(body));
}
export function compressPack(blocks) {
    return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]), { level: 9 });
}
