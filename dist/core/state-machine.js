import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { TurnGatekeeper } from './gatekeeper.js';
import { AuditLedger } from './ledger.js';
import { validateCandidateSolution } from './solution-card.js';
const PLACEHOLDER_RE = /^(tbd|todo|n\/a|none|待定|略|同上|暂无|\.\.\.|-+)$/i;
const RISK_HINT_PATTERNS = [
    { pattern: /(select|selector|model|route|router|选择|路由|模型)/i, reason: '涉及模型/路由决策，易被正则或硬编码糊弄' },
    { pattern: /(auth|token|permission|gate|guard|hook|拦截|权限|门禁|防伪)/i, reason: '涉及安全边界或流程门禁，软约束极易失效' },
    { pattern: /(search|github|api|fetch|proxy|检索|接口)/i, reason: '涉及外部 API 依赖与限流/网络异常风险' },
    { pattern: /(plugin|cordis|dsh|adapter|插件|适配)/i, reason: '涉及宿主框架生命周期集成，兼容性风险高' },
    { pattern: /(verify|ast|arch|test|lint|验收|校验)/i, reason: '涉及最终验收门禁，需防降级或跳过测试' },
];
function cleanNonEmpty(label, minLen = 2) {
    return z
        .string()
        .trim()
        .min(minLen, `${label} must be at least ${minLen} characters.`)
        .refine((v) => !PLACEHOLDER_RE.test(v), `${label} cannot be a placeholder.`);
}
export const ClarificationSchema = z.object({
    goal: cleanNonEmpty('goal', 6),
    targetPlatforms: z.array(cleanNonEmpty('targetPlatform', 2)).min(1),
    constraints: z.array(cleanNonEmpty('constraint', 3)).min(1),
    nonGoals: z.array(z.string().trim()).default([]),
});
export const PartSpecSchema = z.object({
    partId: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/, 'Invalid partId'),
    name: cleanNonEmpty('name', 2),
    responsibility: cleanNonEmpty('responsibility', 8),
    nonResponsibility: cleanNonEmpty('nonResponsibility', 4),
    inputs: z.array(cleanNonEmpty('input', 2)).min(1),
    outputs: z.array(cleanNonEmpty('output', 2)).min(1),
    acceptanceCriteria: cleanNonEmpty('acceptanceCriteria', 6),
    forbidRegexFallback: z.boolean().optional(),
    targetPaths: z.array(z.string().trim().min(1)).optional(),
});
export const ImportanceAssessmentSchema = z.object({
    partId: z.string().trim().min(1),
    importance: z.enum(['HIGH', 'LOW']),
    rationale: cleanNonEmpty('rationale', 10),
});
/**
 * Computes automated risk hints for a part based on its domain responsibilities.
 */
export function detectPartRiskFlags(part) {
    const haystack = `${part.name}\n${part.responsibility}\n${part.acceptanceCriteria}`;
    return RISK_HINT_PATTERNS.filter((item) => item.pattern.test(haystack)).map((item) => item.reason);
}
/**
 * P1: Deterministic Workflow State Machine & Hash-Chained Audit Persistence.
 */
