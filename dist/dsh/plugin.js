import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { WorkflowEngine } from '../core/state-machine.js';
import { parseDecisionArgs, parseReviewArgs } from './approval-syntax.js';
import { gateQuestionsForState, submitGateAnswers, } from './human-gate-dialog.js';
export const name = 'whitebox-dsh-plugin';
export const version = '0.1.0';
/** 诊断日志：宿主 ctx.logger 输出位置不确定，直接落盘（home + 插件目录双写）。 */
const DEBUG_LOGS = [
    path.join(os.homedir(), '.dsh', '_local', 'whitebox-plugin.log'),
    path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'whitebox-plugin.log'),
];
function dbg(msg) {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    for (const file of DEBUG_LOGS) {
        try {
            fs.appendFileSync(file, line);
        }
        catch {
            // 日志失败不影响插件。
        }
    }
}
// 必须声明 inject：所有可用插件（ai-review/loop-guard/dispatcher/memory-book）
// 都声明非空 inject；inject=[] 的 ctx 是降级的——ctx.inject/effect/get 全是
// undefined，连 ctx.commands 在部分作用域都会抛 "cannot get property without inject"。
// 声明 'tools' 后插件只在 tools 服务可用的作用域激活（会话作用域必有），
// commands 仍走 apply 内 ctx.inject(['commands']) 懒挂载（同 ai-review）。
export const inject = ['tools'];
const READ_ONLY_TOOL_NAMES = new Set([
    'read',
    'read_file',
    'view_file',
    'list_dir',
    'find_files',
    'glob',
    'grep',
    'search',
    'web_search',
    'fetch',
]);
const WRITE_OR_EXEC_TOOL_RE = /(write|edit|patch|replace|create|delete|remove|move|rename|copy|mkdir|rmdir|unlink|bash|shell|exec|terminal|powershell|pwsh|cmd|run_command)/i;
const PROTECTED_WHITEBOX_SEGMENT_RE = /(^|[\s\\/>=(:,;|&])\.whitebox(?=$|[\\/]|[\s),;|&])/i;
function extractTargetPaths(args) {
    const candidates = [];
    for (const key of [
        'path',
        'file',
        'filePath',
        'file_path',
        'targetPath',
        'target_file',
        'destination',
        'to',
        'command',
        'patch',
        'patchText',
    ]) {
        const val = args[key];
        if (typeof val === 'string' && val.trim()) {
            candidates.push(val);
        }
    }
    return candidates;
}
function containsProtectedWhiteboxPath(target) {
    const withoutQuotes = target.replace(/['"]/g, '');
    return (PROTECTED_WHITEBOX_SEGMENT_RE.test(withoutQuotes) ||
        PROTECTED_WHITEBOX_SEGMENT_RE.test(withoutQuotes.replace(/\\/g, '')));
}
/**
 * Evaluates whether a DSH tool execution should be blocked by the Whitebox gatekeeper.
 */
export async function evaluateToolPreExecute(engine, toolCtx) {
    const toolName = toolCtx.toolName.trim();
    // Always allow whitebox tools: 原生名 whitebox_* 或 DSH MCP 桥名 whitebox_*
    //（它们内部有严格状态机校验，且是写 .whitebox/ 的唯一合法通道）。
    if (toolName.startsWith('whitebox_') || toolName.startsWith('mcp__whitebox__')) {
        return { allow: true };
    }
    if (READ_ONLY_TOOL_NAMES.has(toolName.toLowerCase())) {
        return { allow: true };
    }
    // `.whitebox/*` 直改保护对所有非只读工具生效（含未识别工具）。
    const targets = extractTargetPaths(toolCtx.args ?? {});
    for (const target of targets) {
        if (containsProtectedWhiteboxPath(target)) {
            return {
                allow: false,
                reason: 'Blocked by Whitebox security policy: AI cannot directly modify `.whitebox/` state, audit, or turn-receipt files. Use whitebox_* MCP tools.',
            };
        }
    }
    // 未识别工具（working_directory、ai_dispatch 等宿主/自定义工具）不做默认拒绝：
    // 它们是否写文件无法从名字判断，默认拒绝会瘫痪整个会话。白盒门禁只约束
    // 可识别的写/执行工具；已知缺口：名字不含写/执行特征的写工具可绕过门禁。
    if (!WRITE_OR_EXEC_TOOL_RE.test(toolName)) {
        return { allow: true };
    }
    const access = await engine.checkWriteAccess();
    if (!access.allowed) {
        return { allow: false, reason: access.reason };
    }
    return { allow: true };
}
/**
 * P8: DSH Cordis Plugin Entry (`apply(ctx)`).
 */
export function apply(ctx, options = {}) {
    // 注意：ctx 是 cordis Proxy，部分作用域里访问未注册的服务属性（commands/tools/…）
    // 会直接抛异常。apply 第一行必须先落盘，再把所有探测放进独立 try/catch，
    // 绝不能让探测本身把 fiber 打挂（打挂 = 插件清单显示"异常"）。
    dbg('apply() start');
    try {
        const probe = (n) => {
            try {
                return typeof ctx.get?.(n);
            }
            catch {
                return 'ERR';
            }
        };
        dbg(`probe; commands=${typeof ctx.commands?.register} tools=${typeof ctx.tools?.register} get(t/o/q/w/s)=${probe('tools')}/${probe('userQuestions')}/${probe('webServer')}/${probe('systemPrompt')}/${probe('sessions')} inject=${typeof ctx.inject} effect=${typeof ctx.effect} on=${typeof ctx.on}`);
    }
    catch (err) {
        dbg(`probe FAILED: ${err.message}`);
    }
    const defaultRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    const engineFor = (workspaceRoot) => new WorkflowEngine(workspaceRoot ? path.resolve(workspaceRoot) : defaultRoot);
    // 命令 handler 的进程 cwd 是 DSH 宿主目录，不是会话工作区；
    // .whitebox/ 状态在 agent.session.header.cwd 下，必须优先用它。
    const workspaceFromAgent = (agent) => {
        const cwd = agent
            ?.session?.header?.cwd;
        return typeof cwd === 'string' && cwd.trim() ? cwd : undefined;
    };
    // 'commands' 是 scoped 服务：优先 ctx.inject 懒挂载（同 dsh-ai-review），
    // 直接挂在 ctx 上的情况（测试/旧宿主）也兼容。
    const registerCommands = (commands) => {
        const disposers = [];
        // 命令注册互相隔离：任一名字冲突/服务异常不能拖垮其余命令与整个插件。
        const safeRegister = (def) => {
            try {
                const dispose = commands?.register(def);
                if (typeof dispose === 'function')
                    disposers.push(dispose);
                dbg(`command /${def.name} registered`);
            }
            catch (err) {
                dbg(`command /${def.name} register FAILED: ${err.message}`);
                // 冲突或宿主拒绝时静默跳过该命令。
            }
        };
        if (commands) {
            safeRegister({
                name: 'whitebox',
                description: 'Start the Whitebox decision workflow on a requirement: /whitebox <需求描述>',
                input: { hint: '<需求描述>' },
                handler: async ({ agent, rawInput }) => {
                    const task = String(rawInput ?? '').trim();
                    if (!task) {
                        return { kind: 'error', text: '用法：/whitebox <需求描述>' };
                    }
                    const steerable = agent;
                    if (typeof steerable?.steer !== 'function') {
                        return { kind: 'error', text: '当前上下文没有可 steer 的 agent，无法启动工作流。' };
                    }
                    const createUserMessage = await loadCreateUserMessage();
                    steerable.steer(createUserMessage({
                        content: [{ type: 'text', text: buildWorkflowKickoff(task) }],
                        // 与官方 dsh-plan-mode / dsh-ai-review 相同：kind:'user' 才是宿主认可的 producer-owned source。
                        source: { kind: 'user' },
                    }));
                    return {
                        kind: 'success',
                        text: `Whitebox 工作流已启动：${task.slice(0, 80)}`,
                    };
                },
            });
            safeRegister({
                name: 'wb-status',
                description: 'Inspect current Whitebox workflow phase, parts, locks, and ledger integrity.',
                handler: async ({ agent }) => {
                    const engine = engineFor(workspaceFromAgent(agent));
                    const state = await engine.loadState();
                    if (!state) {
                        return {
                            kind: 'info',
                            text: 'No active Whitebox workflow in workspace. Use `/whitebox <需求>` to start.',
                        };
                    }
                    const integrity = await engine.ledger.verifyIntegrity();
                    return {
                        kind: 'success',
                        text: [
                            `Phase: ${state.phase}`,
                            `Parts: ${state.parts.length} (Low locked: ${state.lowLocks.length}, High queued: ${state.highPartQueue.length}, Decided: ${state.highDecisions.length})`,
                            `Pending Human Challenge: ${state.pendingChallenge && !state.pendingChallenge.consumedAt ? `${state.pendingChallenge.purpose} (${state.pendingChallenge.challengeId})` : 'None'}`,
                            `Audit Ledger: ${integrity.valid ? 'VALID' : `BROKEN (${integrity.error})`} (${integrity.count} entries)`,
                        ].join('\n'),
                    };
                },
            });
            safeRegister({
                name: 'wb-approve',
                description: 'Human-only approval/decision command. Step3: ok | P1=HIGH|up|down | drop=P1 | P1=custom:备注 | revise=自由文本. Step6: P1=A | P1=custom:方案 | P1=research:反馈.',
                input: {
                    hint: '[ok | P1=HIGH P2=up drop=P3 revise=... | P1=A P2=custom:... P3=research:...]',
                },
                handler: async ({ agent, rawInput }) => {
                    try {
                        const engine = engineFor(workspaceFromAgent(agent));
                        const state = await engine.loadState();
                        if (!state) {
                            return { kind: 'error', text: 'No active Whitebox workflow session.' };
                        }
                        const waitingForHuman = state.phase === 'WAITING_HUMAN_REVIEW' || state.phase === 'WAITING_HUMAN_DECISION';
                        if (!waitingForHuman || !state.pendingChallenge || state.pendingChallenge.consumedAt) {
                            return {
                                kind: 'info',
                                text: `Current phase "${state.phase}" is not waiting on a human approval gate.`,
                            };
                        }
                        if (state.phase === 'WAITING_HUMAN_REVIEW') {
                            const parsed = parseReviewArgs(rawInput, state);
                            await engine.gatekeeper.stampReceipt({
                                challenge: state.pendingChallenge,
                                source: 'dsh_command',
                                userUtterance: `/wb-approve ${rawInput}`,
                            });
                            const next = await engine.submitHumanReview({
                                approved: parsed.approved,
                                adjustments: parsed.adjustments,
                                reviewerNote: parsed.reviewerNote,
                            });
                            return {
                                kind: 'success',
                                text: next.phase === 'REVIEWED'
                                    ? `Step 3 approved via /wb-approve. Phase is now ${next.phase}.`
                                    : `Step 3 revision requested via /wb-approve. Phase is now ${next.phase}; 请按用户意见修改零件后重新提交 Step 1/2。`,
                            };
                        }
                        const decisions = parseDecisionArgs(rawInput, state);
                        await engine.gatekeeper.stampReceipt({
                            challenge: state.pendingChallenge,
                            source: 'dsh_command',
                            userUtterance: `/wb-approve ${rawInput}`,
                        });
                        const next = await engine.submitHumanDecisions(decisions);
                        return {
                            kind: 'success',
                            text: next.phase === 'DECIDED'
                                ? `Step 6 decisions locked via /wb-approve. Phase is now ${next.phase}.`
                                : 'Returned to OPTIONS_RESEARCH per user feedback.',
                        };
                    }
                    catch (err) {
                        return {
                            kind: 'error',
                            text: err.message,
                        };
                    }
                },
            });
            safeRegister({
                name: 'wb-verify',
                description: 'Run P10 ArchUnitTS + AST anti-regex + dependency verification locally without LLM tokens.',
                handler: async ({ agent }) => {
                    try {
                        const engine = engineFor(workspaceFromAgent(agent));
                        const state = await engine.loadState();
                        if (!state) {
                            return { kind: 'error', text: 'No active Whitebox workflow session.' };
                        }
                        // verifier/verify.js 依赖 archunit+typescript（重且可能在宿主解析失败），
                        // 按需懒加载，避免拖垮整个插件的模块图。
                        const { runImplementationVerification } = await import('../verifier/verify.js');
                        const report = await runImplementationVerification({
                            workspaceRoot: engine.workspaceRoot,
                            state,
                        });
                        await engine.recordVerification(report);
                        return {
                            kind: report.passed ? 'success' : 'error',
                            text: `${report.summary}\n${report.details.join('\n')}`,
                        };
                    }
                    catch (err) {
                        return { kind: 'error', text: err.message };
                    }
                },
            });
            safeRegister({
                name: 'wb-reset',
                description: 'Human-only command to reset the Whitebox workflow session in this workspace.',
                handler: async ({ agent }) => {
                    const next = await engineFor(workspaceFromAgent(agent)).initSession(true);
                    return {
                        kind: 'success',
                        text: `Reset Whitebox workflow session (${next.sessionId}). Phase: ${next.phase}.`,
                    };
                },
            });
        }
        return disposers;
    };
    // 与 dsh-ai-review / dsh-memory-book 完全同款：ctx.inject(['commands']) 懒挂载，
    // 回调里的 scoped ctx 才能解析到 commands 服务；注册收进 scoped.effect 以便卸载回收。
    try {
        if (typeof ctx.inject === 'function') {
            ctx.inject(['commands'], (scoped) => {
                const s = scoped;
                if (typeof s.effect === 'function' && s.commands?.register) {
                    s.effect(() => {
                        const disposers = registerCommands(s.commands);
                        return () => {
                            for (const dispose of disposers) {
                                try {
                                    dispose();
                                }
                                catch { /* 卸载期单个失败不影响其余 */ }
                            }
                        };
                    }, 'whitebox: slash commands');
                }
                else {
                    registerCommands(s.commands);
                }
                return undefined;
            });
            dbg('commands: waiting via ctx.inject');
        }
        else {
            const direct = ctx.commands ?? ctx.get?.('commands');
            if (direct?.register) {
                registerCommands(direct);
                dbg('commands: direct registered');
            }
            else {
                dbg('commands service unavailable; slash commands skipped');
            }
        }
    }
    catch (err) {
        dbg(`commands registration FAILED: ${err.message}`);
    }
    // workflow-engine planner 槽位（fail-open：未安装 workflow-engine 时跳过，
    // /whitebox 独立使用不受影响）。buildPlan 驱动/观察 .whitebox 状态机到 DECIDED。
    try {
        if (typeof ctx.inject === 'function') {
            ctx.inject(['workflowBus'], (scoped) => {
                const bus = scoped?.workflowBus;
                if (!bus || typeof bus.register !== 'function' || typeof scoped.effect !== 'function')
                    return;
                const register = bus.register.bind(bus);
                const unregister = bus.unregister?.bind(bus);
                scoped.effect(() => {
                    try {
                        register({
                            id: 'whitebox-workflow',
                            slot: 'planner',
                            version,
                            standaloneCapable: true,
                            capabilities: ['whitebox_plan'],
                        }, { buildPlan: buildWhiteboxPlan });
                        dbg('workflow planner slot registered');
                        return () => {
                            try {
                                unregister?.('whitebox-workflow');
                            }
                            catch { /* ok */ }
                        };
                    }
                    catch (err) {
                        dbg(`workflow planner slot 注册失败（已跳过）: ${err.message}`);
                        return () => { };
                    }
                }, 'whitebox: workflow planner slot');
                return undefined;
            });
        }
        dbg('workflowBus: waiting via ctx.inject');
    }
    catch (err) {
        dbg(`workflowBus 注入失败（已跳过）: ${err.message}`);
    }
    // P5 Native Tools: register whitebox_* as first-class DSH tools (same specs
    // as the MCP server) so they work without any MCP configuration. Workspace
    // resolves per call from agent.session.header.cwd; explicit workspaceRoot
    // arg still wins. 与 dsh-ai-review 同款：每个工具一个 ctx.effect，
    // 单个失败只影响自己，并打日志便于排查。
    // specs.js 传递依赖 zod/github-search（轻），但其 verify handler 需要
    // archunit+typescript——specs 本体也走懒加载，任何一个环节失败都不影响命令与门禁。
    void (async () => {
        let WHITEBOX_TOOL_SPECS;
        let specJsonSchema;
        try {
            ({ WHITEBOX_TOOL_SPECS, specJsonSchema } = await import('../tools/specs.js'));
        }
        catch (err) {
            dbg(`tools/specs.js import FAILED: ${err.message}`);
            return;
        }
        const tools = ctx.tools ??
            ctx.get?.('tools');
        const registerAllTools = (t, host, scope) => {
            if (typeof t?.register !== 'function') {
                dbg(`tools.register unavailable in scope ${scope}`);
                return;
            }
            for (const spec of WHITEBOX_TOOL_SPECS) {
                const registerOne = () => {
                    try {
                        const dispose = t.register({
                            name: spec.name,
                            description: spec.description,
                            // parameters 必须是标准 JSON Schema（{type:'object',properties,required}）：
                            // 宿主把它原样透传给模型网关，authoring 属性映射格式会被网关以
                            // "must be a JSON Schema of type object" 400 拒绝（同 dsh-ai-review）。
                            parameters: specJsonSchema(spec),
                            // output.schema 用宿主宽容格式（同 dsh-ai-review）：不支持在 string
                            // 属性里写 required:true，细节校验由 execute 里的 zod parse 兜底。
                            output: {
                                schema: { type: 'object', additionalProperties: true },
                                render: (_args, value) => [
                                    {
                                        type: 'text',
                                        text: String(value?.text ?? ''),
                                    },
                                ],
                            },
                            execute: async (args, exec) => {
                                const cwd = exec?.agent?.session?.header?.cwd;
                                const parsed = spec.parameters.parse(args ?? {});
                                const result = await spec.run(parsed, cwd);
                                if (result.isError) {
                                    throw new Error(result.text);
                                }
                                return { text: result.text };
                            },
                        });
                        dbg(`[${scope}] tool ${spec.name} registered`);
                        host.logger?.info?.(`whitebox: tool ${spec.name} registered`);
                        return () => dispose?.();
                    }
                    catch (err) {
                        dbg(`[${scope}] tool ${spec.name} register FAILED: ${err.message}`);
                        host.logger?.error?.(`whitebox: tool ${spec.name} register failed: ${err.message}`);
                        return undefined;
                    }
                };
                try {
                    if (typeof host.effect === 'function') {
                        host.effect(registerOne, `whitebox: tool ${spec.name}`);
                    }
                    else {
                        registerOne();
                    }
                }
                catch (err) {
                    dbg(`[${scope}] tool ${spec.name} effect FAILED: ${err.message}`);
                    host.logger?.error?.(`whitebox: tool ${spec.name} effect failed: ${err.message}`);
                }
            }
        };
        if (tools?.register) {
            registerAllTools(tools, ctx, 'direct');
        }
        else if (typeof ctx.inject === 'function') {
            try {
                ctx.inject(['tools'], (scoped) => {
                    registerAllTools(scoped.tools, scoped, 'inject');
                    return undefined;
                });
                dbg('tools: waiting via ctx.inject');
            }
            catch (err) {
                dbg(`ctx.inject(['tools']) FAILED: ${err.message}`);
            }
        }
        else {
            dbg('tools service unavailable; native tools skipped');
            ctx.logger?.warn?.('whitebox: tools service unavailable; native tools skipped');
        }
    })().catch((err) => dbg(`native tools setup FAILED: ${err.message}`));
    // Ordinary chat messages never authorize a human gate; only /wb-approve、
    // ask_user_question 工具答案（tools/post-execute 盖章）或 CLI 能提交它。
    // P9 Dialog Gate（ask_user_question 工具路径）：
    // agent 在门禁等待时调用官方 ask_user_question 工具 → pre-execute 把它的问题
    // 改写为白盒标准问题卡（保证用户看到的是插件生成的规范问题，而不是 agent
    // 自编的）→ 用户在原生 UI 作答 → post-execute 校验答案并自动提交状态机。
    // ask_user_question 不可用或用户取消时，流程退回 /wb-approve 命令兜底。
    const GATE_QUESTION_ID_RE = /^(imp:.+|dec:.+|extra)$/;
    const toAskUserQuestionArg = (q) => ({
        id: q.id,
        // 宿主工具 schema 没有 detail 字段（会被丢弃），把详情并入 question 文本。
        question: q.detail ? `${q.question}\n\n${q.detail}` : q.question,
        ...(q.header ? { header: q.header } : {}),
        ...(q.options
            ? {
                options: q.options.map((o) => ({
                    label: o.label,
                    ...(o.description ? { description: o.description } : {}),
                })),
            }
            : {}),
        ...(q.multiSelect ? { multi_select: true } : {}),
    });
    const maybeRewriteGateQuestions = async (exec) => {
        const cwd = exec.agent?.session?.header?.cwd;
        if (!cwd)
            return;
        const args = exec.arguments && typeof exec.arguments === 'object'
            ? exec.arguments
            : undefined;
        if (!Array.isArray(args?.questions) || args.questions.length === 0)
            return;
        const engine = engineFor(cwd);
        const state = await engine.loadState();
        const gate = state ? gateQuestionsForState(state) : undefined;
        if (!gate)
            return;
        exec.arguments = { questions: gate.questions.map(toAskUserQuestionArg) };
        dbg(`ask_user_question rewritten to ${gate.isReview ? 'review' : 'decision'} gate questions`);
    };
    // P8 Hard Write Gate: block unapproved code mutations via DSH `tools/pre-execute` waterfall.
    // 真实契约（dsh-tools）：瀑布载荷是 ToolExecution（name/arguments/agent），
    // 监听器必须返回 PreToolDecision，deny 用 {kind:'deny', reason} 而不是抛异常——
    // 抛异常会把整个工具管线打断（所有工具包括只读的一起失败）。
    try {
        ctx.on('tools/pre-execute', async (exec, next) => {
            try {
                if (exec.name === 'ask_user_question') {
                    await maybeRewriteGateQuestions(exec);
                }
            }
            catch (err) {
                dbg(`gate question rewrite FAILED: ${err.message}`);
                // 改写失败不阻塞工具调用本身。
            }
            const cwd = exec.agent?.session?.header?.cwd;
            const engine = engineFor(cwd);
            const args = exec.arguments && typeof exec.arguments === 'object'
                ? exec.arguments
                : {};
            const decision = await evaluateToolPreExecute(engine, {
                toolName: typeof exec.name === 'string' ? exec.name : '',
                args,
                workspaceRoot: cwd,
            });
            if (!decision.allow) {
                return {
                    kind: 'deny',
                    reason: decision.reason ?? 'Blocked by Whitebox gatekeeper.',
                };
            }
            return next();
        });
    }
    catch (err) {
        dbg(`tools/pre-execute hook FAILED: ${err.message}`);
        // 宿主不支持该事件时跳过。
    }
    // P9 答案回收：ask_user_question 返回后，若该调用被改写成门禁问题卡，
    // 校验答案 → 盖章 receipt → 提交状态机。校验/提交失败返回 block，
    // 让 agent 看到错误并可重试（或退回 /wb-approve）。
    try {
        ctx.on('tools/post-execute', async (exec, result, next) => {
            try {
                if (exec?.name !== 'ask_user_question' || result?.isError) {
                    return next();
                }
                const answers = result.value?.answers;
                // 空 answers 视为取消/超时：不能让 Step3 把"全部未作答"当成"采纳 AI"静默通过。
                if (!Array.isArray(answers) || answers.length === 0)
                    return next();
                const cwd = exec.agent?.session?.header?.cwd;
                if (!cwd)
                    return next();
                // 只处理被改写成门禁问题的调用：canonical id 证明 pre-execute 改写生效，
                // 避免把 agent 自己的普通提问误当成人工门禁答案。
                const qs = exec.arguments?.questions;
                const isGateCall = Array.isArray(qs) &&
                    qs.some((q) => typeof q?.id === 'string' && GATE_QUESTION_ID_RE.test(q.id));
                if (!isGateCall)
                    return next();
                const engine = engineFor(cwd);
                const state = await engine.loadState();
                const gate = state ? gateQuestionsForState(state) : undefined;
                if (!state?.pendingChallenge || !gate)
                    return next();
                try {
                    await submitGateAnswers({
                        engine,
                        state,
                        challenge: state.pendingChallenge,
                        isReview: gate.isReview,
                        answer: { answers: answers },
                        source: 'dsh_ask_user',
                    });
                    dbg('human gate submitted via ask_user_question');
                }
                catch (err) {
                    dbg(`gate answer rejected: ${err.message}`);
                    return {
                        kind: 'block',
                        feedback: [
                            {
                                type: 'text',
                                text: `Whitebox 人工门禁答案未通过：${err.message}。` +
                                    '请修正后重试；也可以让用户改用 /wb-approve 命令直接回复。',
                            },
                        ],
                    };
                }
                return next();
            }
            catch {
                return next();
            }
        });
    }
    catch (err) {
        dbg(`tools/post-execute hook FAILED: ${err.message}`);
        // 宿主不支持该事件时跳过。
    }
    dbg('apply() done');
}
// 注意：不要加 `export default`——DSH 插件加载器按具名导出（name/inject/apply）
// 识别插件；带 default 导出的模块会被当成另一种形态，拿到受限 ctx
//（只有 commands/on，没有 tools/userQuestions/inject/effect）。
// 其余本机插件（ai-review、ai-dispatcher、memory-book 等）全部只用具名导出。
/**
 * `/whitebox` 的 kickoff 指令：把 SKILL.md 的铁律压缩成 agent 可直接执行的步骤。
 * 人工节点（Step3 人审 / Step6 拍板）由 agent 调用官方 ask_user_question 工具
 * 触发：插件会把问题替换为标准问题卡，用户作答后插件自动提交状态机。
 */
function buildWorkflowKickoff(task) {
    return [
        '（插件指令）用户通过 /whitebox 启动了 Whitebox 强约束工程决策工作流。',
        `需求：${task}`,
        '',
        '工具说明：whitebox_* 是 DSH 原生工具，直接按此名调用；`workspaceRoot` 可省略（默认取会话工作区，`.whitebox/` 状态落在该目录），仅当需要指定其他目录时才显式传绝对路径。',
        '你必须严格按以下顺序调用这些工具推进，不得跳步；AI 只起草事实与利弊，不评价、不推荐、不替用户拍板：',
        '1. 调用 whitebox_init 检查/建立会话；先向用户澄清目标、边界、非目标，得到答复后调用 whitebox_confirm_clarification。',
        '2. 调用 whitebox_submit_parts 拆零件（每个零件带边界、输入输出、验收标准；禁止 TBD/待定/略 等占位词，禁止把整个需求合并成 1 个大零件）。**name/responsibility/nonResponsibility/acceptanceCriteria 等字段必须用自然语言（中文）写**——name 是给用户看的零件名（如"读取并校验输入帧"），partId 只是程序用的短标识（p1、frame_reader 这类），不要把 partId 当名字展示给用户。**',
        '3. 调用 whitebox_submit_importance 为每个零件给出 HIGH/LOW 与理由，随后流程进入人审等待。',
        '4. 人审/拍板节点由 ask_user_question 工具处理：当流程进入人工等待（工具返回会说明，或 /wb-status 显示 WAITING_HUMAN_REVIEW / WAITING_HUMAN_DECISION）时，调用 ask_user_question 工具（questions 传一项占位问题即可，例如 [{"id":"wb_gate","question":"请确认"}]——插件会自动替换为正式问题卡，用户作答后插件自动提交状态，你不需要做任何提交动作）。你绝不要调用 whitebox_submit_human_review / whitebox_submit_human_decisions，也不要用普通聊天代替用户决定。若 ask_user_question 工具不可用，才展示工具返回的 reviewPrompt/decisionPrompt 并请用户用 /wb-approve 回复。',
        '5. 调用 whitebox_triage_parts 分流锁定。',
        '6. 对每个高重要性零件：先 whitebox_github_search 检索（工具自动过滤 stars<100、6 个月未更新、已归档仓库），再 whitebox_submit_candidate_options 按 6 字段提交方案卡（这是什么 / 用起来是什么样 / 好处 / 代价 / 你要付出 / 不适合），不排序、不推荐。',
        '7. 调用 whitebox_request_human_decision 进入拍板等待，然后按第 4 条调用 ask_user_question。',
        '8. 全部决策锁定后调用 whitebox_start_implementation 才开始写业务代码；完成后必须调用 whitebox_verify 通过 ArchUnit/反正则/依赖校验才能宣布完成。',
        '',
        '铁律：.whitebox/ 状态文件不要手改；写业务代码与修改 .whitebox/ 的路径会被插件物理拦截，直到人工裁决全部锁定。',
    ].join('\n');
}
/**
 * `/wsr` 规划专用 kickoff：与 buildWorkflowKickoff 的 Step1-7 相同，
 * 但 DECIDED 后停手——实施/verify 由 workflow-engine pipeline 的
 * execute 阶段统一驱动，避免 agent 在检索证据注入前就开始写代码。
 */
function buildPlanOnlyKickoff(task) {
    return [
        '（插件指令）用户通过 /wsr 启动组合流程，本阶段只做 Whitebox 规划（到 DECIDED 为止），后续检索/实施/审查由 workflow 编排。',
        `需求：${task}`,
        '',
        '工具说明：whitebox_* 是 DSH 原生工具，直接按此名调用；`workspaceRoot` 可省略（默认取会话工作区，`.whitebox/` 状态落在该目录），仅当需要指定其他目录时才显式传绝对路径。',
        '你必须严格按以下顺序调用这些工具推进，不得跳步；AI 只起草事实与利弊，不评价、不推荐、不替用户拍板：',
        '1. 调用 whitebox_init 检查/建立会话；先向用户澄清目标、边界、非目标，得到答复后调用 whitebox_confirm_clarification。',
        '2. 调用 whitebox_submit_parts 拆零件（每个零件带边界、输入输出、验收标准；禁止 TBD/待定/略 等占位词，禁止把整个需求合并成 1 个大零件）。**name/responsibility/nonResponsibility/acceptanceCriteria 等字段必须用自然语言（中文）写**——name 是给用户看的零件名（如"读取并校验输入帧"），partId 只是程序用的短标识（p1、frame_reader 这类），不要把 partId 当名字展示给用户。**',
        '3. 调用 whitebox_submit_importance 为每个零件给出 HIGH/LOW 与理由，随后流程进入人审等待。',
        '4. 人审/拍板节点由 ask_user_question 工具处理：当流程进入人工等待（工具返回会说明当前处于 WAITING_HUMAN_REVIEW / WAITING_HUMAN_DECISION）时，调用 ask_user_question 工具（questions 传一项占位问题即可，例如 [{"id":"wb_gate","question":"请确认"}]——插件会自动替换为正式问题卡，用户作答后插件自动提交状态，你不需要做任何提交动作）。你绝不要调用 whitebox_submit_human_review / whitebox_submit_human_decisions，也不要用普通聊天代替用户决定。若 ask_user_question 工具不可用，向用户说明当前宿主不支持交互式确认，流程会停在人工等待。',
        '5. 调用 whitebox_triage_parts 分流锁定。',
        '6. 对每个高重要性零件：先 whitebox_github_search 检索（工具自动过滤 stars<100、6 个月未更新、已归档仓库），再 whitebox_submit_candidate_options 按 6 字段提交方案卡（这是什么 / 用起来是什么样 / 好处 / 代价 / 你要付出 / 不适合），不排序、不推荐。',
        '7. 调用 whitebox_request_human_decision 进入拍板等待，然后按第 4 条调用 ask_user_question。',
        '8. 全部决策锁定（状态到 DECIDED）后**停下，不要调用 whitebox_start_implementation**——实施阶段由 workflow-engine 统一驱动，你只负责规划。',
        '',
        '铁律：.whitebox/ 状态文件不要手改；规划阶段不写业务代码。',
    ].join('\n');
}
const PLAN_DONE_PHASES = new Set(['DECIDED', 'IMPLEMENTING', 'VERIFIED']);
/** 规划最长等待：人工评审/拍板可能持续数小时；超时如实报错，由用户重跑 /wsr 续上（.whitebox 状态持久化）。 */
const PLAN_WAIT_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const PLAN_POLL_MS = 3000;
/** planner 侧任务标记：记录本次 /wsr 的目标，防止把别的任务的 .whitebox 会话当成本次计划复用。 */
const PLAN_MARKER_FILE = '.pipeline-goal.json';
function normalizeGoalText(goal) {
    return String(goal || '').replace(/\s+/g, '').toLowerCase();
}
function planMarkerPath(workspaceRoot) {
    return path.join(workspaceRoot, '.whitebox', PLAN_MARKER_FILE);
}
function readPlanMarker(workspaceRoot) {
    try {
        return JSON.parse(fs.readFileSync(planMarkerPath(workspaceRoot), 'utf8'));
    }
    catch {
        return null;
    }
}
function writePlanMarker(workspaceRoot, goal, runId) {
    try {
        fs.mkdirSync(path.dirname(planMarkerPath(workspaceRoot)), { recursive: true });
        fs.writeFileSync(planMarkerPath(workspaceRoot), JSON.stringify({ goal, runId, writtenAt: new Date().toISOString() }, null, 2), 'utf8');
    }
    catch { /* 标记写失败只影响下次续跑判断，不阻断规划 */ }
}
/**
 * planner 槽位适配器：驱动/观察 .whitebox 状态机直到 DECIDED，
 * 然后把已锁定零件映射成 pipeline 的 plan.steps。
 *
 * 设计取舍：blocking-poll 而非 waiting+resume——/wsr 的 pipeline 本就在
 * 后台跑，handler 不承诺同步返回；人工门禁期间轮询只是旁观状态文件，
 * 进程重启后重跑 /wsr 会因 .whitebox 状态仍在 DECIDED+ 而直接续上。
 */
async function buildWhiteboxPlan(input, runtime = {}) {
    const workspaceRoot = path.resolve(String(input?.workspaceRoot || process.cwd()));
    const engine = new WorkflowEngine(workspaceRoot);
    const goalText = String(input?.goal || '');
    let state = await engine.loadState();
    // .whitebox 是 workspace 级单槽位状态：必须确认它属于本任务，
    // 否则会把旧任务（哪怕已 VERIFIED）的零件当成本次计划直接复用。
    const marker = readPlanMarker(workspaceRoot);
    const goalMatch = !!marker && normalizeGoalText(marker.goal || '') === normalizeGoalText(goalText);
    // 尚未确认澄清、也没有任何零件的 CLARIFYING 是空会话（例如上次规划在 kickoff 前
    // 失败留下的残留）：没有可续跑的进度，直接重置认领，避免把工作区卡在无法启动的状态。
    const isBlankSession = state?.phase === 'CLARIFYING' &&
        !state.clarification &&
        (!Array.isArray(state.parts) || state.parts.length === 0);
    if (state && PLAN_DONE_PHASES.has(state.phase) && !goalMatch) {
        // 已完成的旧任务会话：直接重置重开（已交付过的状态没有续跑价值）
        dbg(`planner: .whitebox 状态属于其他任务（phase=${state.phase} goal=${String(state.clarification?.goal || '').slice(0, 60)}），initSession(true) 重置`);
        await engine.initSession(true);
        state = await engine.loadState();
    }
    else if (state && !PLAN_DONE_PHASES.has(state.phase) && !goalMatch && isBlankSession) {
        dbg('planner: 检测到空白 CLARIFYING 残留会话，initSession(true) 重置认领');
        await engine.initSession(true);
        state = await engine.loadState();
    }
    else if (state && !PLAN_DONE_PHASES.has(state.phase) && !goalMatch) {
        // 进行中的会话无法确认归属：不擅自重置（可能是用户手动 /whitebox 的会话），交还用户决定
        return {
            status: 'waiting',
            waiting: true,
            phase: state.phase,
            sessionId: state.sessionId,
            message: `检测到进行中的 Whitebox 会话（phase=${state.phase}），无法确认属于本任务。如需按新任务规划请先执行 /wb-reset 重置；确认要续跑本任务请重发相同的 /wsr。`,
        };
    }
    // 状态不存在，或存在但未到 DECIDED（上次跑到一半/重启恢复）都要下发 kickoff：
    // kickoff 第 1 步 whitebox_init 会取回既有会话继续推进，天然续跑。
    if (!state || !PLAN_DONE_PHASES.has(state.phase)) {
        writePlanMarker(workspaceRoot, goalText, String(input?.runId || ''));
        // 注意：必须保留接收者（agent.steer(...)），不能解绑成裸函数调用——
        // DSH 的 steer 内部依赖 this（解绑后会抛 reading 'send' 的 undefined 错误）。
        if (typeof runtime.agent?.steer !== 'function' || typeof runtime.createUserMessage !== 'function') {
            throw new Error('ERR_WHITEBOX_NO_AGENT: planner 需要宿主提供 agent steer 通道');
        }
        runtime.agent.steer(runtime.createUserMessage({
            content: [{ type: 'text', text: buildPlanOnlyKickoff(String(input?.goal || '')) }],
            source: { kind: 'user' },
        }));
        dbg(`planner: 已下发 Whitebox 规划 kickoff（phase=${state?.phase || 'NONE'}），开始轮询 .whitebox 状态`);
    }
    const deadline = Date.now() + PLAN_WAIT_TIMEOUT_MS;
    for (;;) {
        state = await engine.loadState();
        if (state && PLAN_DONE_PHASES.has(state.phase))
            break;
        if (runtime.signal?.aborted) {
            throw new Error('ERR_WHITEBOX_PLAN_ABORTED: 规划被取消');
        }
        if (Date.now() > deadline) {
            throw new Error('ERR_WHITEBOX_PLAN_TIMEOUT: 等待 Whitebox 规划超过 12 小时仍未到 DECIDED');
        }
        await new Promise((r) => setTimeout(r, PLAN_POLL_MS));
    }
    const parts = Array.isArray(state.parts) ? state.parts : [];
    if (!parts.length) {
        throw new Error('ERR_WHITEBOX_NO_PARTS: DECIDED 状态下零件清单为空');
    }
    const lowById = new Map((state.lowLocks || []).map((l) => [l.partId, l]));
    const highById = new Map((state.highDecisions || []).map((d) => [d.partId, d]));
    const steps = parts.map((p) => {
        const decision = highById.get(p.partId)?.schemeName ||
            highById.get(p.partId)?.selectedOptionId ||
            lowById.get(p.partId)?.chosenApproach ||
            '';
        return {
            id: p.partId,
            title: p.name,
            input: [
                `职责：${p.responsibility}`,
                p.nonResponsibility ? `非职责：${p.nonResponsibility}` : '',
                `输入：${(p.inputs || []).join('、') || '（无）'}`,
                `输出：${(p.outputs || []).join('、') || '（无）'}`,
                decision ? `已锁定方案：${decision}` : '',
            ].filter(Boolean).join('\n'),
            acceptance: { must_have: p.acceptanceCriteria },
            reviewPlanText: [
                `零件「${p.name}」（${p.partId}）`,
                `职责：${p.responsibility}`,
                p.acceptanceCriteria ? `验收标准：${p.acceptanceCriteria}` : '',
                decision ? `已锁定方案：${decision}` : '',
            ].filter(Boolean).join('\n'),
        };
    });
    return {
        steps,
        phase: state.phase,
        skipEnginePlanGate: true,
        runId: String(input?.runId || state.sessionId),
        whiteboxSessionId: state.sessionId,
        decisions: steps.map((s, i) => {
            const p = parts[i];
            const decision = highById.get(p.partId)?.schemeName ||
                lowById.get(p.partId)?.chosenApproach ||
                '';
            return `${p.name}${decision ? `：${decision}` : ''}`;
        }),
    };
}
/** 懒加载宿主 createUserMessage：与 dsh-ai-review 同款兜底，独立环境不依赖 @deepseek-ai/dsh-llm。 */
let _createUserMessage;
async function loadCreateUserMessage() {
    if (_createUserMessage)
        return _createUserMessage;
    try {
        // @ts-expect-error 宿主包不在本仓库依赖中，运行时由 DSH 解析
        const mod = (await import('@deepseek-ai/dsh-llm'));
        _createUserMessage = mod.createUserMessage;
    }
    catch {
        _createUserMessage = (input) => ({ ...input, role: 'user', id: randomUUID() });
    }
    return _createUserMessage;
}
//# sourceMappingURL=plugin.js.map