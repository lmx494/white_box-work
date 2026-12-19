/**
 * Core domain types for the Whitebox code-enforced engineering workflow.
 */
export type WorkflowPhase = 'CLARIFYING' | 'CLARIFIED' | 'DECOMPOSED' | 'WAITING_HUMAN_REVIEW' | 'REVIEWED' | 'OPTIONS_RESEARCH' | 'WAITING_HUMAN_DECISION' | 'DECIDED' | 'IMPLEMENTING' | 'VERIFIED';
export type ImportanceLevel = 'HIGH' | 'LOW';
export interface ClarificationSummary {
    goal: string;
    targetPlatforms: string[];
    constraints: string[];
    nonGoals: string[];
    confirmedAt: string;
}
export interface PartSpec {
    partId: string;
    name: string;
    responsibility: string;
    nonResponsibility: string;
    inputs: string[];
    outputs: string[];
    acceptanceCriteria: string;
    /** True if this part must never be implemented via heuristic regex guessing. */
    forbidRegexFallback?: boolean;
    /** Target source folder/globs where P10 verification should inspect this part. */
    targetPaths?: string[];
}
export interface ImportanceAssessment {
    partId: string;
    importance: ImportanceLevel;
    rationale: string;
    riskFlags: string[];
}
export interface HumanPartAdjustment {
    partId: string;
    importance?: ImportanceLevel;
    customPlanNote?: string;
    drop?: boolean;
}
export interface HumanReviewInput {
    approved: boolean;
    adjustments: HumanPartAdjustment[];
    addedParts?: PartSpec[];
    reviewerNote?: string;
}
export interface SolutionCardFields {
    optionId: string;
    schemeName: string;
    whatItIs: string;
    howItBehaves: string;
    pros: string;
    cons: string;
    userCost: string;
    notFitFor: string;
}
export type SolutionSource = {
    kind: 'github';
    searchSessionId: string;
    repoFullName: string;
    repoUrl: string;
    stars: number;
    pushedAt: string;
} | {
    kind: 'ai_proposed';
    verificationMethod: string;
} | {
    kind: 'user_specified';
    note: string;
};
export interface CandidateSolution extends SolutionCardFields {
    partId: string;
    source: SolutionSource;
    /** Expected npm packages or module imports used by P10 contract verification. */
    expectedDependencies?: string[];
    forbidRegexInPaths?: string[];
}
export interface QualifiedGitHubRepo {
    fullName: string;
    htmlUrl: string;
    description: string;
    stars: number;
    pushedAt: string;
    archived: boolean;
    readmeExcerpt: string;
    manifestSummary: string;
}
export interface SearchSessionRecord {
    searchSessionId: string;
    partId: string;
    queries: string[];
    executedAt: string;
    minStars: number;
    maxAgeMonths: number;
    rawCount: number;
    removedCount: number;
    qualifiedRepos: QualifiedGitHubRepo[];
    allowAiSupplement: boolean;
}
export interface LowPartLock {
    partId: string;
    name: string;
    chosenApproach: string;
    rationale: string;
    lockedAt: string;
}
export interface HighPartDecisionInput {
    partId: string;
    action: 'select_option' | 'request_research' | 'custom_approach';
    selectedOptionId?: string;
    customApproach?: string;
    researchFeedback?: string;
}
export interface HighPartDecisionLock {
    partId: string;
    partName: string;
    selectedOptionId: string;
    schemeName: string;
    source: SolutionSource;
    expectedDependencies: string[];
    forbidRegexInPaths: string[];
    decidedAt: string;
}
export interface TurnChallenge {
    challengeId: string;
    nonce: string;
    purpose: 'HUMAN_REVIEW' | 'HUMAN_DECISION';
    issuedAt: string;
    consumedAt?: string;
}
export interface TurnReceipt {
    challengeId: string;
    nonce: string;
    source: 'dsh_user_turn' | 'dsh_command' | 'dsh_dialog' | 'dsh_ask_user' | 'cli_confirm';
    utteranceSha256: string;
    utterancePreview: string;
    issuedAt: string;
}
export interface AuditEntry {
    seq: number;
    timestamp: string;
    event: string;
    phase: WorkflowPhase;
    payload: unknown;
    prevHash: string;
    hash: string;
}
export interface WorkflowState {
    version: 1;
    sessionId: string;
    workspaceRoot: string;
    phase: WorkflowPhase;
    createdAt: string;
    updatedAt: string;
    clarification?: ClarificationSummary;
    parts: PartSpec[];
    assessments: ImportanceAssessment[];
    lowLocks: LowPartLock[];
    highPartQueue: string[];
    searchSessions: SearchSessionRecord[];
    candidateSolutions: CandidateSolution[];
    highDecisions: HighPartDecisionLock[];
    pendingChallenge?: TurnChallenge;
    usedNonces: string[];
    lastVerification?: {
        passed: boolean;
        checkedAt: string;
        summary: string;
        details: string[];
    };
}
