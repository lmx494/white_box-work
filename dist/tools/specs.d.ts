import { z } from 'zod';
/**
 * 宿主无关的 Whitebox 工具规格：MCP server 与 DSH 原生工具共用同一份
 * zod 参数 schema 与 handler，避免两份定义漂移。
 *
 * `run(args, fallbackWorkspace)` 返回 `{ text, isError? }`：
 * text 是给模型看的完整结果（指引前缀 + JSON），由各宿主适配层包成
 * 自己的内容格式。错误直接 throw，由适配层转成各自的错误结果。
 */
export interface WhiteboxToolSpec {
    name: string;
    description: string;
    /** zod object schema；MCP 侧直接作为 inputSchema，原生侧转 JSON Schema。 */
    parameters: z.ZodObject<z.ZodRawShape>;
    run: (args: Record<string, unknown>, fallbackWorkspace?: string) => Promise<{
        text: string;
        isError?: boolean;
    }>;
}
/** zod schema → 原生工具 parameters（JSON Schema）。 */
export declare function specJsonSchema(spec: WhiteboxToolSpec): Record<string, unknown>;
/** spec.parameters（zod object）→ 原生工具 parameters 属性映射。 */
export declare function specToNativeParameters(spec: WhiteboxToolSpec): Record<string, unknown>;
export declare const WHITEBOX_TOOL_SPECS: WhiteboxToolSpec[];
