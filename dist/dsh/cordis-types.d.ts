/**
 * Structural TypeScript interfaces matching DeepSeek Harness (`@deepseek-ai/cordis`,
 * `@deepseek-ai/dsh-commands`, `@deepseek-ai/dsh-tools`) so the plugin compiles cleanly
 * standalone while integrating directly into DSH via `cordis.patch.yml`.
 */
export interface DshCommandInvocation {
    rawInput: string;
    agent?: unknown;
    attachments?: unknown[];
}
export interface DshCommandResult {
    kind: 'success' | 'error' | 'info';
    text: string;
}
export interface DshCommandDefinition {
    name: string;
    description: string;
    input?: {
        hint?: string;
        attachments?: boolean;
    };
    handler: (invocation: DshCommandInvocation) => DshCommandResult | Promise<DshCommandResult>;
}
export interface DshCommandsService {
    register(command: DshCommandDefinition): () => void;
}
export interface DshToolPreExecuteContext {
    toolName: string;
    args: Record<string, unknown>;
    workspaceRoot?: string;
    deny?: (reason: string) => void;
}
export interface DshAgentMessagePayload {
    role: 'user' | 'assistant' | 'system' | 'tool';
    content: string;
    workspaceRoot?: string;
}
/**
 * 真实宿主 `tools/pre-execute` 瀑布的载荷（dsh-tools ToolExecution 的结构子集）。
 * 注意：字段是 `name`/`arguments`/`agent`，不是 toolName/args/workspaceRoot。
 */
export interface DshToolExecPayload {
    name?: string;
    arguments?: unknown;
    agent?: {
        session?: {
            header?: {
                cwd?: string;
            };
        };
    };
    signal?: AbortSignal;
}
/** 宿主 PreToolDecision：allow 放行 / deny 拒绝 / ask 走审批。 */
export type DshPreToolDecision = {
    kind: 'allow';
} | {
    kind: 'deny';
    reason: string;
} | {
    kind: 'ask';
    reason?: string;
};
/** 宿主 PostToolDecision（tools/post-execute）：accept 保留结果 / block 变错误。 */
export type DshPostToolDecision = {
    kind: 'accept';
    content?: unknown;
    value?: unknown;
    additionalContexts?: unknown[];
} | {
    kind: 'block';
    feedback?: unknown;
    info?: unknown;
    additionalContexts?: unknown[];
};
/** tools/post-execute 瀑布的 result 载荷（结构子集）。 */
export interface DshToolResultPayload {
    isError?: boolean;
    value?: unknown;
    content?: unknown;
}
export interface DshAgentPreStepContext {
    input?: string;
    workspaceRoot?: string;
    /** Runtime agent handle; `agent.session.header.cwd` 是会话工作区。 */
    agent?: {
        id?: string;
        session?: {
            header?: {
                cwd?: string;
            };
        };
    };
    signal?: AbortSignal;
}
export interface DshToolsService {
    register(definition: Record<string, unknown>): () => void;
}
export interface DshCordisContext {
    commands?: DshCommandsService;
    tools?: DshToolsService;
    /** Cordis 把已加载服务直接挂在 ctx 上（如 ctx.userQuestions）。 */
    userQuestions?: unknown;
    logger?: {
        info?: (msg: string) => void;
        warn?: (msg: string) => void;
        error?: (msg: string) => void;
    };
    /** Cordis effect：插件卸载时回收 disposer（同 dsh-ai-review 用法）。 */
    effect?(fn: () => (() => void) | void, label?: string): unknown;
    get?<T = unknown>(serviceName: string): T | undefined;
    /** 可选服务注入：服务不存在时回调不触发（同 dsh-ai-review 的用法）。 */
    inject?(deps: string[], callback: (ctx: DshCordisContext) => void): unknown;
    on(event: 'tools/pre-execute', listener: (exec: DshToolExecPayload, next: () => Promise<DshPreToolDecision>) => Promise<DshPreToolDecision>): () => void;
    on(event: 'tools/post-execute', listener: (exec: DshToolExecPayload, result: DshToolResultPayload, next: () => Promise<DshPostToolDecision>) => Promise<DshPostToolDecision>): () => void;
    on(event: 'agent/message', listener: (payload: DshAgentMessagePayload) => void | Promise<void>): () => void;
    on(event: 'agent/pre-step', listener: (ctx: DshAgentPreStepContext, next: () => Promise<unknown>) => Promise<unknown>): () => void;
    on(event: string, listener: (...args: unknown[]) => unknown): () => void;
}
