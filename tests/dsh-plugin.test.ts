import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowEngine } from '../src/core/state-machine.js';
import type {
  DshAgentMessagePayload,
  DshCommandDefinition,
  DshCordisContext,
  DshToolPreExecuteContext,
} from '../src/dsh/cordis-types.js';
import { apply } from '../src/dsh/plugin.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whitebox-dsh-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

function createMockCordisContext() {
  const commands = new Map<string, DshCommandDefinition>();
  const messageListeners: Array<(payload: DshAgentMessagePayload) => void | Promise<void>> = [];
  const preExecuteListeners: Array<
    (
      exec: { name?: string; arguments?: unknown },
      next: () => Promise<unknown>
    ) => Promise<unknown>
  > = [];

  const ctx: DshCordisContext = {
    commands: {
      register(cmd) {
        commands.set(cmd.name, cmd);
        return () => commands.delete(cmd.name);
      },
    },
    on(event: string, listener: (...args: unknown[]) => unknown) {
      if (event === 'agent/message') {
        messageListeners.push(listener as (p: DshAgentMessagePayload) => Promise<void>);
      } else if (event === 'tools/pre-execute') {
        preExecuteListeners.push(
          listener as (
            e: { name?: string; arguments?: unknown },
            next: () => Promise<unknown>
          ) => Promise<unknown>
        );
      }
      return () => undefined;
    },
  };

  async function dispatchMessage(payload: DshAgentMessagePayload) {
    for (const fn of messageListeners) {
      await fn(payload);
    }
  }

  async function runPreExecute(toolCtx: DshToolPreExecuteContext) {
    let calledNext = false;
    const runAt = async (idx: number): Promise<unknown> => {
      const fn = preExecuteListeners[idx];
      if (!fn) {
        calledNext = true;
        return { kind: 'allow' };
      }
      // 真实宿主契约：载荷是 {name, arguments}，deny 以 {kind:'deny'} 返回而非抛异常。
      return fn(
        { name: toolCtx.toolName, arguments: toolCtx.args },
        () => runAt(idx + 1)
      );
    };
    const result = await runAt(0);
    const decision = result as { kind?: string; reason?: string } | undefined;
    if (decision?.kind === 'deny') {
      throw new Error(decision.reason ?? 'Blocked by Whitebox gatekeeper.');
    }
    return { result, calledNext };
  }

  return { ctx, commands, dispatchMessage, runPreExecute };
}

