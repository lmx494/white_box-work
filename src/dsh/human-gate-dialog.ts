import { WorkflowEngine } from '../core/state-machine.js';
import { renderSolutionCardMarkdown } from '../core/solution-card.js';
import type {
  HighPartDecisionInput,
  HumanPartAdjustment,
  TurnChallenge,
  WorkflowState,
} from '../core/types.js';
import { parseReviewArgs, type ParsedReviewApproval } from './approval-syntax.js';

/**
 * Whitebox 人工门禁的结构化问题构造与答案提交。
 *
 * 两条作答通道共用这里的构造/解析/盖章逻辑：
 * - `ask_user_question` 工具路径（推荐）：agent 在门禁等待时调用宿主官方
 *   ask_user_question 工具；插件在 tools/pre-execute 把 questions 改写为
 *   这里生成的标准问题卡，在 tools/post-execute 拿到用户答案后自动提交。
 * - `/wb-approve` 命令路径：用户直接在聊天里按命令语法回复。
 *
 * 设计取舍：
 * - 答案由宿主 UI 生成、agent 不可伪造，因此可以把答案 JSON 哈希绑进
 *   turn receipt（source: 'dsh_ask_user'）。
 * - ask_user_question 不可用或答案校验失败时，流程退回 /wb-approve 兜底。
 */

// ---- ask_user_question / userQuestions 共用的结构化类型 ----

export interface AskQuestionOption {
  label: string;
  description?: string;
}

export interface AskQuestionItem {
  id: string;
  question: string;
  detail?: string;
  header?: string;
  options?: AskQuestionOption[];
  multiSelect?: boolean;
}

export interface AskQuestionAnswerItem {
  id: string;
  selected: string[];
  custom?: string;
}

export interface AskQuestionAnswer {
  answers: AskQuestionAnswerItem[];
}

const CUSTOM_APPROACH = '自定义方案';
const REQUEST_RESEARCH = '补充研究';
const NO_EXTRA = '无补充';
const FORCE_REVISE = '打回重拆';
const ADOPT_AI = '采纳 AI 建议';

function answerMap(answer: AskQuestionAnswer): Map<string, AskQuestionAnswerItem> {
  return new Map((answer.answers ?? []).map((a) => [a.id, a]));
}

function selectedOf(item: AskQuestionAnswerItem | undefined): string | undefined {
  return item?.selected?.find((s) => typeof s === 'string' && s.trim().length > 0);
}

function customTextOf(item: AskQuestionAnswerItem | undefined): string {
  return (item?.custom ?? '').trim();
}

/* ------------------------- Step 3 人审 ------------------------- */

