import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
export function guardedHandler(contract, authorize, execute) {
    return async (raw, ...tail) => {
        let args;
        try {
            args = contract.decode(raw);
        }
        catch (error) {
            return { content: [{ type: 'text', text: `参数错误：${error.message}` }], isError: true };
        }
        const denied = authorize(args);
        if (denied)
            return denied;
        return execute(args, ...tail);
    };
}
export function createToolRegistry(sdk) {
    const registeredTools = new Map();
    function publish(name, description, contract, authorize, execute) {
        const guarded = guardedHandler(contract, authorize, execute);
        const registered = sdk.registerTool(name, { description, inputSchema: contract.inputSchema }, async (args, extra) => CallToolResultSchema.parse(await guarded(args, extra)));
        // A rejected SDK registration cannot replace the handler in the local registry.
        registeredTools.set(name, guarded);
        return registered;
    }
    return { registeredTools, publish };
}
