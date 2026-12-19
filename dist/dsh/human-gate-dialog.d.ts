import { WorkflowEngine } from '../core/state-machine.js';
import type { HighPartDecisionInput, TurnChallenge, WorkflowState } from '../core/types.js';
import { type ParsedReviewApproval } from './approval-syntax.js';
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
export declare function reviewAnswersToInput(state: WorkflowState, answer: AskQuestionAnswer): ParsedReviewApproval;
export declare function decisionAnswersToInputs(state: WorkflowState, answer: AskQuestionAnswer): HighPartDecisionInput[];
/**
 * 若状态正处于人工门禁等待（Step3 人审 / Step6 拍板且 challenge 未消费），
 * 返回该门禁的标准问题卡；否则返回 undefined。
 */
export declare function gateQuestionsForState(state: WorkflowState): {
    isReview: boolean;
    questions: AskQuestionItem[];
} | undefined;
/**
 * 校验答案 → 盖章 turn receipt → 提交状态机。
 * 校验失败抛错且不消耗 receipt；成功后 challenge 被消费、相位推进。
 */
export declare function submitGateAnswers(opts: {
    engine: WorkflowEngine;
    state: WorkflowState;
    challenge: TurnChallenge;
    isReview: boolean;
    answer: AskQuestionAnswer;
    source: 'dsh_dialog' | 'dsh_ask_user';
}): Promise<void>;
