import path from 'node:path';
import fs from 'node:fs';
function parsePaxHeaderRecords(buf) {
    const out = {};
    let pos = 0;
    while (pos < buf.length) {
        const sp = buf.indexOf(0x20, pos);
        if (sp <= pos)
            break;
        const lenStr = buf.subarray(pos, sp).toString('ascii').trim();
        const recLen = parseInt(lenStr, 10);
        if (!Number.isInteger(recLen) || recLen <= sp - pos + 1 || pos + recLen > buf.length) {
            break;
        }
        let recEnd = pos + recLen;
        if (buf[recEnd - 1] === 0x0a)
            recEnd -= 1;
        const kvStr = buf.subarray(sp + 1, recEnd).toString('utf8');
        const eq = kvStr.indexOf('=');
        if (eq > 0) {
            out[kvStr.slice(0, eq)] = kvStr.slice(eq + 1);
        }
        pos += recLen;
    }
    return out;
}
function readTarString(block, start, length) {
    const slice = block.subarray(start, start + length);
    const nul = slice.indexOf(0);
    return (nul >= 0 ? slice.subarray(0, nul) : slice).toString('utf8');
}
function readTarOctalOrBinarySize(block, start, length) {
    const first = block[start];
    if ((first & 0x80) !== 0) {
        let val = 0n;
        for (let i = start + 1; i < start + length; i += 1) {
            val = (val << 8n) | BigInt(block[i]);
        }
        return Number(val);
    }
    const s = readTarString(block, start, length).trim();
    if (!s)
        return 0;
    const parsed = parseInt(s, 8);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
export function extractTarEntriesSync(tarBuf, destDir, stripComponents) {
    const rootResolved = path.resolve(destDir);
    fs.mkdirSync(rootResolved, { recursive: true });
    let offset = 0;
    let globalPax = {};
    let nextPax = null;
    let nextGnuLongPath = '';
    let extractedFiles = 0;
    while (offset + 512 <= tarBuf.length) {
        const header = tarBuf.subarray(offset, offset + 512);
        offset += 512;
        let allZero = true;
        for (let i = 0; i < 512; i += 1) {
            if (header[i] !== 0) {
                allZero = false;
                break;
            }
        }
        if (allZero)
            continue;
        const typeByte = header[156];
        const typeFlag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
        let size = readTarOctalOrBinarySize(header, 124, 12);
        if (nextPax && nextPax.size !== undefined) {
            const paxSize = parseInt(String(nextPax.size).trim(), 10);
            if (Number.isFinite(paxSize) && paxSize >= 0)
                size = paxSize;
        }
        const dataStart = offset;
        if (dataStart + size > tarBuf.length) {
            throw new Error(`更新包归档不完整或已被截断 (offset=${dataStart}, size=${size}, total=${tarBuf.length})`);
        }
        const body = tarBuf.subarray(dataStart, dataStart + size);
        const paddedBytes = Math.ceil(size / 512) * 512;
        offset += paddedBytes;
        // POSIX PAX 扩展头（GitHub codeload 用 'g' 存 commit SHA，用 'x' 存 UTF-8 中文/Emoji 长路径）
        if (typeFlag === 'g') {
            globalPax = { ...globalPax, ...parsePaxHeaderRecords(body) };
            continue;
        }
        if (typeFlag === 'x') {
            nextPax = parsePaxHeaderRecords(body);
            continue;
        }
        if (typeFlag === 'L') {
            const nul = body.indexOf(0);
            nextGnuLongPath = (nul >= 0 ? body.subarray(0, nul) : body).toString('utf8');
            continue;
        }
        const ustarName = readTarString(header, 0, 100);
        const magic = readTarString(header, 257, 6);
        const ustarPrefix = magic.startsWith('ustar') ? readTarString(header, 345, 155) : '';
        const baseEntryPath = ustarPrefix ? `${ustarPrefix}/${ustarName}` : ustarName;
        const rawPath = (nextPax && nextPax.path) || nextGnuLongPath || globalPax.path || baseEntryPath;
        nextPax = null;
        nextGnuLongPath = '';
        const normalized = String(rawPath || '')
            .replace(/\\/g, '/')
            .replace(/^\/+/, '');
        if (!normalized)
            continue;
        const rawSegs = normalized.split('/').filter(Boolean);
        if (rawSegs.length <= stripComponents)
            continue;
        const relSegs = rawSegs.slice(stripComponents);
        if (relSegs.some((seg) => seg === '.' || seg === '..' || /[\u0000-\u001f]/.test(seg))) {
            throw new Error(`更新包内包含不安全路径段: ${normalized}`);
        }
        const targetPath = path.resolve(rootResolved, ...relSegs);
        const relCheck = path.relative(rootResolved, targetPath);
        if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            throw new Error(`拒绝越界解包路径: ${normalized}`);
        }
        if (typeFlag === '5') {
            fs.mkdirSync(targetPath, { recursive: true });
        }
        else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '7') {
            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, body);
            extractedFiles += 1;
        }
    }
    return { extractedFiles };
}
