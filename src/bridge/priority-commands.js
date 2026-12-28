import { extractForwardIds } from '../forward.js';
// Remote tasks and join requests have first refusal before ordinary slash commands.
export function createPriorityCommands({ remoteTaskRunner, joinRequestManager, handleAdminSlashCommand, }) {
    return async function handlePriorityCommands({ kind, id, event, cfg, prep }) {
        const { key, incomingChannel, plainContent, isOwner, roleState, quotedForwardIds, quoteTargetIsSelf, quotedMessageId = null, mediaList, } = prep;
        if (remoteTaskRunner) {
            const allForwardIdsPre = [
                ...new Set([...extractForwardIds(event.message ?? []), ...(quotedForwardIds || [])]),
            ];
            const hasReplySeg = Array.isArray(event.message) &&
                event.message.some((s) => s?.type === 'reply' && s?.data?.id != null);
            const quotedNonOwner = Boolean(hasReplySeg && !quoteTargetIsSelf && kind === 'group');
            const rtRes = await remoteTaskRunner.tryHandleIncomingMessage({
                key,
                kind,
                incomingChannel,
                userId: event.user_id,
                plainContent,
                isOwner,
                forwardIds: allForwardIdsPre,
                quotedNonOwner,
                quotedMessageId,
                hasMedia: Array.isArray(mediaList) && mediaList.length > 0,
                cfg,
            });
            if (rtRes?.handled) {
                return true;
            }
        }
        if (joinRequestManager) {
            const jrRes = await joinRequestManager.tryHandleIncomingOwnerCommand({
                key,
                kind,
                id,
                incomingChannel,
                userId: event.user_id,
                plainContent,
                rawSegments: event.message ?? [],
                isOwner,
            });
            if (jrRes?.handled) {
                return true;
            }
        }
        return handleAdminSlashCommand({
            key,
            kind,
            id,
            incomingChannel,
            plainContent,
            isOwner,
            roleState,
            cfg,
        });
    };
}
