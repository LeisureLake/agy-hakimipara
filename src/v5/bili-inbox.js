import { fallbackChannel } from '../runtime-error-telemetry.js';
import { sniffImage } from '../media-normalize.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BiliAuthError, signWbi, API_ORIGIN, VC_ORIGIN, BV_RE, SAFE_MID_RE, atomicWriteSecretJson, readJsonSafe, readResponseExactJson, normalizeDmRow, IMAGE_MIME_MAP, IMAGE_SHORT_TYPE, } from '../bili/helpers-and-wbi.js';
import { discardResponse } from './bili-media.js';
function createSearch(options) {
    const { loadStoredCred, getNav, now, apiGetJson } = options;
    async function searchVideos(keyword, { page = 1, limit = 10 } = {}) {
        const kw = String(keyword || '').trim();
        if (!kw)
            throw new Error('搜索关键词不能为空');
        const cred = loadStoredCred();
        const nav = await getNav({ cred });
        if (!nav?.data?.wbi_img) {
            throw new Error(`无法获取 B 站 WBI 签名密钥：${nav?.message || '请先在控制台扫码登录 B 站账号'}`);
        }
        const pn = Math.max(1, Math.round(Number(page) || 1));
        const ps = Math.min(25, Math.max(1, Math.round(Number(limit) || 10)));
        const q = signWbi({ search_type: 'video', keyword: kw.slice(0, 80), page: pn, page_size: ps }, nav.data.wbi_img, now());
        const res = await apiGetJson(`${API_ORIGIN}/x/web-interface/wbi/search/type?${q}`, {
            cred,
            referer: 'https://search.bilibili.com/',
        });
        if (res?.code !== 0) {
            throw new Error(`搜索失败：${res?.message || `code=${res?.code}`}`);
        }
        const list = Array.isArray(res?.data?.result) ? res.data.result : [];
        return {
            ok: true,
            keyword: kw,
            page: pn,
            items: list.slice(0, ps).map((row) => ({
                bvid: String(row.bvid ?? ''),
                aid: String(row.aid ?? ''),
                title: String(row.title ?? '')
                    .replace(/<[^>]+>/g, '')
                    .trim(),
                author: String(row.author ?? ''),
                mid: String(row.mid ?? ''),
                play: Number(row.play ?? 0),
                danmaku: Number(row.video_review ?? row.danmaku ?? 0),
                duration: String(row.duration ?? ''),
                description: String(row.description ?? '').slice(0, 200),
                url: row.bvid ? `https://www.bilibili.com/video/${row.bvid}` : '',
            })),
        };
    }
    return searchVideos;
}
function createThreadResolver(options) {
    const { apiGetJson } = options;
    async function resolveCommentTextFromThread({ cred, businessId, oid, root, parent, mid, }) {
        if (!oid || !mid)
            return '';
        const replyType = [11, 17].includes(Number(businessId)) ? Number(businessId) : 1;
        const threadRoot = root && String(root) !== '0' ? String(root) : String(parent || '');
        if (!threadRoot)
            return '';
        const url = `${API_ORIGIN}/x/v2/reply/reply?type=${replyType}&oid=${encodeURIComponent(oid)}&root=${encodeURIComponent(threadRoot)}&ps=20&pn=1`;
        const res = await apiGetJson(url, { cred });
        if (res?.code !== 0 || !res?.data)
            return '';
        const list = [];
        if (res.data.root)
            list.push(res.data.root);
        if (Array.isArray(res.data.replies))
            list.push(...res.data.replies);
        const byUser = list.filter((r) => String(r?.mid ?? r?.member?.mid ?? '') === String(mid));
        if (!byUser.length)
            return '';
        const exactHit = parent
            ? byUser.find((r) => String(r?.rpid_str ?? r?.rpid ?? '') === String(parent)) ||
                [...byUser].reverse().find((r) => String(r?.parent_str ?? r?.parent ?? '') === String(parent))
            : null;
        const picked = exactHit || byUser[byUser.length - 1];
        return String(picked?.content?.message ?? '')
            .trim()
            .slice(0, 400);
    }
    return resolveCommentTextFromThread;
}
function createInboxReader(options, resolveCommentTextFromThread) {
    const { loadStoredCred, apiGetJson } = options;
    async function getInbox({ kind = 'all', limit = 15 } = {}) {
        const cred = loadStoredCred();
        if (!cred)
            throw new BiliAuthError('尚未连接 B 站账号，请先在控制台「B站接入」页扫码登录');
        const kinds = kind === 'reply' ? ['reply'] : kind === 'at' ? ['at'] : ['reply', 'at'];
        const items = [];
        for (const k of kinds) {
            const res = await apiGetJson(`${API_ORIGIN}/x/msgfeed/${k}?platform=web&build=0&mobi_app=web`, {
                cred,
            });
            if (res?.code !== 0) {
                throw new Error(`读取收件箱(${k})失败：${res?.message || `code=${res?.code}`}`);
            }
            const arr = Array.isArray(res?.data?.items) ? res.data.items : [];
            for (const it of arr) {
                const uri = String(it.item?.native_uri || it.item?.uri || '');
                let rootId = String(it.item?.root_id ?? '');
                if ((!rootId || rootId === '0') && k === 'at' && uri.includes('?')) {
                    try {
                        rootId = String(new URLSearchParams(uri.split('?')[1]).get('comment_root_id') || '');
                    }
                    catch (cause) {
                        fallbackChannel.publish('bili-client:lookup:getInbox.URLSearchParams', cause);
                    }
                }
                const oid = String(it.item?.subject_id ?? '');
                const parent = String(it.item?.source_id ?? '');
                const mid = String(it.user?.mid ?? '');
                const businessId = Number(it.item?.business_id ?? 1);
                let content = String(it.item?.source_content ?? '')
                    .trim()
                    .slice(0, 400);
                if (!content && oid && mid) {
                    try {
                        content = await resolveCommentTextFromThread({
                            cred,
                            businessId,
                            oid,
                            root: rootId,
                            parent,
                            mid,
                        });
                    }
                    catch (cause) {
                        fallbackChannel.publish('bili-client:fallback:getInbox.resolveCommentTextFromThread', cause);
                    }
                }
                items.push({
                    kind: k,
                    id: String(it.id ?? ''),
                    ts: Number(it.reply_time ?? it.at_time ?? 0),
                    timeText: it.reply_time || it.at_time
                        ? new Date(Number(it.reply_time || it.at_time) * 1000).toLocaleString('zh-CN', {
                            hour12: false,
                        })
                        : '',
                    mid,
                    uname: String(it.user?.nickname ?? ''),
                    content: content || '（请回读原帖评论楼层查看详情）',
                    targetTitle: String(it.item?.title ?? '')
                        .trim()
                        .slice(0, 160),
                    businessId,
                    oid,
                    root: rootId,
                    parent,
                    bvid: BV_RE.exec(uri)?.[1] || '',
                    uri: String(it.item?.uri ?? ''),
                });
            }
        }
        items.sort((a, b) => b.ts - a.ts);
        const maxItems = Math.min(40, Math.max(1, Number(limit) || 15));
        return { ok: true, count: Math.min(items.length, maxItems), items: items.slice(0, maxItems) };
    }
    return getInbox;
}
function createDmHistory(options) {
    const { loadStoredCred, getNav, assertNotBanned, now, buildHeaders, throttle, fetchImpl, handleBiliWriteOrPollFailure, banState, } = options;
    async function getDmHistory(talkerMid, { limit = 20 } = {}) {
        const mid = String(talkerMid || '').trim();
        if (!SAFE_MID_RE.test(mid))
            throw new Error('对方 B 站 UID 格式无效');
        const cred = loadStoredCred();
        if (!cred)
            throw new BiliAuthError('尚未连接 B 站账号，请先在控制台「B站接入」页扫码登录');
        const nav = await getNav({ cred });
        if (!nav?.data?.wbi_img) {
            throw new Error(`无法获取私信签名密钥：${nav?.message || '登录态可能已失效'}`);
        }
        assertNotBanned();
        const size = Math.min(50, Math.max(5, Number(limit) || 20));
        const q = signWbi({ talker_id: mid, session_type: 1, size, begin_seqno: 0 }, nav.data.wbi_img, now());
        const headers = await buildHeaders(cred, 'https://message.bilibili.com/');
        await throttle();
        const res = await fetchImpl(`${VC_ORIGIN}/svr_sync/v1/svr_sync/fetch_session_msgs?${q}`, {
            headers,
            signal: AbortSignal.timeout(20_000),
        });
        if (res.status === 412 || res.status === 429) {
            await discardResponse(res);
            handleBiliWriteOrPollFailure(res, null, '读取私信');
        }
        if (!res.ok) {
            await discardResponse(res);
            throw new Error(`读取私信失败（HTTP ${res.status}）`);
        }
        const body = await readResponseExactJson(res);
        handleBiliWriteOrPollFailure(res, body, '读取私信');
        if (body?.code !== 0) {
            throw new Error(`读取私信失败：${body?.message || `code=${body?.code}`}`);
        }
        banState.streak = 0;
        const rawList = Array.isArray(body?.data?.messages) ? body.data.messages : [];
        const normalized = rawList.map(normalizeDmRow);
        const withdrawnSet = new Set(normalized.filter((r) => r.type === 5 && r.withdrawnKey).map((r) => r.withdrawnKey));
        const visible = normalized
            .filter((r) => r.type !== 5 && !withdrawnSet.has(r.key))
            .sort((a, b) => a.ts - b.ts);
        return {
            ok: true,
            talkerMid: mid,
            selfMid: String(nav.data?.mid || cred.mid || ''),
            messages: visible.slice(-size),
        };
    }
    return getDmHistory;
}
async function readImageInput(filePath) {
    const remote = Buffer.isBuffer(filePath);
    const abs = remote ? '' : path.resolve(String(filePath || '').trim());
    const info = remote ? null : await fs.promises.stat(abs).catch(() => null);
    if (!remote && !info?.isFile()) {
        throw new Error(`图片文件不存在：${abs}`);
    }
    const ext = remote ? '.' + sniffImage(filePath)?.format : path.extname(abs).toLowerCase();
    if (!IMAGE_MIME_MAP[ext]) {
        throw new Error('仅支持上传 PNG / JPG / GIF / WEBP 图片');
    }
    if (info && info.size > 15 * 1024 * 1024)
        throw new Error('图片文件为空或超过 15MB 限制');
    const buf = remote ? filePath : await fs.promises.readFile(abs);
    if (!buf.length || buf.length > 15 * 1024 * 1024) {
        throw new Error('图片文件为空或超过 15MB 限制');
    }
    return { buf, ext, fileName: remote ? 'sticker' + ext : path.basename(abs) };
}
function createUploader(options) {
    const { loadStoredCred, picCacheFile, now, assertNotBanned, buildHeaders, throttle, fetchImpl, handleBiliWriteOrPollFailure, banState, } = options;
    async function uploadImage(filePath) {
        const { buf, ext, fileName } = await readImageInput(filePath);
        const cred = loadStoredCred();
        if (!cred)
            throw new BiliAuthError('尚未连接 B 站账号');
        const sha = crypto
            .createHash('sha256')
            .update(cred.sessdata.slice(0, 16))
            .update('\0')
            .update(buf)
            .digest('hex');
        const cache = readJsonSafe(picCacheFile(), {}) || {};
        const hit = cache[sha];
        if (hit && hit.at && now() - hit.at < 24 * 3600 * 1000 && hit.image_url) {
            return hit;
        }
        assertNotBanned();
        const headers = await buildHeaders(cred, 'https://t.bilibili.com/');
        const fd = new FormData();
        fd.append('csrf', cred.bili_jct);
        fd.append('file_up', new Blob([new Uint8Array(buf)], { type: IMAGE_MIME_MAP[ext] ?? '' }), fileName);
        fd.append('category', 'daily');
        fd.append('biz', 'new_dyn');
        await throttle();
        const res = await fetchImpl(`${API_ORIGIN}/x/dynamic/feed/draw/upload_bfs`, {
            method: 'POST',
            headers,
            body: fd,
            signal: AbortSignal.timeout(30_000),
        });
        if (res.status === 412 || res.status === 429) {
            await discardResponse(res);
            handleBiliWriteOrPollFailure(res, null, '上传图片至 B 站');
        }
        const j = await readResponseExactJson(res).catch(() => ({}));
        handleBiliWriteOrPollFailure(res, j, '上传图片至 B 站');
        if (!res.ok || j?.code !== 0 || !j?.data?.image_url) {
            throw new Error(`上传图片至 B 站失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
        }
        banState.streak = 0;
        const imgUrl = String(j.data.image_url).replace(/^http:\/\//i, 'https://');
        const record = {
            at: now(),
            image_url: imgUrl,
            image_width: Number(j.data.image_width) || 240,
            image_height: Number(j.data.image_height) || 240,
            img_size: Number(j.data.img_size) || Math.ceil(buf.length / 1024),
            bytes: buf.length,
            imageType: IMAGE_SHORT_TYPE[ext] || 'png',
        };
        cache[sha] = record;
        const keys = Object.keys(cache);
        if (keys.length > 100) {
            for (const k of keys.slice(0, keys.length - 100))
                delete cache[k];
        }
        atomicWriteSecretJson(picCacheFile(), cache);
        return record;
    }
    return uploadImage;
}
function createDmSender(options, uploadImage) {
    const { loadStoredCred, getNav, buildHeaders, getStableDevId, now, assertNotBanned, throttle, fetchImpl, handleBiliWriteOrPollFailure, banState, } = options;
    async function sendDm({ toMid, text = '', imagePath = '', allowedMids = null, } = {}) {
        const receiver = String(toMid || '').trim();
        if (!SAFE_MID_RE.test(receiver)) {
            throw new Error('收信人 B 站 UID 格式无效');
        }
        if (Array.isArray(allowedMids)) {
            const allowSet = new Set(allowedMids.map((x) => String(x || '').trim()).filter(Boolean));
            if (!allowSet.has(receiver)) {
                throw new Error(`安全白名单拦截：目标 UID (${receiver}) 不在已授权的 B 站私信白名单内`);
            }
        }
        const msgText = String(text || '').trim();
        const imgPath = Buffer.isBuffer(imagePath) ? imagePath : String(imagePath || '').trim();
        if (!msgText && !imgPath) {
            throw new Error('私信文字与图片不能同时为空');
        }
        if (msgText.length > 500) {
            throw new Error(`私信单条不能超过 500 字（当前 ${msgText.length} 字）`);
        }
        const cred = loadStoredCred();
        if (!cred)
            throw new BiliAuthError('尚未连接 B 站账号，请先扫码登录');
        const nav = await getNav({ cred });
        const senderMid = String(nav?.data?.mid || cred.mid || '');
        if (!SAFE_MID_RE.test(senderMid)) {
            throw new BiliAuthError('B站登录态已失效，请重新扫码登录');
        }
        if (senderMid === receiver) {
            throw new Error('B站不支持给当前登录账号自己发送私信，请填写你自己的另一个主人 UID');
        }
        const headers = {
            ...(await buildHeaders(cred, 'https://message.bilibili.com/')),
            origin: 'https://message.bilibili.com',
            'content-type': 'application/x-www-form-urlencoded',
        };
        const devId = getStableDevId();
        const receipts = [];
        const postSingleMsg = async (msgType, contentJson) => {
            const form = new URLSearchParams();
            form.set('msg[sender_uid]', senderMid);
            form.set('msg[receiver_id]', receiver);
            form.set('msg[receiver_type]', '1');
            form.set('msg[msg_type]', String(msgType));
            form.set('msg[msg_status]', '0');
            form.set('msg[timestamp]', String(Math.floor(now() / 1000)));
            form.set('msg[dev_id]', devId);
            form.set('msg[new_face_version]', '1');
            form.set('msg[content]', contentJson);
            form.set('csrf', cred.bili_jct);
            form.set('csrf_token', cred.bili_jct);
            assertNotBanned();
            await throttle();
            const res = await fetchImpl(`${VC_ORIGIN}/web_im/v1/web_im/send_msg`, {
                method: 'POST',
                headers,
                body: form.toString(),
                signal: AbortSignal.timeout(20_000),
            });
            if (res.status === 412 || res.status === 429) {
                await discardResponse(res);
                handleBiliWriteOrPollFailure(res, null, 'B站私信发送');
            }
            const j = await readResponseExactJson(res).catch(() => ({}));
            handleBiliWriteOrPollFailure(res, j, 'B站私信发送');
            if (!res.ok || j?.code !== 0) {
                throw new Error(`B站私信发送失败：${j?.message || `HTTP ${res.status} code=${j?.code}`}`);
            }
            banState.streak = 0;
            return String(j?.data?.msg_key ?? j?.data?.msg_seqno ?? 'ok');
        };
        if (msgText) {
            receipts.push(await postSingleMsg(1, JSON.stringify({ content: msgText })));
        }
        if (imgPath) {
            const pic = await uploadImage(imgPath);
            receipts.push(await postSingleMsg(2, JSON.stringify({
                url: pic.image_url,
                width: pic.image_width,
                height: pic.image_height,
                imageType: pic.imageType,
                original: 1,
                size: pic.bytes,
            })));
        }
        return {
            ok: true,
            senderMid,
            toMid: receiver,
            receipts,
        };
    }
    return sendDm;
}
export function createBiliInbox(options) {
    const searchVideos = createSearch(options);
    const getInbox = createInboxReader(options, createThreadResolver(options));
    const getDmHistory = createDmHistory(options);
    const uploadImage = createUploader(options);
    const sendDm = createDmSender(options, uploadImage);
    return { searchVideos, getInbox, getDmHistory, uploadImage, sendDm };
}
