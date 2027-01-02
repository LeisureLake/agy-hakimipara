import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { detectRefImageMime } from '../ref-image-lib.js';
import { extractRoleMetadata, parseRoleFrontmatter, ROLE_FRONTMATTER_FIELD_ORDER, sanitizeAvatarFileName, serializeRoleFrontmatter, } from '../role-card.js';
import { ASSET_TIMEOUT_MS, MAX_CARD_MARKDOWN_BYTES, MAX_REDIRECT_HOPS, REDIRECT_STATUSES, sha256Hex, makeMarketError, isInsideDir, validateSoulMarketUrl, detectAndValidateRoleAvatar, } from './soul-market-policy.js';
function createAssetDownloader(fetchImpl) {
    async function fetchBoundedBytes(rawUrl, { maxBytes = MAX_CARD_MARKDOWN_BYTES, timeoutMs = ASSET_TIMEOUT_MS, headers = {}, allowedHosts = null, } = {}) {
        let currentUrl = validateSoulMarketUrl(rawUrl, { allowedHosts });
        for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(new Error(`请求超时 (${timeoutMs}ms)`)), timeoutMs);
            timer.unref?.();
            let resp;
            try {
                resp = await fetchImpl(currentUrl, {
                    method: 'GET',
                    headers: {
                        'user-agent': 'agy-hakimipara-soul-market/4.0.6',
                        ...headers,
                    },
                    redirect: 'manual',
                    signal: ac.signal,
                });
            }
            finally {
                clearTimeout(timer);
            }
            if (resp && REDIRECT_STATUSES.has(resp.status)) {
                const loc = resp.headers?.get?.('location') || '';
                try {
                    await resp.body?.cancel?.();
                }
                catch (cause) {
                    fallbackChannel.publish('soul-market:cleanup:fetchBoundedBytes.cancel', cause);
                }
                if (!loc)
                    throw makeMarketError('ERR_BAD_REDIRECT', `HTTP ${resp.status} 重定向缺少 Location`, 502);
                if (hop === MAX_REDIRECT_HOPS)
                    throw makeMarketError('ERR_TOO_MANY_REDIRECTS', '重定向次数超出上限', 502);
                const resolvedNext = new URL(loc, currentUrl).toString();
                currentUrl = validateSoulMarketUrl(resolvedNext, { allowedHosts });
                continue;
            }
            if (resp.status === 304) {
                await resp.body?.cancel?.().catch(() => {});
                return { status: 304, buffer: Buffer.alloc(0), headers: resp.headers, finalUrl: currentUrl };
            }
            if (!resp.ok) {
                await resp.body?.cancel?.().catch(() => {});
                throw makeMarketError('ERR_HTTP_STATUS', `远程返回 HTTP ${resp.status}`, resp.status === 404 ? 404 : 502);
            }
            const cl = Number(resp.headers?.get?.('content-length'));
            if (Number.isFinite(cl) && cl > maxBytes) {
                try {
                    await resp.body?.cancel?.();
                }
                catch (cause) {
                    fallbackChannel.publish('soul-market:cleanup:fetchBoundedBytes.cancel', cause);
                }
                throw makeMarketError('ERR_PAYLOAD_TOO_LARGE', `远程文件超出上限 (${cl} > ${maxBytes} B)`, 413);
            }
            const chunks = [];
            let total = 0;
            if (resp.body && typeof resp.body.getReader === 'function') {
                const reader = resp.body.getReader();
                while (true) {
                    const { done, value } = await reader.read();
                    if (done)
                        break;
                    const b = Buffer.from(value);
                    total += b.length;
                    if (total > maxBytes) {
                        try {
                            await reader.cancel();
                        }
                        catch (cause) {
                            fallbackChannel.publish('soul-market:cleanup:fetchBoundedBytes.cancel', cause);
                        }
                        throw makeMarketError('ERR_PAYLOAD_TOO_LARGE', `传输字节超出安全上限 (${total} > ${maxBytes} B)`, 413);
                    }
                    chunks.push(b);
                }
            }
            else {
                const ab = await resp.arrayBuffer();
                const b = Buffer.from(ab);
                if (b.length > maxBytes) {
                    throw makeMarketError('ERR_PAYLOAD_TOO_LARGE', `文件超出安全上限 (${b.length} > ${maxBytes} B)`, 413);
                }
                chunks.push(b);
            }
            return {
                status: resp.status,
                buffer: Buffer.concat(chunks),
                headers: resp.headers,
                finalUrl: currentUrl,
            };
        }
        throw makeMarketError('ERR_TOO_MANY_REDIRECTS', '重定向次数超出上限', 502);
    }
    return fetchBoundedBytes;
}
function createAvatarStorage({ fetchImpl, avatarsDir, rolesDir, validateRoleName, readRoleContent, }) {
    const fetchBoundedBytes = createAssetDownloader(fetchImpl);
    function resolveRoleAvatarFilePath(avatarFileName) {
        const safe = sanitizeAvatarFileName(avatarFileName);
        if (!safe)
            return '';
        const abs = path.resolve(avatarsDir, safe);
        return isInsideDir(avatarsDir, abs) ? abs : '';
    }
    function readRoleAvatar(roleName) {
        const cleanRole = validateRoleName(roleName ?? '');
        const roleFile = path.join(rolesDir, `${cleanRole}.md`);
        if (!fs.existsSync(roleFile))
            return null;
        const raw = readRoleContent(cleanRole);
        const meta = extractRoleMetadata(raw, cleanRole);
        if (!meta.avatar)
            return null;
        const avatarPath = resolveRoleAvatarFilePath(meta.avatar);
        if (!avatarPath || !fs.existsSync(avatarPath))
            return null;
        const buffer = fs.readFileSync(avatarPath);
        const info = detectAndValidateRoleAvatar(buffer, meta.avatar);
        return {
            role: cleanRole,
            fileName: meta.avatar,
            filePath: avatarPath,
            buffer,
            mimeType: info.mimeType,
            isRaster: info.isRaster,
            meta,
        };
    }
    function storeAvatarBytes(buf, hintFileName = '') {
        const info = detectAndValidateRoleAvatar(buf, hintFileName);
        const digest = sha256Hex(buf);
        const fileName = `role_av_${digest.slice(0, 16)}${info.ext}`;
        fs.mkdirSync(avatarsDir, { recursive: true });
        const absPath = path.join(avatarsDir, fileName);
        if (!fs.existsSync(absPath)) {
            const tmp = `${absPath}.${process.pid}.${Date.now()}.tmp`;
            fs.writeFileSync(tmp, buf);
            fs.renameSync(tmp, absPath);
        }
        return {
            fileName,
            filePath: absPath,
            sha256: digest,
            mimeType: info.mimeType,
            isRaster: info.isRaster,
            bytes: buf.length,
        };
    }
    return { fetchBoundedBytes, resolveRoleAvatarFilePath, readRoleAvatar, storeAvatarBytes };
}
function createSelfRefSync({ refImageStore, validateRoleName }, { readRoleAvatar }) {
    /**
     * 将指定角色卡的头像（或传入的二进制图片）一键同步到生图工作室的「⭐本人」主设参考图。
     */
    function syncRoleAvatarToSelfRef({ roleName, avatarBuffer = null, avatarFileName = '', roleMeta = null, } = {}) {
        if (!refImageStore || typeof refImageStore.add !== 'function') {
            throw makeMarketError('ERR_STUDIO_UNAVAILABLE', '生图工作室参考图库尚未初始化', 503);
        }
        const cleanRole = validateRoleName(roleName ?? '');
        let buf = avatarBuffer;
        let fileName = avatarFileName;
        let meta = roleMeta;
        if (!Buffer.isBuffer(buf) || buf.length === 0) {
            const loaded = readRoleAvatar(cleanRole);
            if (!loaded) {
                throw makeMarketError('ERR_NO_ROLE_AVATAR', `角色「${cleanRole}」尚未绑定头像文件`, 404);
            }
            buf = loaded.buffer;
            fileName = loaded.fileName;
            meta = loaded.meta;
        }
        const rasterMime = detectRefImageMime(buf);
        if (!rasterMime) {
            throw makeMarketError('ERR_AVATAR_NOT_RASTER', '生图工作室「⭐本人」参考图仅支持 PNG / JPEG / WebP 位图头像（暂不支持纯矢量 SVG）', 400);
        }
        const displayName = meta?.name && meta.name !== cleanRole ? `${cleanRole}（${meta.name}）` : cleanRole;
        const roleTagMarker = `role-self:${cleanRole}`;
        const desiredTags = [
            '本人',
            cleanRole,
            ...(meta?.name && meta.name !== cleanRole ? [meta.name] : []),
            roleTagMarker,
        ];
        const creditParts = [
            `由角色卡「${cleanRole}」同步的 ⭐本人 外貌主设参考图`,
            meta?.avatarCredit ? `署名: ${meta.avatarCredit}` : '',
        ].filter(Boolean);
        const noteText = creditParts.join(' · ').slice(0, 220);
        // 若参考图库已有同一角色且字节 SHA-256 完全一致的参考图，直接复用并置为 ⭐本人，避免重复堆文件
        const targetHash = sha256Hex(buf);
        const existingList = typeof refImageStore.list === 'function' ? refImageStore.list() : [];
        for (const item of existingList) {
            if (!item || item.missing)
                continue;
            try {
                const rb = refImageStore.readFileBuffer?.(item.id);
                if (rb?.buffer && sha256Hex(rb.buffer) === targetHash) {
                    const mergedTags = [...new Set([...(Array.isArray(item.tags) ? item.tags : []), ...desiredTags])];
                    const updated = refImageStore.update(item.id, {
                        name: `${displayName} · 本人主设`,
                        category: 'character',
                        isSelf: true,
                        enabled: true,
                        priority: Math.max(80, Number(item.priority) || 80),
                        tags: mergedTags,
                        note: noteText,
                    });
                    return { reused: true, entry: updated };
                }
            }
            catch (cause) {
                fallbackChannel.publish('soul-market:write:syncRoleAvatarToSelfRef.update', cause);
            }
        }
        const created = refImageStore.add({
            name: `${displayName} · 本人主设`,
            category: 'character',
            isSelf: true,
            enabled: true,
            priority: 90,
            tags: desiredTags,
            note: noteText,
            dataBase64: buf.toString('base64'),
            fileName: fileName || `${cleanRole}.webp`,
        });
        return { reused: false, entry: created };
    }
    return syncRoleAvatarToSelfRef;
}
export function createMarketAssets(options) {
    const { rolesDir, validateRoleName, readRoleContent, validateRoleContent, writeRoleContent } = options;
    const storage = createAvatarStorage(options);
    const { storeAvatarBytes } = storage;
    const syncRoleAvatarToSelfRef = createSelfRefSync(options, storage); /**
     * 为已有本地角色上传或更新专属头像（自动写入该角色卡 YAML Frontmatter，并可选同步为生图 ⭐本人参考图）。
     */
    function uploadRoleAvatar({ roleName, dataBase64, fileName = '', avatarCredit = undefined, syncSelfRef = false, } = {}) {
        const cleanRole = validateRoleName(roleName ?? '');
        const roleFile = path.join(rolesDir, `${cleanRole}.md`);
        if (!fs.existsSync(roleFile)) {
            throw makeMarketError('ERR_ROLE_NOT_FOUND', `角色「${cleanRole}」不存在`, 404);
        }
        const stripped = String(dataBase64 ?? '')
            .trim()
            .replace(/^data:[^;]+;base64,/i, '');
        if (!stripped)
            throw makeMarketError('ERR_MISSING_IMAGE', '缺少头像 Base64 数据', 400);
        const buf = Buffer.from(stripped, 'base64');
        const stored = storeAvatarBytes(buf, fileName);
        const prevRaw = readRoleContent(cleanRole);
        const parsed = parseRoleFrontmatter(prevRaw);
        const curMeta = extractRoleMetadata(prevRaw, cleanRole);
        const nextFm = {
            ...(parsed.hasFrontmatter ? parsed.meta : { schemaVersion: 1, kind: 'character', name: cleanRole }),
            avatar: stored.fileName,
            ...(avatarCredit !== undefined
                ? avatarCredit
                    ? { avatarCredit: String(avatarCredit).slice(0, 160) }
                    : {}
                : curMeta.avatarCredit
                    ? { avatarCredit: curMeta.avatarCredit }
                    : {}),
            updatedAt: new Date().toISOString(),
        };
        const nextDoc = validateRoleContent(serializeRoleFrontmatter(nextFm, parsed.body, ROLE_FRONTMATTER_FIELD_ORDER));
        writeRoleContent(cleanRole, nextDoc);
        let selfRefSync = null;
        if (syncSelfRef && stored.isRaster) {
            const res = syncRoleAvatarToSelfRef({
                roleName: cleanRole,
                avatarBuffer: buf,
                avatarFileName: stored.fileName,
                roleMeta: extractRoleMetadata(nextDoc, cleanRole),
            });
            selfRefSync = {
                synced: true,
                reused: res.reused,
                refId: res.entry?.id || '',
                refName: res.entry?.name || '',
            };
        }
        return {
            ok: true,
            role: cleanRole,
            avatarFile: stored.fileName,
            mimeType: stored.mimeType,
            bytes: stored.bytes,
            selfRefSync,
        };
    }
    return { ...storage, syncRoleAvatarToSelfRef, uploadRoleAvatar };
}
