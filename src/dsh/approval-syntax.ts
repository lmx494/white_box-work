import type {
  HighPartDecisionInput,
  HumanPartAdjustment,
  WorkflowState,
} from '../core/types.js';

const OK_WORDS = /^(ok|approve|同意|批准|通过)$/i;

/** Step 3 可用的等级取值：绝对值与相对方向都归一到 HIGH/LOW。 */
const REVIEW_VALUE_MAP: Record<string, 'HIGH' | 'LOW'> = {
  high: 'HIGH',
  low: 'LOW',
  up: 'HIGH',
  down: 'LOW',
  高: 'HIGH',
  低: 'LOW',
  提高: 'HIGH',
  降低: 'LOW',
  升: 'HIGH',
  降: 'LOW',
};

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把 `P1=A, P2=custom:说明` 这类输入切成"已知零件键"的赋值段。
 * 只把 validIds 里的键当作新赋值起点，避免 `custom:`/`research:` 内部的冒号被误切。
 */
function splitKnownAssignments(input: string, validIds: Set<string>) {
  const keyRe = /([A-Za-z0-9_-]+)\s*[:=：]/g;
  const starts: { index: number; partId: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = keyRe.exec(input)) !== null) {
    if (validIds.has(m[1]!)) {
      starts.push({ index: m.index, partId: m[1]! });
    }
  }
  const prefix = starts.length > 0 ? input.slice(0, starts[0]!.index) : input;
  const items = starts.map((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1]!.index : input.length;
    const raw = input.slice(s.index, end);
    const value = raw
      .replace(/^[A-Za-z0-9_-]+\s*[:=：]\s*/, '')
      .replace(/[\s,;，；、]+$/g, '')
      .trim();
    return { partId: s.partId, value };
  });
  return { items, prefix };
}

function assertCleanPrefix(prefix: string, usage: string): void {
  const clean = prefix.replace(/[\s,;，；、]/g, '');
  if (clean && !OK_WORDS.test(clean)) {
    throw new Error(`无法识别的内容 "${clean}"。${usage}`);
  }
}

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
export function parseReviewArgs(rawInput: string, state: WorkflowState): ParsedReviewApproval {
  const trimmed = rawInput.trim();
  if (!trimmed || OK_WORDS.test(trimmed)) {
    return { approved: true, adjustments: [] };
  }

  const reviseMatch = /^(?:revise|other|修改|改|其他|其它|反馈)\s*[:=：]?\s*([\s\S]+)$/i.exec(
    trimmed
  );
  if (reviseMatch) {
    const note = reviseMatch[1]!.trim();
    if (note.length < 2) {
      throw new Error('revise/其他 需要说明要改什么（至少 2 个字）');
    }
    return { approved: false, adjustments: [], reviewerNote: note };
  }

  const partIds = new Set(state.parts.map((p) => p.partId));
  const adjustments: HumanPartAdjustment[] = [];

  const SEP = '[\\s,;，；、]';
  // drop=P1 / 删除=P1 / delete=P1
  const kwWithSep = new RegExp(
    `(^|${SEP})(drop|delete|删除|删掉|删)\\s*[:=：]\\s*([A-Za-z0-9_-]+)`,
    'gi'
  );
  // 删除P1 / 删掉P1 / 删P1（关键词在前）
  const kwBare = new RegExp(
    `(^|${SEP})(删除|删掉|删)\\s*([A-Za-z0-9_-]+)(?![A-Za-z0-9_-])`,
    'g'
  );
  // P1删除 / P1删掉 / P1删（只匹配真实零件 id，避免误伤英文单词）
  const sortedIds = [...partIds].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const pidFirst =
    sortedIds.length > 0
      ? new RegExp(
          `(?<![A-Za-z0-9_-])(${sortedIds.join('|')})\\s*(删除|删掉|删)(?![A-Za-z0-9_-])`,
          'g'
        )
      : null;

  const pushDrop = (pid: string) => {
    if (!partIds.has(pid)) return;
    if (!adjustments.some((a) => a.partId === pid && a.drop)) {
      adjustments.push({ partId: pid, drop: true });
    }
  };

  /**
   * 从一段文本里抽出删零件指令并返回清理后的文本。
   * 只对结构化片段调用；custom:/note:/备注: 自由文本整体跳过，
   * 备注里的 "删除P1" / "SQLite 删除" 一律按字面保留。
   */
  const extractDrops = (text: string): string => {
    let out = text;
    for (const re of [kwWithSep, kwBare]) {
      re.lastIndex = 0;
      out = out.replace(re, (_m, sep: string, _kw: string, pid: string) => {
        pushDrop(pid);
        return sep;
      });
    }
    if (pidFirst) {
      pidFirst.lastIndex = 0;
      out = out.replace(pidFirst, (_m, pid: string) => {
        pushDrop(pid);
        return ' ';
      });
    }
    return out.replace(/[\s,;，；、]+/g, ' ').trim();
  };

  const { items, prefix: rawPrefix } = splitKnownAssignments(trimmed, partIds);
  const prefix = extractDrops(rawPrefix);
  if (items.length > 0 || adjustments.length > 0) {
    assertCleanPrefix(
      prefix,
      'Step3 只支持 ok / P=HIGH|LOW|up|down|drop|custom:备注 / drop=P / revise=自由文本。'
    );
  }

  for (const item of items) {
    const isFreeText = /^(?:custom|note|备注)\s*[:：]/i.test(item.value);
    const value = isFreeText ? item.value : extractDrops(item.value);
    if (/^(drop|delete|删|删除)$/i.test(value)) {
      pushDrop(item.partId);
      continue;
    }
    const importance = REVIEW_VALUE_MAP[value.toLowerCase()];
    if (importance) {
      adjustments.push({ partId: item.partId, importance });
      continue;
    }
    const custom = /^(?:custom|note|备注)\s*[:：]\s*([\s\S]+)$/i.exec(value);
    if (custom) {
      const note = custom[1]!.trim();
      if (note.length < 4) {
        throw new Error(`${item.partId} 的 custom 备注至少 4 个字`);
      }
      adjustments.push({ partId: item.partId, customPlanNote: note });
      continue;
    }
    throw new Error(
      `无法识别 ${item.partId} 的调整值 "${value}"。Step3 可用：HIGH/LOW/up/down/drop/custom:备注`
    );
  }

  if (items.length === 0 && adjustments.length === 0) {
    if (/[A-Za-z0-9_-]+\s*[:=：]/.test(prefix)) {
      throw new Error(`无法识别的零件或语法：${trimmed}`);
    }
    // 无法结构化的自由文本一律按 revise 处理：人的原话进审计，AI 打回重拆。
    return { approved: false, adjustments: [], reviewerNote: trimmed };
  }

  return { approved: true, adjustments, reviewerNote: trimmed };
}

