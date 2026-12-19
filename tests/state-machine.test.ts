import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  renderSolutionCardMarkdown,
  validateCandidateSolution,
} from '../src/core/solution-card.js';
import { WorkflowEngine } from '../src/core/state-machine.js';
import type { CandidateSolution, PartSpec } from '../src/core/types.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whitebox-sm-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

const sampleParts: PartSpec[] = [
  {
    partId: 'P_SELECTOR',
    name: '模型选择器',
    responsibility: '根据真实模型能力目录与用户预算配置做路由选择',
    nonResponsibility: '不负责直接请求上游大模型推理接口',
    inputs: ['可用模型目录 JSON', '用户任务配置'],
    outputs: ['选定模型 ID 与理由'],
    acceptanceCriteria: '禁用正则猜测，必须读取真实能力注册表并有单测覆盖',
    forbidRegexFallback: true,
    targetPaths: ['src/selector'],
  },
  {
    partId: 'P_FORMATTER',
    name: '日志格式化器',
    responsibility: '将结构化审计对象格式化为纯文本报表',
    nonResponsibility: '不负责网络请求或持久化存储',
    inputs: ['审计记录数组'],
    outputs: ['格式化字符串'],
    acceptanceCriteria: '输出包含时间戳与事件名',
  },
];

describe('P1 + P2 + P4: WorkflowEngine state machine, Turn-Nonce gate, and solution cards', () => {
  it('enforces full step sequence and blocks AI from self-approving Step 3 or Step 6 without a host TurnReceipt', async () => {
    const ws = await makeTempWorkspace();
    const engine = new WorkflowEngine(ws);

    await engine.initSession();

    // Cannot jump straight to Step 1 before clarification
    await expect(engine.submitParts(sampleParts)).rejects.toThrow(
      /ERR_INVALID_PHASE_TRANSITION/
    );

    await engine.confirmClarification({
      goal: '构建可控模型选择器',
      targetPlatforms: ['dsh'],
      constraints: ['禁止正则猜模型'],
      nonGoals: ['暂不支持图像生成'],
    });

    // Reject placeholder decomposition
    await expect(
      engine.submitParts([
        {
          ...sampleParts[0]!,
          acceptanceCriteria: 'TBD',
        },
      ])
    ).rejects.toThrow(/placeholder/i);

    await engine.submitParts(sampleParts);

    // Reject incomplete Step 2 assessment (missing P_FORMATTER)
    await expect(
      engine.submitImportanceAssessments([
        {
          partId: 'P_SELECTOR',
          importance: 'HIGH',
          rationale: '核心选择逻辑，绝不能用正则凑合',
        },
      ])
    ).rejects.toThrow(/ERR_MISSING_PART_ASSESSMENT/);

    // Complete Step 2 -> enters WAITING_HUMAN_REVIEW with pendingChallenge
    const step2State = await engine.submitImportanceAssessments([
      {
        partId: 'P_SELECTOR',
        importance: 'HIGH',
        rationale: '核心路由选择逻辑，需对比真实方案',
      },
      {
        partId: 'P_FORMATTER',
        importance: 'LOW',
        rationale: '纯格式输出工具，逻辑确定且风险低',
      },
    ]);
    expect(step2State.phase).toBe('WAITING_HUMAN_REVIEW');
    expect(step2State.pendingChallenge).toBeDefined();

    // Write access MUST be blocked while waiting for human review
    const writeCheck = await engine.checkWriteAccess();
    expect(writeCheck.allowed).toBe(false);

    // Anti-forgery check: AI CANNOT submit human review without a real host TurnReceipt
    await expect(
      engine.submitHumanReview({ approved: true, adjustments: [] })
    ).rejects.toThrow(/ERR_MISSING_USER_TURN_RECEIPT/);

    // Explicit host approval command stamps a TurnReceipt
    await engine.gatekeeper.stampReceipt({
      challenge: step2State.pendingChallenge!,
      source: 'dsh_command',
      userUtterance: '同意当前分类，继续。',
    });

    const reviewed = await engine.submitHumanReview({
      approved: true,
      adjustments: [],
    });
    expect(reviewed.phase).toBe('REVIEWED');

    // Replay same receipt / already-consumed challenge must fail
    await expect(
      engine.submitHumanReview({ approved: true, adjustments: [] })
    ).rejects.toThrow(/ERR_INVALID_PHASE_TRANSITION/);

    // Step 4 triage
    const triaged = await engine.triageParts({
      P_FORMATTER: '使用固定模板拼接',
    });
    expect(triaged.phase).toBe('OPTIONS_RESEARCH');
    expect(triaged.lowLocks).toHaveLength(1);
    expect(triaged.lowLocks[0]!.partId).toBe('P_FORMATTER');
    expect(triaged.highPartQueue).toEqual(['P_SELECTOR']);

    // Step 5: record GitHub search with < 3 qualified repos -> allows AI supplement
    const searchSessionId = 'sess01';
    await engine.recordSearchSession({
      searchSessionId,
      partId: 'P_SELECTOR',
      queries: ['llm router typescript'],
      executedAt: '2026-12-08T10:00:00.000Z',
      minStars: 100,
      maxAgeMonths: 6,
      rawCount: 5,
      removedCount: 4,
      allowAiSupplement: true,
      qualifiedRepos: [
        {
          fullName: 'BerriAI/litellm',
          htmlUrl: 'https://github.com/BerriAI/litellm',
          description: 'Model gateway & router',
          stars: 20000,
          pushedAt: '2026-12-01T00:00:00.000Z',
          archived: false,
          readmeExcerpt: 'Unified model routing...',
          manifestSummary: 'pyproject.toml',
        },
      ],
    });

    // Reject fabricated GitHub stars or missing card fields
    const fabricatedCard: CandidateSolution = {
      partId: 'P_SELECTOR',
      optionId: 'A',
      schemeName: 'LiteLLM 网关',
      whatItIs: '把多家模型接口统一封装成路由网关，就像插线板转接头。',
      howItBehaves: '按配置权重路由，需要本地或独立服务运行。',
      pros: '支持模型丰富，不靠正则猜。',
      cons: '引入独立服务进程，跨语言维护。',
      userCost: '需要维护一份 YAML 路由表和启动代理进程。',
      notFitFor: '只需要极轻量嵌入式单进程的场景。',
      source: {
        kind: 'github',
        searchSessionId,
        repoFullName: 'BerriAI/litellm',
        repoUrl: 'https://github.com/BerriAI/litellm',
        stars: 99999, // fabricated mismatch
        pushedAt: '2026-12-01T00:00:00.000Z',
      },
    };
    await expect(
      engine.submitCandidateOptions('P_SELECTOR', [fabricatedCard])
    ).rejects.toThrow(/ERR_STAR_MISMATCH/);

    // Valid GitHub card + AI supplement card (< 3 GitHub results)
    const validGhCard: CandidateSolution = {
      ...fabricatedCard,
      source: {
        kind: 'github',
        searchSessionId,
        repoFullName: 'BerriAI/litellm',
        repoUrl: 'https://github.com/BerriAI/litellm',
        stars: 20000,
        pushedAt: '2026-12-01T00:00:00.000Z',
      },
    };
    const validAiCard: CandidateSolution = {
      partId: 'P_SELECTOR',
      optionId: 'B',
      schemeName: '结构化能力矩阵路由器',
      whatItIs: '读取模型真实 JSON 能力清单并按硬字段过滤评分，就像查火车时刻表买票。',
      howItBehaves: '每次新增模型只需填能力表，输入明确约束条件后确定输出排序。',
      pros: '零外部代理进程，纯 TS 可单测。',
      cons: '新模型上线时需要同步更新能力目录 JSON。',
      userCost: '需要确认一份初始模型能力配置表。',
      notFitFor: '没有结构化能力字段、全靠自然语言猜测的需求。',
      source: {
        kind: 'ai_proposed',
        verificationMethod: '用 ArchUnitTS 禁止 selector 目录出现正则并验证读取 JSON 清单',
      },
      expectedDependencies: ['zod'],
      forbidRegexInPaths: ['src/selector'],
    };
    expect(() => validateCandidateSolution(validAiCard, [])).toThrow(/ERR_SEARCH_REQUIRED_FIRST/);

    const withOptions = await engine.submitCandidateOptions('P_SELECTOR', [
      validGhCard,
      validAiCard,
    ]);
    expect(withOptions.candidateSolutions).toHaveLength(2);
    expect(renderSolutionCardMarkdown(validAiCard)).toContain('- 这是什么：');
    expect(renderSolutionCardMarkdown(validAiCard)).toContain('- 不适合：');

    const waitingDecision = await engine.requestHumanDecision();
    expect(waitingDecision.phase).toBe('WAITING_HUMAN_DECISION');

    // Step 6 also blocks without TurnReceipt
    await expect(
      engine.submitHumanDecisions([
        { partId: 'P_SELECTOR', action: 'select_option', selectedOptionId: 'B' },
      ])
    ).rejects.toThrow(/ERR_MISSING_USER_TURN_RECEIPT/);

    await engine.gatekeeper.stampReceipt({
      challenge: waitingDecision.pendingChallenge!,
      source: 'dsh_command',
      userUtterance: 'P_SELECTOR 选 B',
    });

    const decided = await engine.submitHumanDecisions([
      { partId: 'P_SELECTOR', action: 'select_option', selectedOptionId: 'B' },
    ]);
    expect(decided.phase).toBe('DECIDED');
    expect(decided.highDecisions).toHaveLength(1);
    expect(decided.highDecisions[0]!.expectedDependencies).toEqual(['zod']);

    expect((await engine.checkWriteAccess()).allowed).toBe(true);

    // Audit hash chain verification passes, and detects tampering
    const integrityOk = await engine.ledger.verifyIntegrity();
    expect(integrityOk.valid).toBe(true);
    expect(integrityOk.count).toBeGreaterThanOrEqual(7);

    const rawAudit = await fs.readFile(engine.ledger.filePath, 'utf8');
    await fs.writeFile(
      engine.ledger.filePath,
      rawAudit.replace('STEP4_PARTS_TRIAGED', 'TAMPERED_EVENT'),
      'utf8'
    );
    const integrityBroken = await engine.ledger.verifyIntegrity();
    expect(integrityBroken.valid).toBe(false);
    expect(integrityBroken.error).toMatch(/Tampered payload/i);
  });
});
