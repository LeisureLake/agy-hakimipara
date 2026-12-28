export function detectStickerMime(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4)
        return 'application/octet-stream';
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)
        return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
        return 'image/jpeg';
    if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii') === 'GIF87a')
        return 'image/gif';
    if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii') === 'GIF89a')
        return 'image/gif';
    if (buf.length >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP')
        return 'image/webp';
    return 'application/octet-stream';
}
