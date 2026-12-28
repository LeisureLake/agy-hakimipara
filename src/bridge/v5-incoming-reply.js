export function createDirectReply({ readThroughSeqV2, sendToQQ, lastSendSucceeded, recordSentMessagesV2, acknowledgeMessagesV2, saveSocialV2State, }) {
    return function prepareDirectReply(key, st) {
        // Capture before any lookup or delivery can let another message arrive.
        const seq = readThroughSeqV2(st);
        function commit(text) {
            recordSentMessagesV2(key, [text]);
            acknowledgeMessagesV2(st, seq);
            saveSocialV2State({ key });
        }
        async function send(text, forwardMode) {
            let sent;
            try {
                sent = await sendToQQ(key, text, forwardMode ? { ai: false, forwardMode } : { ai: false });
            }
            catch {
                return false;
            }
            if (!sent || !lastSendSucceeded(key))
                return false;
            commit(text);
            return true;
        }
        return { send, commit };
    };
}
