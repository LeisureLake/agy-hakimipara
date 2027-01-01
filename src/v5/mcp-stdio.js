// Only installed by a dedicated stdio entry. Keep live peers intact even when they
// share a parent or are quiet. The SDK listens for data/errors, but not EOF.
export function closeOnStdioEnd(server) {
    const input = process.stdin;
    const shutdown = () => {
        input.off('end', shutdown);
        input.off('close', shutdown);
        // Allow in-flight cleanup to drain normally. Fence orphaned handles in this child only.
        setTimeout(() => process.exit(process.exitCode ?? 0), 2500).unref();
        void server.close().catch(() => { process.exitCode = 1; });
    };
    if (input.readableEnded || input.destroyed)
        return shutdown();
    input.once('end', shutdown);
    input.once('close', shutdown);
}
