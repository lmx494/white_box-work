import { z } from 'zod';
import { renderHumanDecisionPrompt, renderHumanReviewPrompt } from '../core/human-prompt.js';
import { renderSolutionCardMarkdown } from '../core/solution-card.js';
import { WorkflowEngine } from '../core/state-machine.js';
import { searchAndFilterGitHub } from '../github/search.js';
// verifier/verify.js 依赖 archunit+typescript（重依赖），懒加载避免拖累宿主插件启动。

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
  run: (
    args: Record<string, unknown>,
    fallbackWorkspace?: string
  ) => Promise<{ text: string; isError?: boolean }>;
}

function engineFactory(fallbackWorkspace?: string) {
  const def = fallbackWorkspace ?? process.cwd();
  return (workspaceRoot?: string) =>
    new WorkflowEngine(
      typeof workspaceRoot === 'string' && workspaceRoot.trim()
        ? workspaceRoot
        : def
    );
}

function textResult(payload: unknown, textPrefix?: string): { text: string } {
  const body =
    typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return { text: textPrefix ? `${textPrefix}\n\n${body}` : body };
}

const WS = { workspaceRoot: z.string().optional() } as const;

/** zod schema → 原生工具 parameters（JSON Schema）。 */
export function specJsonSchema(spec: WhiteboxToolSpec): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(spec.parameters) as Record<
    string,
    unknown
  >;
  return rest;
}

/**
 * JSON Schema → DSH 原生工具的 authoring 格式（dsh-tools 的受限子集）：
 * - parameters 是"属性映射"：每个值是 value schema，`required:true` 写在属性内部
 *   （没有顶层 required 数组）；
 * - object 必须显式 additionalProperties；不支持 anyOf/$ref/record 值类型，
 *   这些一律降级为 {type:'json'}，由 execute 里的 zod parse 兜底校验。
 */
function toAuthoringNode(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { type: 'json' };
  }
  const n = node as Record<string, unknown>;
  const desc =
    typeof n.description === 'string' ? { description: n.description } : {};
  const t = n.type;

  if (t === 'object' && n.properties && typeof n.properties === 'object') {
    const required = new Set(
      Array.isArray(n.required) ? (n.required as string[]) : []
    );
    const properties: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(
      n.properties as Record<string, unknown>
    )) {
      const compiled = toAuthoringNode(child);
      if (required.has(key)) compiled.required = true;
      properties[key] = compiled;
    }
    return {
      type: 'object',
      additionalProperties: false,
      properties,
      ...desc,
    };
  }

  if (t === 'array') {
    return {
      type: 'array',
      ...(n.items !== undefined ? { items: toAuthoringNode(n.items) } : {}),
      ...desc,
    };
  }

  if (
    t === 'string' ||
    t === 'number' ||
    t === 'integer' ||
    t === 'boolean' ||
    t === 'null'
  ) {
    const out: Record<string, unknown> = { type: t, ...desc };
    if (Array.isArray(n.enum)) out.enum = n.enum;
    if (Object.hasOwn(n, 'const')) out.const = n.const;
    return out;
  }

  return { type: 'json', ...desc };
}

/** spec.parameters（zod object）→ 原生工具 parameters 属性映射。 */
export function specToNativeParameters(
  spec: WhiteboxToolSpec
): Record<string, unknown> {
  const js = specJsonSchema(spec);
  const properties = (js.properties ?? {}) as Record<string, unknown>;
  const required = new Set(
    Array.isArray(js.required) ? (js.required as string[]) : []
  );
  const parameters: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(properties)) {
    const node = toAuthoringNode(child);
    if (required.has(key)) node.required = true;
    parameters[key] = node;
  }
  return parameters;
}

