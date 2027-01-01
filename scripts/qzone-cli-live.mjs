// Real CLI, synthetic materials, in-memory QQ client. No QQ network calls.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createQzonePosting } from '../src/bridge/v5-companion-qzone.js';
import { createQzoneBrowseRunner } from '../src/bridge/companion-and-slow-runtime.js';
import { normalizeQzoneConfig } from '../src/qzone-client.js';
import { looksLikeImageBuffer } from '../src/safe-fetch.js';
import { judgeQzone, qzoneMain } from '../src/v5/qzone-media.js';

if (!process.argv.includes('--live')) {
    console.log('Skip live AGY calls. Pass --live to use local CLI quota.');
    process.exit(0);
}
const ROOT = await fs.mkdtemp(path.join(os.tmpdir(), 'qzone-live-'));
const agy = { backendMode: 'agy-cli', model: process.env.QZONE_TEST_MODEL || 'gemini-4-neon-low' };
const qzone = normalizeQzoneConfig({
    enabled: true, postAgent: true, postNativeImage: true, postImageMode: 'dynamic',
    browseMain: true, autoBrowseEnabled: true, commentProbability: 1,
});
const ports = {
    ROOT, STATE_DIR: ROOT, log: console.log, getCfg: () => ({ agy, qzone }),
    getSocialV2: () => ({ paused: false }), readRoleState: () => ({ role: '小米' }),
    getSelfUserId: () => '10001', currentRoleHintV2: () => '喜欢园艺和绘画',
    getSemanticAux: () => { throw Error('Unexpected auxiliary model'); },
};
let draft, history;
const client = {
    getLedgerSummary: () => ({ interactions: 0 }),
    publishEmotion: async input => { draft = input; return { ok: true }; },
    listFriendFeeds: async () => ({ ok: true, selfUin: '10001', feeds: [
        { tid: 'test_1', uin: '20001', content: '今天种的薄荷发芽啦，春天真好！' },
    ] }),
    browseHistory: { append: run => { history = run; } },
    hasSeenFeed: () => false, markFeedSeen() {},
    validateOutboundQzoneText: text => ({ ok: true, text }),
    likeFeed: async () => ({ ok: true }), commentFeed: async () => ({ ok: true }),
};
try {
    const browse = createQzoneBrowseRunner({ ...ports, qzoneClient: client });
    const result = await browse({ force: true, rng: () => 0 });
    console.log('Browse', result, history?.items[0]?.llm);
    assert.equal(result.inspected, 1);
    assert.equal(history.summary.errors, 0);
    const { runAutonomousQzonePost } = createQzonePosting(ports, client, {}, {
        getCurrentSlot: () => ({ activity: '给窗台上的薄荷浇水', mood: '轻松', scene: '春天的清晨' }),
    });
    const post = await runAutonomousQzonePost({ force: true });
    console.log('Draft', post, draft);
    assert.ok(post.ok && draft.content && draft.imagePaths.length === 1);
    const buffer = await fs.readFile(draft.imagePaths[0]);
    assert.ok(looksLikeImageBuffer(buffer));
    if (process.env.QZONE_TEST_OUTPUT) await fs.writeFile(process.env.QZONE_TEST_OUTPUT, buffer, { flag: 'wx' });
    const vision = await judgeQzone(qzoneMain(agy, ROOT), {
        systemPrompt: '请只返回严格 JSON，decision 为 like 或 skip，reason 为画面描述。',
        userPrompt: '这张图画了什么？', images: [{ data: buffer.toString('base64') }],
    }, true, () => true);
    console.log('Vision', vision);
    assert.ok(vision.data.reason && ['like', 'skip'].includes(vision.data.decision));
} finally {
    await fs.rm(ROOT, { recursive: true, force: true });
}