/**
 * Step 6 拍板语法（每个高重要性零件都必须有决策）：
 *   P1=A / P1=OPT_B                  选择候选方案编号
 *   P1=custom:自定义方案说明          记为用户指定方案（至少 4 字）
 *   P1=research:再找什么 / P1=research  退回补充研究（可带反馈）
 */
export function parseDecisionArgs(rawInput: string, state: WorkflowState): HighPartDecisionInput[] {
  const validIds = new Set(state.highPartQueue);
  const { items, prefix } = splitKnownAssignments(rawInput, validIds);
  if (items.length === 0) {
    throw new Error(
      'Step6 需要显式决策，例如 /wb-approve P1=A；自定义方案用 P1=custom:...，补充研究用 P1=research:...。'
    );
  }
  assertCleanPrefix(
    prefix,
    'Step6 需要为每个高重要性零件给出决策，例如 /wb-approve P1=A P2=custom:用SQLite。'
  );

  const decisions: HighPartDecisionInput[] = [];
  for (const { partId, value } of items) {
    const custom = /^custom\s*[:：]\s*([\s\S]+)$/i.exec(value);
    if (custom) {
      const note = custom[1]!.trim();
      if (note.length < 4) {
        throw new Error(`${partId} 的 custom 方案说明至少 4 个字`);
      }
      decisions.push({ partId, action: 'custom_approach', customApproach: note });
      continue;
    }
    const research = /^research\s*[:：]?\s*([\s\S]*)$/i.exec(value);
    if (research) {
      const feedback = research[1]!.trim();
      decisions.push({
        partId,
        action: 'request_research',
        researchFeedback: feedback || undefined,
      });
      continue;
    }
    const tokens = value.split(/\s+/).filter(Boolean);
    const optionId = tokens[0] ?? '';
    if (!optionId) {
      throw new Error(`${partId} 缺少决策内容`);
    }
    if (tokens.length > 1) {
      throw new Error(
        `${partId} 选项 "${optionId}" 后不能有多余文字；自定义方案请用 ${partId}=custom:...，补充研究请用 ${partId}=research:...。`
      );
    }
    const exists = state.candidateSolutions.some(
      (c) => c.partId === partId && c.optionId === optionId
    );
    if (!exists) {
      const options = state.candidateSolutions
        .filter((c) => c.partId === partId)
        .map((c) => c.optionId);
      throw new Error(
        `选项 "${optionId}" 不属于 ${partId}。可选：${options.join(', ') || '(无候选)'}`
      );
    }
    decisions.push({ partId, action: 'select_option', selectedOptionId: optionId });
  }

  const covered = new Set(decisions.map((d) => d.partId));
  const missing = state.highPartQueue.filter((id) => !covered.has(id));
  if (missing.length > 0) {
    throw new Error(
      `缺少高重要性零件决策：${missing.join(', ')}。每个都必须 select_option / custom_approach / request_research。`
    );
  }
  return decisions;
}
