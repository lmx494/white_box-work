import { McpServer } from '@modelcontextprotocol/server';
export interface CreateWhiteboxServerOptions {
    workspaceRoot?: string;
}
/**
 * P5: Shared MCP Server exposing all code-enforced Whitebox workflow tools.
 * 工具定义统一在 src/tools/specs.ts，DSH 原生工具注册复用同一份。
 */
export declare function createWhiteboxMcpServer(options?: CreateWhiteboxServerOptions): McpServer;
