import { describe, expect, it } from 'vitest';
import {
  decisionAnswersToInputs,
  reviewAnswersToInput,
} from '../src/dsh/human-gate-dialog.js';
import type { WorkflowState } from '../src/core/types.js';

function reviewState(): WorkflowState {
  return {
    version: 1,
    sessionId: 's1',
    workspaceRoot: '/tmp/wb',
    phase: 'WAITING_HUMAN_REVIEW',
    createdAt: '',
    updatedAt: '',
    parts: [
      {
        partId: 'P1',
        name: '模型选择器',
        responsibility: 'r',
        nonResponsibility: 'n',
        inputs: [],
        outputs: [],
        acceptanceCriteria: 'a',
      },
      {
        partId: 'P2',
        name: '日志格式化',
        responsibility: 'r',
        nonResponsibility: 'n',
        inputs: [],
        outputs: [],
        acceptanceCriteria: 'a',
      },
      {
        partId: 'P3',
        name: '旧模块',
        responsibility: 'r',
        nonResponsibility: 'n',
        inputs: [],
        outputs: [],
        acceptanceCriteria: 'a',
      },
    ],
    assessments: [
      { partId: 'P1', importance: 'HIGH', rationale: '涉及路由', riskFlags: [] },
      { partId: 'P2', importance: 'LOW', rationale: '纯格式化', riskFlags: [] },
      { partId: 'P3', importance: 'LOW', rationale: '遗留', riskFlags: [] },
    ],
    lowLocks: [],
    highPartQueue: [],
    searchSessions: [],
    candidateSolutions: [],
    highDecisions: [],
    usedNonces: [],
  } as WorkflowState;
}

function decisionState(): WorkflowState {
  const base = reviewState();
  base.phase = 'WAITING_HUMAN_DECISION';
  base.highPartQueue = ['P1'];
  base.candidateSolutions = [
    {
      partId: 'P1',
      optionId: 'A',
      schemeName: '方案A',
      whatItIs: 'w',
      howItBehaves: 'h',
      pros: 'p',
      cons: 'c',
      userCost: 'u',
      notFitFor: 'n',
      source: { kind: 'ai_proposed', verificationMethod: 'v' },
    },
    {
      partId: 'P1',
      optionId: 'B',
      schemeName: '方案B',
      whatItIs: 'w',
      howItBehaves: 'h',
      pros: 'p',
      cons: 'c',
      userCost: 'u',
      notFitFor: 'n',
      source: { kind: 'ai_proposed', verificationMethod: 'v' },
    },
  ];
  return base;
}

const ans = (id: string, selected: string[], custom?: string) => ({
  id,
  selected,
  custom,
});

describe('human-gate-dialog: Step3 answer mapping', () => {
  it('only emits adjustments for grades the user actually changed', () => {
    const out = reviewAnswersToInput(reviewState(), {
      answers: [ans('imp:P1', ['HIGH']), ans('imp:P2', ['HIGH']), ans('imp:P3', ['LOW']), ans('extra', ['无补充'])],
    });
    expect(out.approved).toBe(true);
    expect(out.adjustments).toEqual([{ partId: 'P2', importance: 'HIGH' }]);
  });

  it('merges structured text from the Other field (drop + custom note)', () => {
    const out = reviewAnswersToInput(reviewState(), {
      answers: [
        ans('imp:P1', ['LOW']),
        ans('imp:P2', ['LOW']),
        ans('imp:P3', ['LOW']),
        ans('extra', ['无补充'], 'drop=P3 P1=custom:用 SQLite 做路由表'),
      ],
    });
    expect(out.approved).toBe(true);
    expect(out.adjustments).toContainEqual({ partId: 'P3', drop: true });
    // P1 同时被勾选降级和备注：importance 与 customPlanNote 合并共存
    const p1 = out.adjustments.find((a) => a.partId === 'P1');
    expect(p1?.importance).toBe('LOW');
    expect(p1?.customPlanNote).toBe('用 SQLite 做路由表');
  });

  it('free text in Other rejects the review (revise) and discards grade picks', () => {
    const out = reviewAnswersToInput(reviewState(), {
      answers: [
        ans('imp:P1', ['LOW']),
        ans('imp:P2', ['LOW']),
        ans('imp:P3', ['LOW']),
        ans('extra', ['无补充'], 'P2 不要做了，验收改成单测覆盖'),
      ],
    });
    expect(out.approved).toBe(false);
    expect(out.reviewerNote).toContain('P2 不要做了');
  });

  it('打回重拆 selection rejects with the custom text as reviewerNote', () => {
    const out = reviewAnswersToInput(reviewState(), {
      answers: [ans('extra', ['打回重拆'], '整体重来')],
    });
    expect(out.approved).toBe(false);
    expect(out.reviewerNote).toBe('整体重来');
  });
});

describe('human-gate-dialog: Step6 answer mapping', () => {
  it('maps option selection, custom approach, and research feedback', () => {
    const state = decisionState();
    state.highPartQueue = ['P1', 'P2'];
    state.candidateSolutions.push({
      ...state.candidateSolutions[0]!,
      partId: 'P2',
      optionId: 'A',
    });
    state.candidateSolutions.push({
      ...state.candidateSolutions[0]!,
      partId: 'P2',
      optionId: 'B',
    });
    const out = decisionAnswersToInputs(state, {
      answers: [
        ans('dec:P1', ['A']),
        ans('dec:P2', ['自定义方案'], '直接用 JSON 文件存配置'),
      ],
    });
    expect(out).toEqual([
      { partId: 'P1', action: 'select_option', selectedOptionId: 'A' },
      { partId: 'P2', action: 'custom_approach', customApproach: '直接用 JSON 文件存配置' },
    ]);
  });

  it('research selection carries optional feedback', () => {
    const out = decisionAnswersToInputs(decisionState(), {
      answers: [ans('dec:P1', ['补充研究'], '想看下 wasm 方案')],
    });
    expect(out).toEqual([
      {
        partId: 'P1',
        action: 'request_research',
        researchFeedback: '想看下 wasm 方案',
      },
    ]);
  });

  it('rejects missing decision, unknown option, and too-short custom note', () => {
    expect(() =>
      decisionAnswersToInputs(decisionState(), { answers: [] })
    ).toThrow('缺少 P1');
    expect(() =>
      decisionAnswersToInputs(decisionState(), {
        answers: [ans('dec:P1', ['Z'])],
      })
    ).toThrow('不属于 P1');
    expect(() =>
      decisionAnswersToInputs(decisionState(), {
        answers: [ans('dec:P1', ['自定义方案'], '短')],
      })
    ).toThrow('至少 4 字');
  });
});