describe('P8 + P2: DSH Cordis Plugin slash commands, Turn-Nonce capture, and pre-execute guard', () => {
  it('blocks writes before DECIDED and unlocks only after an explicit human approval command', async () => {
    const ws = await makeTempWorkspace();
    const { ctx, commands, dispatchMessage, runPreExecute } = createMockCordisContext();

    apply(ctx, { workspaceRoot: ws });

    expect(commands.has('whitebox')).toBe(true);
    expect(commands.has('wb-status')).toBe(true);
    expect(commands.has('wb-approve')).toBe(true);
    expect(commands.has('wb-verify')).toBe(true);
    expect(commands.has('wb-reset')).toBe(true);

    const engine = new WorkflowEngine(ws);
    await engine.initSession();
    await engine.confirmClarification({
      goal: '构建审查插件',
      targetPlatforms: ['dsh'],
      constraints: ['硬约束触发'],
      nonGoals: [],
    });
    await engine.submitParts([
      {
        partId: 'P1',
        name: '审查规则模块',
        responsibility: '执行确定性 AST 审查规则',
        nonResponsibility: '不修改用户代码',
        inputs: ['文件列表'],
        outputs: ['审查结果'],
        acceptanceCriteria: '至少跑通 1 条 AST 规则测试',
      },
    ]);
    await engine.submitImportanceAssessments([
      {
        partId: 'P1',
        importance: 'LOW',
        rationale: '范围单一且已有明确验收标准',
      },
    ]);

    // 1. Before approval: write_file & bash are blocked, read_file & whitebox_* are allowed
    await expect(
      runPreExecute({ toolName: 'write_file', args: { path: 'src/index.ts' } })
    ).rejects.toThrow(/Blocked by Whitebox hard gate/);

    await expect(
      runPreExecute({ toolName: 'bash', args: { command: 'echo hi > src/index.ts' } })
    ).rejects.toThrow(/Blocked by Whitebox hard gate/);

    await expect(
      runPreExecute({
        toolName: 'str_replace',
        args: { path: 'src/index.ts', old_string: 'a', new_string: 'b' },
      })
    ).rejects.toThrow(/Blocked by Whitebox hard gate/);

    // 未识别工具不再默认拒绝（宿主有 ai_dispatch/working_directory 等自定义工具），
    // 但 .whitebox 路径保护对它们依然生效。
    const unclassified = await runPreExecute({
      toolName: 'unclassified_tool',
      args: { path: 'src/index.ts' },
    });
    expect(unclassified.calledNext).toBe(true);

    await expect(
      runPreExecute({
        toolName: 'unclassified_tool',
        args: { path: '.whitebox/audit.jsonl' },
      })
    ).rejects.toThrow(/Blocked by Whitebox security policy/);

    const readRes = await runPreExecute({ toolName: 'read_file', args: { path: 'README.md' } });
    expect(readRes.calledNext).toBe(true);

    const mcpRes = await runPreExecute({ toolName: 'whitebox_status', args: {} });
    expect(mcpRes.calledNext).toBe(true);

    // 2. Neither assistant messages nor ordinary user replies can authorize a human gate
    await dispatchMessage({ role: 'assistant', content: 'AI pretending user approved' });
    await dispatchMessage({ role: 'user', content: '不同意，这个分类需要修改。' });
    await expect(
      engine.submitHumanReview({ approved: true, adjustments: [] })
    ).rejects.toThrow(/ERR_MISSING_USER_TURN_RECEIPT/);

    // 3. The explicit human command stamps and consumes the TurnReceipt
    const approval = await commands.get('wb-approve')!.handler({ rawInput: 'ok' });
    expect(approval.kind).toBe('success');
    const reviewed = await engine.loadState();
    expect(reviewed?.phase).toBe('REVIEWED');
    expect(reviewed?.pendingChallenge).toBeUndefined();

    // Step 4: all LOW parts -> immediately DECIDED
    const triaged = await engine.triageParts({ P1: '直接按确定性 AST 规则实现' });
    expect(triaged.phase).toBe('DECIDED');

    // 4. After DECIDED: business file writes succeed, but direct `.whitebox/` mutations remain blocked
    const businessWrite = await runPreExecute({
      toolName: 'write_file',
      args: { path: 'src/reviewer.ts' },
    });
    expect(businessWrite.calledNext).toBe(true);

    const ordinaryStateFile = await runPreExecute({
      toolName: 'write_file',
      args: { path: 'src/state.json' },
    });
    expect(ordinaryStateFile.calledNext).toBe(true);

    const knownEditor = await runPreExecute({
      toolName: 'str_replace',
      args: { path: 'src/reviewer.ts', old_string: 'a', new_string: 'b' },
    });
    expect(knownEditor.calledNext).toBe(true);

    await expect(
      runPreExecute({
        toolName: 'write_file',
        args: { path: '.whitebox/state.json' },
      })
    ).rejects.toThrow(/Blocked by Whitebox security policy/);

    await expect(
      runPreExecute({
        toolName: 'bash',
        args: { command: 'echo "{}" > .whitebox/turn-receipt.json' },
      })
    ).rejects.toThrow(/Blocked by Whitebox security policy/);

    await expect(
      runPreExecute({
        toolName: 'bash',
        args: { command: `echo '{}' > .white''box/state''.json` },
      })
    ).rejects.toThrow(/Blocked by Whitebox security policy/);

    const repeatedApproval = await commands.get('wb-approve')!.handler({ rawInput: 'ok' });
    expect(repeatedApproval.kind).toBe('info');
    expect(await engine.gatekeeper.readReceipt()).toBeNull();

    const status = await commands.get('wb-status')!.handler({ rawInput: '' });
    expect(status.text).toContain('Pending Human Challenge: None');
  });

  it('allows direct human /wb-approve command to resolve pending Step 3 gate', async () => {
    const ws = await makeTempWorkspace();
    const { ctx, commands } = createMockCordisContext();
    apply(ctx, { workspaceRoot: ws });

    const engine = new WorkflowEngine(ws);
    await engine.initSession();
    await engine.confirmClarification({
      goal: '测试原生审批命令',
      targetPlatforms: ['dsh'],
      constraints: ['零越权'],
      nonGoals: [],
    });
    await engine.submitParts([
      {
        partId: 'P1',
        name: '基础模块',
        responsibility: '实现核心输入校验与格式化逻辑',
        nonResponsibility: '不处理网络请求',
        inputs: ['配置对象'],
        outputs: ['校验结果'],
        acceptanceCriteria: '通过完整单元测试校验',
      },
    ]);
    await engine.submitImportanceAssessments([
      { partId: 'P1', importance: 'LOW', rationale: '低风险基础功能实现，按标准模块规范开发即可' },
    ]);

    const cmd = commands.get('wb-approve')!;
    const res = await cmd.handler({ rawInput: 'P1=HIGH' });
    expect(res.kind).toBe('success');

    const updated = await engine.loadState();
    expect(updated?.phase).toBe('REVIEWED');
    expect(updated?.assessments[0]?.importance).toBe('HIGH');
  });
});