export const WHITEBOX_TOOL_SPECS: WhiteboxToolSpec[] = [
  {
    name: 'whitebox_status',
    description:
      'Read current Whitebox workflow state, locked parts, high queue, and audit ledger integrity.',
    parameters: z.object({ ...WS }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const engine = engineFor(args.workspaceRoot as string | undefined);
      const state = await engine.loadState();
      const ledgerIntegrity = await engine.ledger.verifyIntegrity();
      const gateHint =
        state &&
        (state.phase === 'WAITING_HUMAN_REVIEW' ||
          state.phase === 'WAITING_HUMAN_DECISION')
          ? '人工门禁等待中：在 DSH 中调用 ask_user_question 工具（questions 传一项占位问题即可，插件会替换为标准问题卡并在用户作答后自动提交）；其他宿主展示对应 prompt 由用户命令确认。'
          : undefined;
      return textResult({ state, ledgerIntegrity }, gateHint);
    },
  },
  {
    name: 'whitebox_init',
    description:
      'Initialize a new Whitebox workflow session if none exists in the workspace.',
    parameters: z.object({ ...WS }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const engine = engineFor(args.workspaceRoot as string | undefined);
      const existing = await engine.loadState();
      if (existing) {
        return textResult({
          sessionId: existing.sessionId,
          phase: existing.phase,
          message:
            'Existing workflow session found. To reset an active session, the human user must run `/wb-reset` or `whitebox reset`.' +
            (existing.phase === 'WAITING_HUMAN_REVIEW' ||
            existing.phase === 'WAITING_HUMAN_DECISION'
              ? ' This session is waiting on a human gate: in DSH call the ask_user_question tool (a placeholder question is fine — the plugin replaces it with the standard card and auto-submits the answer).'
              : ''),
        });
      }
      const state = await engine.initSession(false);
      return textResult(state, 'Initialized Whitebox session.');
    },
  },
  {
    name: 'whitebox_confirm_clarification',
    description:
      'Lock clarified goal, target platforms, constraints, and non-goals before Step 1.',
    parameters: z.object({
      ...WS,
      goal: z.string(),
      targetPlatforms: z.array(z.string()).min(1),
      constraints: z.array(z.string()).min(1),
      nonGoals: z.array(z.string()).default([]),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, ...summary } = args as {
        workspaceRoot?: string;
        goal: string;
        targetPlatforms: string[];
        constraints: string[];
        nonGoals: string[];
      };
      const state = await engineFor(workspaceRoot).confirmClarification(summary);
      return textResult(
        state,
        'Clarification confirmed. Proceed to Step 1 (whitebox_submit_parts).'
      );
    },
  },
  {
    name: 'whitebox_submit_parts',
    description:
      'Step 1 (Code-enforced): Submit decomposed parts with clear boundaries, inputs, outputs, and acceptance criteria. 给人看的字段（name/responsibility/nonResponsibility/acceptanceCriteria/inputs/outputs）必须用自然语言（中文）写清楚；partId 只是给程序用的短标识（如 p1、小写下划线），不要拿它当展示名。',
    parameters: z.object({
      ...WS,
      parts: z.array(
        z.object({
          partId: z.string(),
          name: z.string(),
          responsibility: z.string(),
          nonResponsibility: z.string(),
          inputs: z.array(z.string()),
          outputs: z.array(z.string()),
          acceptanceCriteria: z.string(),
          forbidRegexFallback: z.boolean().optional(),
          targetPaths: z.array(z.string()).optional(),
        })
      ),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, parts } = args as {
        workspaceRoot?: string;
        parts: Parameters<WorkflowEngine['submitParts']>[0];
      };
      const state = await engineFor(workspaceRoot).submitParts(parts);
      return textResult(
        state,
        'Step 1 complete. Proceed to Step 2 (whitebox_submit_importance).'
      );
    },
  },
  {
    name: 'whitebox_submit_importance',
    description:
      'Step 2 (Code-enforced): Submit initial HIGH/LOW importance assessment and rationale for every part, then STOP for Step 3 human review.',
    parameters: z.object({
      ...WS,
      assessments: z.array(
        z.object({
          partId: z.string(),
          importance: z.enum(['HIGH', 'LOW']),
          rationale: z.string(),
        })
      ),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, assessments } = args as {
        workspaceRoot?: string;
        assessments: Parameters<
          WorkflowEngine['submitImportanceAssessments']
        >[0];
      };
      const state =
        await engineFor(workspaceRoot).submitImportanceAssessments(assessments);
      return textResult(
        {
          phase: state.phase,
          challengeId: state.pendingChallenge?.challengeId,
          assessments: state.assessments,
          reviewPrompt: renderHumanReviewPrompt(state),
        },
        'Step 2 complete. STOP NOW: the workflow is waiting for human review. In DSH, call the ask_user_question tool (a placeholder question is fine — the plugin replaces it with the standard review card and auto-submits the answer); do NOT call whitebox_submit_human_review yourself. Fallback: show the review prompt above and ask the user to reply `/wb-approve ok`, adjust grades with `P1=HIGH`/`P1=up`/`P2=down`, drop with `drop=P3`, or send free-text revisions (anything else is treated as revise). Ordinary chat replies do not unlock this gate. Other hosts require whitebox confirm-turn before whitebox_submit_human_review.'
      );
    },
  },
  {
    name: 'whitebox_submit_human_review',
    description:
      'Step 3: Submit review adjustments after explicit human approval via a host command or CLI (requires TurnReceipt). DSH: do NOT call this — the plugin submits automatically from ask_user_question answers; use /wb-approve only as fallback.',
    parameters: z.object({
      ...WS,
      approved: z.boolean(),
      adjustments: z
        .array(
          z.object({
            partId: z.string(),
            importance: z.enum(['HIGH', 'LOW']).optional(),
            customPlanNote: z.string().optional(),
            drop: z.boolean().optional(),
          })
        )
        .default([]),
      addedParts: z
        .array(
          z.object({
            partId: z.string(),
            name: z.string(),
            responsibility: z.string(),
            nonResponsibility: z.string(),
            inputs: z.array(z.string()),
            outputs: z.array(z.string()),
            acceptanceCriteria: z.string(),
            forbidRegexFallback: z.boolean().optional(),
            targetPaths: z.array(z.string()).optional(),
          })
        )
        .optional(),
      reviewerNote: z.string().optional(),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, ...review } = args as unknown as {
        workspaceRoot?: string;
      } & Parameters<WorkflowEngine['submitHumanReview']>[0];
      const state = await engineFor(workspaceRoot).submitHumanReview(review);
      return textResult(
        state,
        state.phase === 'REVIEWED'
          ? 'Step 3 human review recorded. Proceed to Step 4 (whitebox_triage_parts).'
          : 'Human requested part revision. Re-submit Step 1/2.'
      );
    },
  },
  {
    name: 'whitebox_triage_parts',
    description:
      'Step 4: Deterministically lock LOW-importance parts with audit trail and queue HIGH-importance parts.',
    parameters: z.object({
      ...WS,
      lowApproaches: z.record(z.string(), z.string()).optional(),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, lowApproaches } = args as {
        workspaceRoot?: string;
        lowApproaches?: Record<string, string>;
      };
      const state = await engineFor(workspaceRoot).triageParts(lowApproaches);
      return textResult(
        {
          phase: state.phase,
          lowLocks: state.lowLocks,
          highPartQueue: state.highPartQueue,
        },
        state.phase === 'OPTIONS_RESEARCH'
          ? 'Step 4 triage complete. Run Step 5 (whitebox_github_search) for each part in highPartQueue.'
          : 'All parts were LOW importance and locked. Ready for implementation.'
      );
    },
  },
  {
    name: 'whitebox_github_search',
    description:
      'Step 5a: Batch search GitHub, hard-delete repos failing stars>=100 / pushed within 6 months / not archived, and fetch README + manifest summaries.',
    parameters: z.object({
      ...WS,
      partId: z.string(),
      queries: z.array(z.string()).min(1),
      minStars: z.number().int().min(1).optional(),
      maxAgeMonths: z.number().int().min(1).optional(),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, partId, queries, minStars, maxAgeMonths } =
        args as {
          workspaceRoot?: string;
          partId: string;
          queries: string[];
          minStars?: number;
          maxAgeMonths?: number;
        };
      const engine = engineFor(workspaceRoot);
      const state = await engine.loadState();
      if (!state || state.phase !== 'OPTIONS_RESEARCH') {
        throw new Error(
          `ERR_INVALID_PHASE: GitHub search is only allowed during OPTIONS_RESEARCH (current=${state?.phase ?? 'NONE'}).`
        );
      }
      if (!state.highPartQueue.includes(partId)) {
        throw new Error(`ERR_PART_NOT_IN_HIGH_QUEUE: "${partId}" is not in highPartQueue.`);
      }

      const record = await searchAndFilterGitHub({
        partId,
        queries,
        minStars,
        maxAgeMonths,
      });
      await engine.recordSearchSession(record);

      return textResult(
        record,
        record.allowAiSupplement
          ? `Found ${record.qualifiedRepos.length} (< 3) qualified GitHub repos (${record.removedCount} unqualified removed). You may supplement with AI-proposed solutions.`
          : `Found ${record.qualifiedRepos.length} qualified GitHub repos (${record.removedCount} unqualified removed). Submit 6-field solution cards.`
      );
    },
  },
  {
    name: 'whitebox_submit_candidate_options',
    description:
      'Step 5b: Validate and store 6-field solution cards for one HIGH-importance part.',
    parameters: z.object({
      ...WS,
      partId: z.string(),
      cards: z.array(z.any()).min(1),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, partId, cards } = args as {
        workspaceRoot?: string;
        partId: string;
        cards: unknown[];
      };
      const state = await engineFor(workspaceRoot).submitCandidateOptions(
        partId,
        cards as never
      );
      const saved = state.candidateSolutions.filter((c) => c.partId === partId);
      const markdown = saved.map(renderSolutionCardMarkdown).join('\n\n');
      return textResult({ partId, count: saved.length, markdown });
    },
  },
  {
    name: 'whitebox_request_human_decision',
    description:
      'Step 5c: Verify every HIGH part has options, render full 6-field comparison Markdown, and arm Step 6 human decision gate.',
    parameters: z.object({ ...WS }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const state = await engineFor(
        args.workspaceRoot as string | undefined
      ).requestHumanDecision();
      const sections = state.highPartQueue.map((partId) => {
        const part = state.parts.find((p) => p.partId === partId);
        const cards = state.candidateSolutions.filter((c) => c.partId === partId);
        return [
          `### ${partId}：${part?.name ?? partId}`,
          ...cards.map(renderSolutionCardMarkdown),
        ].join('\n\n');
      });
      return textResult(
        {
          phase: state.phase,
          challengeId: state.pendingChallenge?.challengeId,
          comparisonMarkdown: sections.join('\n\n---\n\n'),
          decisionPrompt: renderHumanDecisionPrompt(state),
        },
        'Comparison ready. STOP NOW: the workflow is waiting for human decisions. In DSH, call the ask_user_question tool (a placeholder question is fine — the plugin replaces it with the standard decision card and auto-submits the answer); do NOT call whitebox_submit_human_decisions yourself. Fallback: show the decision prompt above and ask the user to lock selections with `/wb-approve P1=A`, custom approaches with `P1=custom:...`, or send parts back to research with `P1=research:...`; ordinary chat replies do not unlock this gate. Other hosts require whitebox confirm-turn before whitebox_submit_human_decisions.'
      );
    },
  },
  {
    name: 'whitebox_submit_human_decisions',
    description:
      'Step 6: Lock final decisions after explicit human approval via a host command or CLI (requires TurnReceipt). DSH: do NOT call this — the plugin submits automatically from ask_user_question answers; use /wb-approve only as fallback.',
    parameters: z.object({
      ...WS,
      decisions: z.array(
        z.object({
          partId: z.string(),
          action: z.enum(['select_option', 'request_research', 'custom_approach']),
          selectedOptionId: z.string().optional(),
          customApproach: z.string().optional(),
          researchFeedback: z.string().optional(),
        })
      ),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, decisions } = args as {
        workspaceRoot?: string;
        decisions: Parameters<WorkflowEngine['submitHumanDecisions']>[0];
      };
      const state = await engineFor(workspaceRoot).submitHumanDecisions(decisions);
      return textResult(
        state,
        state.phase === 'DECIDED'
          ? 'All HIGH part decisions locked. Call whitebox_start_implementation before writing source files.'
          : 'Returned to OPTIONS_RESEARCH per user feedback.'
      );
    },
  },
  {
    name: 'whitebox_start_implementation',
    description: 'Move locked workflow from DECIDED to IMPLEMENTING.',
    parameters: z.object({ ...WS }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const state = await engineFor(
        args.workspaceRoot as string | undefined
      ).startImplementation();
      return textResult(state, 'Implementation phase started.');
    },
  },
  {
    name: 'whitebox_verify',
    description:
      'P10: Run ArchUnitTS architectural rules, dependency presence check, and anti-regex fallback checks on implemented files.',
    parameters: z.object({
      ...WS,
      tsConfigPath: z.string().optional(),
      checkDependencies: z.boolean().optional(),
    }),
    run: async (args, fallback) => {
      const engineFor = engineFactory(fallback);
      const { workspaceRoot, tsConfigPath, checkDependencies } = args as {
        workspaceRoot?: string;
        tsConfigPath?: string;
        checkDependencies?: boolean;
      };
      const engine = engineFor(workspaceRoot);
      const state = await engine.loadState();
      if (!state) {
        throw new Error('ERR_NO_WORKFLOW_SESSION: Cannot verify without active session.');
      }
      const { runImplementationVerification } = await import('../verifier/verify.js');
      const report = await runImplementationVerification({
        workspaceRoot: engine.workspaceRoot,
        state,
        tsConfigPath,
        checkDependencies,
      });
      await engine.recordVerification(report);
      if (!report.passed) {
        return {
          text: JSON.stringify(report, null, 2),
          isError: true,
        };
      }
      return textResult(report, 'P10 verification passed; workflow marked VERIFIED.');
    },
  },
];
