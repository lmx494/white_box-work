import { McpServer } from '@modelcontextprotocol/server';
import { WHITEBOX_TOOL_SPECS } from '../tools/specs.js';
function errResult(err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
        isError: true,
        content: [{ type: 'text', text: message }],
    };
}
/**
 * P5: Shared MCP Server exposing all code-enforced Whitebox workflow tools.
 * 工具定义统一在 src/tools/specs.ts，DSH 原生工具注册复用同一份。
 */
export function createWhiteboxMcpServer(options = {}) {
    const defaultWorkspace = options.workspaceRoot ?? process.cwd();
    const server = new McpServer({
        name: 'whitebox-workflow',
        version: '0.1.0',
    }, {
        capabilities: {
            tools: {},
        },
    });
    for (const spec of WHITEBOX_TOOL_SPECS) {
        server.registerTool(spec.name, {
            description: spec.description,
            inputSchema: spec.parameters,
        }, async (args) => {
            try {
                const { text, isError } = await spec.run(args, defaultWorkspace);
                return {
                    ...(isError ? { isError: true } : {}),
                    content: [{ type: 'text', text }],
                };
            }
            catch (err) {
                return errResult(err);
            }
        });
    }
    return server;
}
//# sourceMappingURL=server.js.map