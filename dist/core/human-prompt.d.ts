import type { WorkflowState } from './types.js';
/**
 * Step 3 人审提示卡：当前零件、AI 初评等级、理由与风险，以及可直接执行的命令。
 */
export declare function renderHumanReviewPrompt(state: WorkflowState): string;
/**
 * Step 6 拍板提示卡：每个高重要性零件的 6 字段方案卡 + 可执行命令。
 */
export declare function renderHumanDecisionPrompt(state: WorkflowState): string;
