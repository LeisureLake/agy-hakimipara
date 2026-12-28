import { selectHybridMemories, fuseRrfAndMmr } from '../src/bm25-search.js';
import { resolvePrivateFastMergeWaitMs, resolveSmartDirectMergeWaitMs, } from '../src/message-merge.js';
const queryText = '周末你还记得我们上个月在河边一起讨论的那台夜景摄影相机叫什么名字吗？';
const items = Array.from({ length: 48 }, (_, id) => ({
    id,
    content: '周末摄影相机 夜景构图 河边散步 ' + id + ' 旅行随记和拍照技巧',
}));
const getDocumentKey = (x) => x;
function measure(fn) {
    const times = [];
    for (let i = 0; i < 220; i++) {
        const start = performance.now();
        fn();
        if (i >= 20)
            times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { p50: times[99].toFixed(3), p95: times[189].toFixed(3) };
}
for (const cached of [false, true]) {
    const opts = { limit: 8, queryText, ...(cached ? { getDocumentKey } : {}) };
    console.log({
        cached,
        contextMs: measure(() => selectHybridMemories(items, opts)),
        fusionMs: measure(() => fuseRrfAndMmr([{ items }], opts)),
    });
}
const opts = {
    lastMessageText: queryText,
    smartMerge: true,
    adaptiveQuestions: true,
    punctFastMs: 220,
};
console.log({
    privateMs: resolvePrivateFastMergeWaitMs(opts),
    atMs: resolveSmartDirectMergeWaitMs({ ...opts, isGroup: true, reason: 'atMention' }),
});