function buildReviewQuestions(state: WorkflowState): AskQuestionItem[] {
  const questions: AskQuestionItem[] = state.parts.map((part) => {
    const assessment = state.assessments.find((a) => a.partId === part.partId);
    const detail = [
      `职责：${part.responsibility}`,
      `不负责：${part.nonResponsibility}`,
      `验收：${part.acceptanceCriteria}`,
      `AI 初评：${assessment?.importance ?? '?'} — ${assessment?.rationale ?? ''}`,
      assessment?.riskFlags?.length
        ? `风险提示：${assessment.riskFlags.join('；')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      id: `imp:${part.partId}`,
      header: 'Step3 零件终审',
      question: `${part.partId} ${part.name}`,
      detail,
      options: [
        {
          label: ADOPT_AI,
          description: `采纳 AI 初评（${assessment?.importance ?? '未评'}），不再改动`,
        },
        { label: 'HIGH', description: '高重要性：方案需要你拍板' },
        { label: 'LOW', description: '低重要性：AI 自行决定实现方式' },
      ],
    };
  });

  questions.push({
    id: 'extra',
    header: '其他',
    question: '删除零件 / 备注 / 打回（可留空）',
    detail:
      '写法：drop=P1 删零件；P1=custom:备注 加备注；revise=理由 或任意说明=打回重拆。' +
      '打回会忽略上方等级选择；结构化指令与等级选择可同时生效。',
    options: [
      { label: NO_EXTRA, description: '无补充' },
      { label: FORCE_REVISE, description: '打回重拆（在 Other 写理由）' },
    ],
  });
  return questions;
}

/** 合并等级勾选与"其他"文本解析出的调整；drop 优先于同零件的其他调整。 */
function mergeAdjustments(
  diffs: HumanPartAdjustment[],
  extras: HumanPartAdjustment[]
): HumanPartAdjustment[] {
  const map = new Map<string, HumanPartAdjustment>();
  for (const adj of [...diffs, ...extras]) {
    const cur = map.get(adj.partId);
    if (adj.drop) {
      map.set(adj.partId, { partId: adj.partId, drop: true });
      continue;
    }
    if (cur?.drop) continue;
    map.set(adj.partId, {
      partId: adj.partId,
      importance: adj.importance ?? cur?.importance,
      customPlanNote: adj.customPlanNote ?? cur?.customPlanNote,
    });
  }
  return [...map.values()].filter(
    (a) => a.drop || a.importance || a.customPlanNote
  );
}

export function reviewAnswersToInput(
  state: WorkflowState,
  answer: AskQuestionAnswer
): ParsedReviewApproval {
  const byId = answerMap(answer);
  const diffs: HumanPartAdjustment[] = [];
  const current = new Map(
    state.assessments.map((a) => [a.partId, a.importance] as const)
  );

  for (const part of state.parts) {
    const sel = selectedOf(byId.get(`imp:${part.partId}`));
    // ADOPT_AI（采纳 AI 初评）与未作答都不产生 diff：保持 state.assessments 里的原评。
    if (sel === 'HIGH' || sel === 'LOW') {
      if (sel !== current.get(part.partId)) {
        diffs.push({ partId: part.partId, importance: sel });
      }
    }
  }

  const extra = byId.get('extra');
  const extraSel = selectedOf(extra);
  const extraText = customTextOf(extra);

  if (extraSel === FORCE_REVISE) {
    return {
      approved: false,
      adjustments: [],
      reviewerNote: extraText || '用户在审批对话框中要求打回重拆',
    };
  }
  if (!extraText) {
    return { approved: true, adjustments: diffs };
  }

  // "其他"文本复用 /wb-approve 的解析器：结构化指令生效，
  // 无法识别的自由文本按 revise 打回（此时等级勾选一并作废）。
  const parsed = parseReviewArgs(extraText, state);
  if (!parsed.approved) {
    return parsed;
  }
  return {
    approved: true,
    adjustments: mergeAdjustments(diffs, parsed.adjustments),
    reviewerNote: parsed.reviewerNote,
  };
}

/* ------------------------- Step 6 方案拍板 ------------------------- */

function buildDecisionQuestions(state: WorkflowState): AskQuestionItem[] {
  const questions: AskQuestionItem[] = [];
  for (const partId of state.highPartQueue) {
    const part = state.parts.find((p) => p.partId === partId);
    const cards = state.candidateSolutions.filter((c) => c.partId === partId);
    questions.push({
      id: `dec:${partId}`,
      header: 'Step6 方案拍板',
      question: `${partId} ${part?.name ?? ''}`,
      detail: cards.map(renderSolutionCardMarkdown).join('\n\n'),
      options: [
        ...cards.map((c) => ({
          label: c.optionId,
          description: `${c.schemeName} — 优：${c.pros}｜代价：${c.cons}`,
        })),
        {
          label: CUSTOM_APPROACH,
          description: '候选都不合适：在 Other 写自定义方案（至少 4 字）',
        },
        {
          label: REQUEST_RESEARCH,
          description: '信息不够：在 Other 写要补充的研究方向',
        },
      ],
    });
  }
  return questions;
}

export function decisionAnswersToInputs(
  state: WorkflowState,
  answer: AskQuestionAnswer
): HighPartDecisionInput[] {
  const byId = answerMap(answer);
  const decisions: HighPartDecisionInput[] = [];

  for (const partId of state.highPartQueue) {
    const item = byId.get(`dec:${partId}`);
    const sel = selectedOf(item);
    if (!sel) {
      throw new Error(`对话框中缺少 ${partId} 的方案决策`);
    }
    const note = customTextOf(item);

    // 先匹配真实候选再判哨兵：optionId 由 agent 自定，可能恰好叫
    // "自定义方案"/"补充研究"——撞名时应选中候选而不是触发哨兵分支。
    const exists = state.candidateSolutions.some(
      (c) => c.partId === partId && c.optionId === sel
    );
    if (exists) {
      decisions.push({ partId, action: 'select_option', selectedOptionId: sel });
      continue;
    }
    if (sel === CUSTOM_APPROACH) {
      if (note.length < 4) {
        throw new Error(
          `${partId} 选择了自定义方案但 Other 栏未填写说明（至少 4 字）`
        );
      }
      decisions.push({ partId, action: 'custom_approach', customApproach: note });
      continue;
    }
    if (sel === REQUEST_RESEARCH) {
      decisions.push({
        partId,
        action: 'request_research',
        researchFeedback: note || undefined,
      });
      continue;
    }
    throw new Error(`选项 "${sel}" 不属于 ${partId}`);
  }
  return decisions;
}

/* ------------------------- 门禁问题与提交 ------------------------- */

/**
 * 若状态正处于人工门禁等待（Step3 人审 / Step6 拍板且 challenge 未消费），
 * 返回该门禁的标准问题卡；否则返回 undefined。
 */
export function gateQuestionsForState(
  state: WorkflowState
): { isReview: boolean; questions: AskQuestionItem[] } | undefined {
  const challenge = state.pendingChallenge;
  if (
    !challenge ||
    challenge.consumedAt ||
    (state.phase !== 'WAITING_HUMAN_REVIEW' &&
      state.phase !== 'WAITING_HUMAN_DECISION')
  ) {
    return undefined;
  }
  const isReview = state.phase === 'WAITING_HUMAN_REVIEW';
  return {
    isReview,
    questions: isReview
      ? buildReviewQuestions(state)
      : buildDecisionQuestions(state),
  };
}

/**
 * 校验答案 → 盖章 turn receipt → 提交状态机。
 * 校验失败抛错且不消耗 receipt；成功后 challenge 被消费、相位推进。
 */
export async function submitGateAnswers(opts: {
  engine: WorkflowEngine;
  state: WorkflowState;
  challenge: TurnChallenge;
  isReview: boolean;
  answer: AskQuestionAnswer;
  source: 'dsh_dialog' | 'dsh_ask_user';
}): Promise<void> {
  const { engine, state, challenge, isReview, answer, source } = opts;
  const parsed = isReview
    ? reviewAnswersToInput(state, answer)
    : decisionAnswersToInputs(state, answer);

  const utterance = JSON.stringify(answer.answers ?? []);
  await engine.gatekeeper.stampReceipt({
    challenge,
    source,
    userUtterance: utterance,
  });
  if (isReview) {
    await engine.submitHumanReview(parsed as ParsedReviewApproval);
  } else {
    await engine.submitHumanDecisions(parsed as HighPartDecisionInput[]);
  }
}