const reviewParts = [
  {
    partId: 'P1',
    name: '核心选择器',
    responsibility: '根据能力目录做模型路由选择',
    nonResponsibility: '不直接请求上游模型',
    inputs: ['模型目录'],
    outputs: ['选定模型'],
    acceptanceCriteria: '读取真实能力清单而非正则猜测',
  },
  {
    partId: 'P2',
    name: '日志格式化',
    responsibility: '把审计对象格式化为文本',
    nonResponsibility: '不负责网络请求',
    inputs: ['审计记录'],
    outputs: ['文本'],
    acceptanceCriteria: '输出包含时间戳',
  },
  {
    partId: 'P3',
    name: '临时脚本',
    responsibility: '一次性数据迁移脚本',
    nonResponsibility: '不进入主流程',
    inputs: ['旧数据'],
    outputs: ['新数据'],
    acceptanceCriteria: '迁移后可删除',
  },
];

async function setupReviewGate() {
  const ws = await makeTempWorkspace();
  const mock = createMockCordisContext();
  apply(mock.ctx, { workspaceRoot: ws });
  const engine = new WorkflowEngine(ws);
  await engine.initSession();
  await engine.confirmClarification({
    goal: '审批语法测试',
    targetPlatforms: ['dsh'],
    constraints: ['硬约束'],
    nonGoals: [],
  });
  await engine.submitParts(reviewParts);
  await engine.submitImportanceAssessments([
    { partId: 'P1', importance: 'LOW', rationale: 'AI 初评为低风险，范围单一且验收明确' },
    { partId: 'P2', importance: 'HIGH', rationale: '影响对外输出格式，需要人工终审把关' },
    { partId: 'P3', importance: 'LOW', rationale: '一次性迁移脚本，用完即删风险低' },
  ]);
  return { ws, engine, commands: mock.commands };
}

async function setupDecisionGate() {
  const ws = await makeTempWorkspace();
  const mock = createMockCordisContext();
  apply(mock.ctx, { workspaceRoot: ws });
  const engine = new WorkflowEngine(ws);
  await engine.initSession();
  await engine.confirmClarification({
    goal: '拍板语法测试',
    targetPlatforms: ['dsh'],
    constraints: ['硬约束'],
    nonGoals: [],
  });
  await engine.submitParts([reviewParts[0]!, reviewParts[1]!]);
  await engine.submitImportanceAssessments([
    { partId: 'P1', importance: 'HIGH', rationale: '核心路由选择逻辑，需对比真实方案' },
    { partId: 'P2', importance: 'LOW', rationale: '纯格式输出工具，逻辑确定风险低' },
  ]);
  const { commands } = mock;
  const approve = await commands.get('wb-approve')!.handler({ rawInput: 'ok' });
  expect(approve.kind).toBe('success');
  await engine.triageParts({});
  await engine.recordSearchSession({
    searchSessionId: 'sess-syntax',
    partId: 'P1',
    queries: ['router'],
    executedAt: '2026-12-08T10:00:00.000Z',
    minStars: 100,
    maxAgeMonths: 6,
    rawCount: 3,
    removedCount: 2,
    allowAiSupplement: true,
    qualifiedRepos: [
      {
        fullName: 'BerriAI/litellm',
        htmlUrl: 'https://github.com/BerriAI/litellm',
        description: 'Model gateway',
        stars: 20000,
        pushedAt: '2026-12-01T00:00:00.000Z',
        archived: false,
        readmeExcerpt: 'router',
        manifestSummary: 'pyproject',
      },
    ],
  });
  await engine.submitCandidateOptions('P1', [
    {
      partId: 'P1',
      optionId: 'A',
      schemeName: 'LiteLLM 网关',
      whatItIs: '统一模型路由网关，像插线板转接头。',
      howItBehaves: '按配置路由，需要独立服务运行。',
      pros: '模型生态丰富。',
      cons: '引入额外进程。',
      userCost: '维护路由配置。',
      notFitFor: '单进程嵌入式场景。',
      source: { kind: 'ai_proposed', verificationMethod: 'ArchUnitTS 禁止正则并验证读取清单' },
    },
  ]);
  await engine.requestHumanDecision();
  return { engine, commands };
}

