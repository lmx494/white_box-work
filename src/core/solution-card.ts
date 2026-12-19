import { z } from 'zod';
import type { CandidateSolution, SearchSessionRecord } from './types.js';

const PLACEHOLDER_REGEX = /^(tbd|todo|n\/a|none|待定|略|同上|暂无|\.\.\.|-+)$/i;

function nonPlaceholderString(label: string, minLen = 6) {
  return z
    .string()
    .trim()
    .min(minLen, `${label} must be at least ${minLen} characters with concrete details.`)
    .refine((val) => !PLACEHOLDER_REGEX.test(val), {
      message: `${label} cannot be a placeholder value (e.g. TBD/待定/略).`,
    });
}

const GitHubSourceSchema = z.object({
  kind: z.literal('github'),
  searchSessionId: z.string().trim().min(1),
  repoFullName: z.string().trim().regex(/^[^/\s]+\/[^/\s]+$/, 'Invalid owner/repo format'),
  repoUrl: z.string().url(),
  stars: z.number().int().min(100, 'GitHub solution must satisfy stars >= 100'),
  pushedAt: z.string().datetime({ offset: true }).or(z.string().min(10)),
});

const AiProposedSourceSchema = z.object({
  kind: z.literal('ai_proposed'),
  verificationMethod: nonPlaceholderString(
    'verificationMethod (how to prove this is not a regex/mock shortcut)',
    8
  ),
});

const UserSpecifiedSourceSchema = z.object({
  kind: z.literal('user_specified'),
  note: nonPlaceholderString('user_specified note', 4),
});

export const CandidateSolutionSchema = z.object({
  partId: z.string().trim().min(1),
  optionId: z.string().trim().min(1),
  schemeName: nonPlaceholderString('schemeName', 2),
  whatItIs: nonPlaceholderString('这是什么 (whatItIs)', 8),
  howItBehaves: nonPlaceholderString('用起来是什么样 (howItBehaves)', 8),
  pros: nonPlaceholderString('好处 (pros)', 4),
  cons: nonPlaceholderString('代价 (cons)', 4),
  userCost: nonPlaceholderString('你要付出 (userCost)', 4),
  notFitFor: nonPlaceholderString('不适合 (notFitFor)', 4),
  source: z.discriminatedUnion('kind', [
    GitHubSourceSchema,
    AiProposedSourceSchema,
    UserSpecifiedSourceSchema,
  ]),
  expectedDependencies: z.array(z.string().trim().min(1)).optional(),
  forbidRegexInPaths: z.array(z.string().trim().min(1)).optional(),
});

/**
 * Validates a candidate solution against the 6-field card schema AND verifies
 * real GitHub search evidence / AI supplement eligibility.
 */
export function validateCandidateSolution(
  input: CandidateSolution,
  searchSessions: SearchSessionRecord[]
): CandidateSolution {
  const parsed = CandidateSolutionSchema.parse(input);

  if (parsed.source.kind === 'github') {
    const { searchSessionId, repoFullName, stars } = parsed.source;
    const session = searchSessions.find(
      (s) => s.searchSessionId === searchSessionId && s.partId === parsed.partId
    );
    if (!session) {
      throw new Error(
        `ERR_UNVERIFIED_GITHUB_SESSION: Search session "${searchSessionId}" does not exist for part "${parsed.partId}". Run GitHub search tool first.`
      );
    }
    const repo = session.qualifiedRepos.find(
      (r) => r.fullName.toLowerCase() === repoFullName.toLowerCase()
    );
    if (!repo) {
      throw new Error(
        `ERR_UNQUALIFIED_OR_FABRICATED_REPO: Repo "${repoFullName}" was not in qualified results of session "${searchSessionId}".`
      );
    }
    if (stars !== repo.stars) {
      throw new Error(
        `ERR_STAR_MISMATCH: Submitted stars (${stars}) do not match tool-recorded stars (${repo.stars}) for "${repoFullName}".`
      );
    }
  }

  if (parsed.source.kind === 'ai_proposed') {
    const partSessions = searchSessions.filter((s) => s.partId === parsed.partId);
    if (partSessions.length === 0) {
      throw new Error(
        `ERR_SEARCH_REQUIRED_FIRST: Cannot submit AI-proposed option for "${parsed.partId}" before running GitHub search.`
      );
    }
    const uniqueQualified = new Set(
      partSessions.flatMap((s) => s.qualifiedRepos.map((r) => r.fullName.toLowerCase()))
    );
    if (uniqueQualified.size >= 3) {
      throw new Error(
        `ERR_AI_PROPOSAL_NOT_NEEDED: Part "${parsed.partId}" already has ${uniqueQualified.size} (>= 3) qualified GitHub solutions.`
      );
    }
  }

  return parsed;
}

/**
 * Renders a validated solution card into the user's canonical 6-field Markdown format.
 */
export function renderSolutionCardMarkdown(card: CandidateSolution): string {
  const sourceBadge =
    card.source.kind === 'github'
      ? `GitHub [${card.source.repoFullName}](${card.source.repoUrl}) ★${card.source.stars} | 最近更新 ${card.source.pushedAt.slice(0, 10)}`
      : card.source.kind === 'ai_proposed'
        ? `AI 补充方案（验证方式：${card.source.verificationMethod}）`
        : `用户指定方案（${card.source.note}）`;

  return [
    `#### 方案 ${card.optionId}：${card.schemeName}（${sourceBadge}）`,
    `- 这是什么：${card.whatItIs}`,
    `- 用起来是什么样：${card.howItBehaves}`,
    `- 好处：${card.pros}`,
    `- 代价：${card.cons}`,
    `- 你要付出：${card.userCost}`,
    `- 不适合：${card.notFitFor}`,
  ].join('\n');
}
