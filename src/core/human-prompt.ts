import { renderSolutionCardMarkdown } from './solution-card.js';
import type { WorkflowState } from './types.js';

function cell(value: string): string {
  return value.replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
}

/**
 * Step 3 人审提示卡：当前零件、AI 初评等级、理由与风险，以及可直接执行的命令。
 */
export function renderHumanReviewPrompt(state: WorkflowState): string {
  const lines: string[] = ['## Step 3 人审：零件拆分与重要性', ''];
  lines.push('| 零件 | 名称 | 等级 | 理由 / 风险提示 |');
  lines.push('|---|---|---|---|');
  for (const part of state.parts) {
    const assessment = state.assessments.find((a) => a.partId === part.partId);
    const rationale = assessment?.rationale ?? '（未评分）';
    const risk = assessment?.riskFlags?.length
      ? `（风险：${assessment.riskFlags.join('；')}）`
      : '';
    lines.push(
      `| ${cell(part.partId)} | ${cell(part.name)} | ${assessment?.importance ?? '?'} | ${cell(rationale)}${cell(risk)} |`
    );
  }
  lines.push('', '可执行命令：');
  lines.push('- `/wb-approve ok` — 批准当前拆分与等级');
  lines.push('- `/wb-approve P1=HIGH P2=LOW` — 直接改等级');
  lines.push('- `/wb-approve P1=up P2=down` — 相对调整（提高/降低）');
  lines.push('- `/wb-approve drop=P2` — 删除零件');
  lines.push('- `/wb-approve P1=custom:备注` — 给零件加方案备注');
  lines.push('- `/wb-approve revise=要改什么` — 打回重拆（自由文本）');
  lines.push('- 其他任意说明也会按 revise 处理');
  return lines.join('\n');
}

/**
 * Step 6 拍板提示卡：每个高重要性零件的 6 字段方案卡 + 可执行命令。
 */
export function renderHumanDecisionPrompt(state: WorkflowState): string {
  const lines: string[] = ['## Step 6 拍板：高重要性零件方案对比', ''];
  for (const partId of state.highPartQueue) {
    const part = state.parts.find((p) => p.partId === partId);
    const cards = state.candidateSolutions.filter((c) => c.partId === partId);
    lines.push(`### ${partId} ${part?.name ?? ''}`, '');
    for (const card of cards) {
      lines.push(renderSolutionCardMarkdown(card), '');
    }
  }
  lines.push('可执行命令：');
  lines.push('- `/wb-approve P1=A P2=B` — 按方案编号选择');
  lines.push('- `/wb-approve P1=custom:自定义方案说明` — 记为用户指定方案');
  lines.push('- `/wb-approve P1=research:再找什么` — 退回补充研究（可带反馈）');
  lines.push('每个高重要性零件都必须给出决策；任一 research 会让流程回到方案研究。');
  return lines.join('\n');
}