describe('P8 /wb-approve extended syntax', () => {
  it('Step3 supports relative grade, drop, and custom note in one command', async () => {
    const { engine, commands } = await setupReviewGate();
    // 注意：drop 等结构化指令要放在 custom: 自由文本之前，
    // custom: 之后到下一个零件键之前的内容都会被当成备注。
    const res = await commands
      .get('wb-approve')!
      .handler({ rawInput: 'drop=P3 P1=up P2=custom:优先复用现有日志组件' });
    expect(res.kind).toBe('success');

    const state = await engine.loadState();
    expect(state?.phase).toBe('REVIEWED');
    expect(state?.parts.map((p) => p.partId)).toEqual(['P1', 'P2']);
    const p1 = state?.assessments.find((a) => a.partId === 'P1');
    const p2 = state?.assessments.find((a) => a.partId === 'P2');
    expect(p1?.importance).toBe('HIGH');
    expect(p2?.rationale).toContain('用户指定方案');
    expect(p2?.rationale).toContain('优先复用现有日志组件');
  });

  it('Step3 keeps drop-like text inside custom notes literal', async () => {
    const { engine, commands } = await setupReviewGate();
    const res = await commands
      .get('wb-approve')!
      .handler({ rawInput: 'P1=custom:用 SQLite 删除P2 的旧表，保留 P3 迁移脚本' });
    expect(res.kind).toBe('success');

    const state = await engine.loadState();
    expect(state?.phase).toBe('REVIEWED');
    // P2/P3 都不能被误删，备注原文保留
    expect(state?.parts.map((p) => p.partId)).toEqual(['P1', 'P2', 'P3']);
    const p1 = state?.assessments.find((a) => a.partId === 'P1');
    expect(p1?.rationale).toContain('删除P2 的旧表');
  });

  it('Step3 revise prefix and free text both send the workflow back to DECOMPOSED', async () => {
    const explicit = await setupReviewGate();
    const res1 = await explicit.commands
      .get('wb-approve')!
      .handler({ rawInput: 'revise=P1 验收标准改成单进程内完成' });
    expect(res1.kind).toBe('success');
    expect((await explicit.engine.loadState())?.phase).toBe('DECOMPOSED');

    const freeText = await setupReviewGate();
    const res2 = await freeText.commands
      .get('wb-approve')!
      .handler({ rawInput: '这个拆分不对，P1 不应该独立成零件' });
    expect(res2.kind).toBe('success');
    const state2 = await freeText.engine.loadState();
    expect(state2?.phase).toBe('DECOMPOSED');
  });

  it('Step3 rejects unknown part assignments instead of silently revising', async () => {
    const { commands } = await setupReviewGate();
    const res = await commands.get('wb-approve')!.handler({ rawInput: 'P9=HIGH' });
    expect(res.kind).toBe('error');
    expect(res.text).toMatch(/无法识别/);
  });

  it('Step6 supports select_option, custom_approach, and validates option ids', async () => {
    const { engine, commands } = await setupDecisionGate();
    const bad = await commands.get('wb-approve')!.handler({ rawInput: 'P1=Z' });
    expect(bad.kind).toBe('error');
    expect(bad.text).toMatch(/不属于 P1/);

    const res = await commands.get('wb-approve')!.handler({ rawInput: 'P1=A' });
    expect(res.kind).toBe('success');
    const state = await engine.loadState();
    expect(state?.phase).toBe('DECIDED');
    expect(state?.highDecisions[0]?.selectedOptionId).toBe('A');
  });

  it('Step6 custom approach is locked as user_specified', async () => {
    const { engine, commands } = await setupDecisionGate();
    const res = await commands
      .get('wb-approve')!
      .handler({ rawInput: 'P1=custom:用 SQLite 因为团队熟悉且已有依赖' });
    expect(res.kind).toBe('success');
    const state = await engine.loadState();
    expect(state?.phase).toBe('DECIDED');
    expect(state?.highDecisions[0]?.selectedOptionId).toBe('CUSTOM');
    expect(state?.highDecisions[0]?.source.kind).toBe('user_specified');
  });

  it('Step6 research feedback returns the workflow to OPTIONS_RESEARCH', async () => {
    const { engine, commands } = await setupDecisionGate();
    const res = await commands
      .get('wb-approve')!
      .handler({ rawInput: 'P1=research:再找支持插件机制的轻量方案' });
    expect(res.kind).toBe('success');
    const state = await engine.loadState();
    expect(state?.phase).toBe('OPTIONS_RESEARCH');
  });
});