export class WorkflowEngine {
    workspaceRoot;
    whiteboxDir;
    statePath;
    ledger;
    gatekeeper;
    constructor(workspaceRoot) {
        this.workspaceRoot = path.resolve(workspaceRoot);
        this.whiteboxDir = path.join(this.workspaceRoot, '.whitebox');
        this.statePath = path.join(this.whiteboxDir, 'state.json');
        this.ledger = new AuditLedger(this.whiteboxDir);
        this.gatekeeper = new TurnGatekeeper(this.whiteboxDir);
    }
    async loadState() {
        try {
            const raw = await fs.readFile(this.statePath, 'utf8');
            return JSON.parse(raw);
        }
        catch (err) {
            if (err.code === 'ENOENT') {
                return null;
            }
            throw err;
        }
    }
    async initSession(forceReset = false) {
        const existing = await this.loadState();
        if (existing && !forceReset) {
            return existing;
        }
        const now = new Date().toISOString();
        const state = {
            version: 1,
            sessionId: randomBytes(8).toString('hex'),
            workspaceRoot: this.workspaceRoot,
            phase: 'CLARIFYING',
            createdAt: now,
            updatedAt: now,
            parts: [],
            assessments: [],
            lowLocks: [],
            highPartQueue: [],
            searchSessions: [],
            candidateSolutions: [],
            highDecisions: [],
            usedNonces: [],
        };
        await this.saveAndAudit(state, 'SESSION_INITIALIZED', {
            sessionId: state.sessionId,
            forceReset,
        });
        await this.gatekeeper.clearReceipt();
        return state;
    }
    async requireState() {
        const state = await this.loadState();
        if (!state) {
            throw new Error('ERR_NO_WORKFLOW_SESSION: No active .whitebox/state.json found. Initialize workflow first.');
        }
        return state;
    }
    requirePhase(state, allowed, action) {
        if (!allowed.includes(state.phase)) {
            throw new Error(`ERR_INVALID_PHASE_TRANSITION: Cannot perform "${action}" while in phase "${state.phase}". Expected one of: ${allowed.join(', ')}.`);
        }
    }
    async saveAndAudit(state, event, payload) {
        state.updatedAt = new Date().toISOString();
        await fs.mkdir(this.whiteboxDir, { recursive: true });
        await fs.writeFile(this.statePath, JSON.stringify(state, null, 2), 'utf8');
        await this.ledger.append(event, state.phase, payload);
        return state;
    }
    async confirmClarification(input) {
        const state = (await this.loadState()) ?? (await this.initSession());
        this.requirePhase(state, ['CLARIFYING', 'CLARIFIED'], 'confirmClarification');
        const parsed = ClarificationSchema.parse(input);
        state.clarification = {
            ...parsed,
            confirmedAt: new Date().toISOString(),
        };
        state.phase = 'CLARIFIED';
        return this.saveAndAudit(state, 'CLARIFICATION_CONFIRMED', state.clarification);
    }
    /** Step 1: Code-enforced part decomposition. */
    async submitParts(rawParts) {
        const state = await this.requireState();
        this.requirePhase(state, ['CLARIFIED', 'DECOMPOSED'], 'submitParts');
        const parts = z.array(PartSpecSchema).min(1).parse(rawParts);
        const seenIds = new Set();
        for (const part of parts) {
            if (seenIds.has(part.partId)) {
                throw new Error(`ERR_DUPLICATE_PART_ID: Duplicate partId "${part.partId}".`);
            }
            seenIds.add(part.partId);
        }
        state.parts = parts;
        state.assessments = [];
        state.lowLocks = [];
        state.highPartQueue = [];
        state.candidateSolutions = [];
        state.highDecisions = [];
        state.phase = 'DECOMPOSED';
        return this.saveAndAudit(state, 'STEP1_PARTS_DECOMPOSED', {
            count: parts.length,
            partIds: parts.map((p) => p.partId),
        });
    }
    /** Step 2: Code-enforced importance assessment with rationale + risk flags, arming Step 3 gate. */
    async submitImportanceAssessments(rawAssessments) {
        const state = await this.requireState();
        this.requirePhase(state, ['DECOMPOSED'], 'submitImportanceAssessments');
        const parsed = z.array(ImportanceAssessmentSchema).min(1).parse(rawAssessments);
        const partMap = new Map(state.parts.map((p) => [p.partId, p]));
        const assessedIds = new Set();
        const enriched = parsed.map((item) => {
            const part = partMap.get(item.partId);
            if (!part) {
                throw new Error(`ERR_UNKNOWN_PART_ID: Assessment references unknown part "${item.partId}".`);
            }
            if (assessedIds.has(item.partId)) {
                throw new Error(`ERR_DUPLICATE_ASSESSMENT: Duplicate assessment for "${item.partId}".`);
            }
            assessedIds.add(item.partId);
            const riskFlags = detectPartRiskFlags(part);
            if (item.importance === 'LOW' && riskFlags.length > 0) {
                riskFlags.push('AI 评为低重要性但触发高风险信号，请用户终审重点复核');
            }
            return { ...item, riskFlags };
        });
        for (const part of state.parts) {
            if (!assessedIds.has(part.partId)) {
                throw new Error(`ERR_MISSING_PART_ASSESSMENT: Part "${part.partId}" is missing importance assessment.`);
            }
        }
        state.assessments = enriched;
        state.pendingChallenge = TurnGatekeeper.createChallenge('HUMAN_REVIEW');
        state.phase = 'WAITING_HUMAN_REVIEW';
        return this.saveAndAudit(state, 'STEP2_IMPORTANCE_ASSESSED', {
            challengeId: state.pendingChallenge.challengeId,
            assessments: enriched,
        });
    }
    /** Step 3: Human review submission (requires host turn receipt!). */
    async submitHumanReview(review) {
        const state = await this.requireState();
        this.requirePhase(state, ['WAITING_HUMAN_REVIEW'], 'submitHumanReview');
        const receipt = await this.gatekeeper.verifyChallengeReceipt(state.pendingChallenge, state.usedNonces);
        if (state.pendingChallenge) {
            state.usedNonces.push(state.pendingChallenge.nonce);
        }
        state.pendingChallenge = undefined;
        await this.gatekeeper.clearReceipt();
        if (!review.approved) {
            state.phase = 'DECOMPOSED';
            return this.saveAndAudit(state, 'STEP3_HUMAN_REVIEW_REJECTED', {
                receipt,
                reviewerNote: review.reviewerNote ?? 'User requested part decomposition revision',
            });
        }
        const assessmentMap = new Map(state.assessments.map((a) => [a.partId, a]));
        const partMap = new Map(state.parts.map((p) => [p.partId, p]));
        for (const adj of review.adjustments) {
            if (!partMap.has(adj.partId)) {
                throw new Error(`ERR_UNKNOWN_PART_ID: Adjustment references unknown part "${adj.partId}".`);
            }
            if (adj.drop) {
                partMap.delete(adj.partId);
                assessmentMap.delete(adj.partId);
                continue;
            }
            const existing = assessmentMap.get(adj.partId);
            if (adj.importance) {
                existing.importance = adj.importance;
                existing.rationale = `${existing.rationale} [人终审调整为 ${adj.importance}]`;
            }
            if (adj.customPlanNote) {
                existing.rationale = `${existing.rationale} [用户指定方案: ${adj.customPlanNote}]`;
            }
        }
        if (review.addedParts && review.addedParts.length > 0) {
            for (const rawAdded of review.addedParts) {
                const added = PartSpecSchema.parse(rawAdded);
                if (partMap.has(added.partId)) {
                    throw new Error(`ERR_DUPLICATE_PART_ID: Added part "${added.partId}" already exists.`);
                }
                partMap.set(added.partId, added);
                assessmentMap.set(added.partId, {
                    partId: added.partId,
                    importance: 'HIGH',
                    rationale: '用户终审阶段增补零件，默认进高重要性方案对比。',
                    riskFlags: detectPartRiskFlags(added),
                });
            }
        }
        state.parts = [...partMap.values()];
        state.assessments = [...assessmentMap.values()];
        state.phase = 'REVIEWED';
        return this.saveAndAudit(state, 'STEP3_HUMAN_REVIEW_APPROVED', {
            receipt,
            adjustments: review.adjustments,
            addedPartIds: review.addedParts?.map((p) => p.partId) ?? [],
            reviewerNote: review.reviewerNote,
        });
    }
    /** Step 4: Deterministic triage — lock LOW parts with audit trail, queue HIGH parts. */
    async triageParts(lowApproaches) {
        const state = await this.requireState();
        this.requirePhase(state, ['REVIEWED'], 'triageParts');
        const partMap = new Map(state.parts.map((p) => [p.partId, p]));
        const lowLocks = [];
        const highQueue = [];
        const now = new Date().toISOString();
        for (const assessment of state.assessments) {
            const part = partMap.get(assessment.partId);
            if (!part)
                continue;
            if (assessment.importance === 'LOW') {
                const chosenApproach = lowApproaches?.[part.partId]?.trim() ||
                    `按标准工程规范直接实现（验收标准：${part.acceptanceCriteria}）`;
                lowLocks.push({
                    partId: part.partId,
                    name: part.name,
                    chosenApproach,
                    rationale: assessment.rationale,
                    lockedAt: now,
                });
            }
            else {
                highQueue.push(part.partId);
            }
        }
        state.lowLocks = lowLocks;
        state.highPartQueue = highQueue;
        state.phase = highQueue.length > 0 ? 'OPTIONS_RESEARCH' : 'DECIDED';
        return this.saveAndAudit(state, 'STEP4_PARTS_TRIAGED', {
            lowLockedCount: lowLocks.length,
            lowLocks,
            highPartQueue: highQueue,
        });
    }
    /** Step 5a: Persist verified GitHub search session executed by P3 tool. */
    async recordSearchSession(session) {
        const state = await this.requireState();
        this.requirePhase(state, ['OPTIONS_RESEARCH'], 'recordSearchSession');
        if (!state.highPartQueue.includes(session.partId)) {
            throw new Error(`ERR_PART_NOT_IN_HIGH_QUEUE: Part "${session.partId}" is not queued for option comparison.`);
        }
        state.searchSessions.push(session);
        return this.saveAndAudit(state, 'STEP5_GITHUB_SEARCH_RECORDED', {
            searchSessionId: session.searchSessionId,
            partId: session.partId,
            queries: session.queries,
            rawCount: session.rawCount,
            removedCount: session.removedCount,
            qualifiedCount: session.qualifiedRepos.length,
            allowAiSupplement: session.allowAiSupplement,
            qualifiedRepoNames: session.qualifiedRepos.map((r) => r.fullName),
        });
    }
    /** Step 5b: Submit validated 6-field candidate solutions for one HIGH part. */
    async submitCandidateOptions(partId, cards) {
        const state = await this.requireState();
        this.requirePhase(state, ['OPTIONS_RESEARCH'], 'submitCandidateOptions');
        if (!state.highPartQueue.includes(partId)) {
            throw new Error(`ERR_PART_NOT_IN_HIGH_QUEUE: Part "${partId}" is not in highPartQueue.`);
        }
        if (cards.length === 0) {
            throw new Error('ERR_EMPTY_CANDIDATES: Must provide at least 1 candidate solution.');
        }
        const validated = [];
        const seenOptionIds = new Set();
        for (const card of cards) {
            if (card.partId !== partId) {
                throw new Error(`ERR_PART_ID_MISMATCH: Card "${card.optionId}" belongs to "${card.partId}", expected "${partId}".`);
            }
            if (seenOptionIds.has(card.optionId)) {
                throw new Error(`ERR_DUPLICATE_OPTION_ID: Duplicate optionId "${card.optionId}".`);
            }
            seenOptionIds.add(card.optionId);
            validated.push(validateCandidateSolution(card, state.searchSessions));
        }
        state.candidateSolutions = [
            ...state.candidateSolutions.filter((c) => c.partId !== partId),
            ...validated,
        ];
        return this.saveAndAudit(state, 'STEP5_CANDIDATES_SUBMITTED', {
            partId,
            optionIds: validated.map((v) => v.optionId),
            sources: validated.map((v) => v.source.kind),
        });
    }
    /** Transitions from Step 5 to Step 6 once every HIGH part has candidate options, arming human decision gate. */
    async requestHumanDecision() {
        const state = await this.requireState();
        this.requirePhase(state, ['OPTIONS_RESEARCH'], 'requestHumanDecision');
        for (const partId of state.highPartQueue) {
            const options = state.candidateSolutions.filter((c) => c.partId === partId);
            if (options.length === 0) {
                throw new Error(`ERR_INCOMPLETE_OPTIONS: High-importance part "${partId}" has no validated candidate options yet.`);
            }
        }
        state.pendingChallenge = TurnGatekeeper.createChallenge('HUMAN_DECISION');
        state.phase = 'WAITING_HUMAN_DECISION';
        return this.saveAndAudit(state, 'STEP5_READY_FOR_HUMAN_DECISION', {
            challengeId: state.pendingChallenge.challengeId,
            queuedParts: state.highPartQueue,
        });
    }
    /** Step 6: Human final decision locking (requires host turn receipt!). */
    async submitHumanDecisions(decisions) {
        const state = await this.requireState();
        this.requirePhase(state, ['WAITING_HUMAN_DECISION'], 'submitHumanDecisions');
        const receipt = await this.gatekeeper.verifyChallengeReceipt(state.pendingChallenge, state.usedNonces);
        if (state.pendingChallenge) {
            state.usedNonces.push(state.pendingChallenge.nonce);
        }
        state.pendingChallenge = undefined;
        await this.gatekeeper.clearReceipt();
        const researchRequests = decisions.filter((d) => d.action === 'request_research');
        if (researchRequests.length > 0) {
            state.phase = 'OPTIONS_RESEARCH';
            return this.saveAndAudit(state, 'STEP6_RESEARCH_RETRY_REQUESTED', {
                receipt,
                researchRequests,
            });
        }
        const partMap = new Map(state.parts.map((p) => [p.partId, p]));
        const decisionMap = new Map(decisions.map((d) => [d.partId, d]));
        const locks = [];
        const now = new Date().toISOString();
        for (const partId of state.highPartQueue) {
            const decision = decisionMap.get(partId);
            if (!decision) {
                throw new Error(`ERR_MISSING_PART_DECISION: Human decision missing for high-importance part "${partId}".`);
            }
            const part = partMap.get(partId);
            if (decision.action === 'select_option') {
                const option = state.candidateSolutions.find((c) => c.partId === partId && c.optionId === decision.selectedOptionId);
                if (!option) {
                    throw new Error(`ERR_INVALID_OPTION_SELECTION: Option "${decision.selectedOptionId}" not found for part "${partId}".`);
                }
                locks.push({
                    partId,
                    partName: part.name,
                    selectedOptionId: option.optionId,
                    schemeName: option.schemeName,
                    source: option.source,
                    expectedDependencies: option.expectedDependencies ?? [],
                    forbidRegexInPaths: option.forbidRegexInPaths ?? (part.forbidRegexFallback ? part.targetPaths ?? [] : []),
                    decidedAt: now,
                });
            }
            else if (decision.action === 'custom_approach') {
                const note = decision.customApproach?.trim();
                if (!note || note.length < 4) {
                    throw new Error(`ERR_EMPTY_CUSTOM_APPROACH: Custom approach for "${partId}" must describe the chosen approach.`);
                }
                locks.push({
                    partId,
                    partName: part.name,
                    selectedOptionId: 'CUSTOM',
                    schemeName: note,
                    source: { kind: 'user_specified', note },
                    expectedDependencies: [],
                    forbidRegexInPaths: part.forbidRegexFallback ? part.targetPaths ?? [] : [],
                    decidedAt: now,
                });
            }
        }
        state.highDecisions = locks;
        state.phase = 'DECIDED';
        return this.saveAndAudit(state, 'STEP6_HIGH_DECISIONS_LOCKED', {
            receipt,
            highDecisions: locks,
        });
    }
    async startImplementation() {
        const state = await this.requireState();
        this.requirePhase(state, ['DECIDED', 'IMPLEMENTING'], 'startImplementation');
        state.phase = 'IMPLEMENTING';
        return this.saveAndAudit(state, 'IMPLEMENTATION_STARTED', {
            highDecisionsCount: state.highDecisions.length,
            lowLocksCount: state.lowLocks.length,
        });
    }
    async recordVerification(result) {
        const state = await this.requireState();
        this.requirePhase(state, ['DECIDED', 'IMPLEMENTING', 'VERIFIED'], 'recordVerification');
        state.lastVerification = {
            ...result,
            checkedAt: new Date().toISOString(),
        };
        state.phase = result.passed ? 'VERIFIED' : 'IMPLEMENTING';
        return this.saveAndAudit(state, 'STEP10_VERIFICATION_RECORDED', state.lastVerification);
    }
    /**
     * Used by P8 DSH `tools/pre-execute` waterfall hook to enforce code-level lockouts.
     */
    async checkWriteAccess() {
        const state = await this.loadState();
        if (!state) {
            return {
                allowed: true,
                phase: 'NONE',
                reason: 'No active /whitebox workflow session in workspace.',
            };
        }
        if (state.phase === 'DECIDED' ||
            state.phase === 'IMPLEMENTING' ||
            state.phase === 'VERIFIED') {
            return {
                allowed: true,
                phase: state.phase,
                reason: `Workflow approved (phase=${state.phase}). Implementation writes permitted.`,
            };
        }
        return {
            allowed: false,
            phase: state.phase,
            reason: `Blocked by Whitebox hard gate: current phase is "${state.phase}". Business file modifications are forbidden until Step 3 human review and Step 6 final decisions are locked.`,
        };
    }
}
//# sourceMappingURL=state-machine.js.map