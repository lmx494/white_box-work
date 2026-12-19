import type { HighPartDecisionInput, HumanPartAdjustment, WorkflowState } from '../core/types.js';
export interface ParsedReviewApproval {
    approved: boolean;
    adjustments: HumanPartAdjustment[];
    reviewerNote?: string;
}
/**
 * Step 3 人审语法：
 *   ok / approve / 同意            批准
 *   P1=HIGH|LOW|up|down|提高|降低   改等级（up/提高 -> HIGH，down/降低 -> LOW）
 *   drop=P1 / P1=drop / P1删除      删除零件
 *   P1=custom:备注                  给零件加方案备注
 *   revise=... / 其他 / 其它任意说明  打回重拆（approved=false，自由文本）
 */
export declare function parseReviewArgs(rawInput: string, state: WorkflowState): ParsedReviewApproval;
/**
 * Step 6 拍板语法（每个高重要性零件都必须有决策）：
 *   P1=A / P1=OPT_B                  选择候选方案编号
 *   P1=custom:自定义方案说明          记为用户指定方案（至少 4 字）
 *   P1=research:再找什么 / P1=research  退回补充研究（可带反馈）
 */
export declare function parseDecisionArgs(rawInput: string, state: WorkflowState): HighPartDecisionInput[];
