import { z } from 'zod';
import { TurnGatekeeper } from './gatekeeper.js';
import { AuditLedger } from './ledger.js';
import type { CandidateSolution, ClarificationSummary, HighPartDecisionInput, HumanReviewInput, ImportanceAssessment, PartSpec, SearchSessionRecord, WorkflowPhase, WorkflowState } from './types.js';
export declare const ClarificationSchema: z.ZodObject<{
    goal: z.ZodString;
    targetPlatforms: z.ZodArray<z.ZodString>;
    constraints: z.ZodArray<z.ZodString>;
    nonGoals: z.ZodDefault<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export declare const PartSpecSchema: z.ZodObject<{
    partId: z.ZodString;
    name: z.ZodString;
    responsibility: z.ZodString;
    nonResponsibility: z.ZodString;
    inputs: z.ZodArray<z.ZodString>;
    outputs: z.ZodArray<z.ZodString>;
    acceptanceCriteria: z.ZodString;
    forbidRegexFallback: z.ZodOptional<z.ZodBoolean>;
    targetPaths: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export declare const ImportanceAssessmentSchema: z.ZodObject<{
    partId: z.ZodString;
    importance: z.ZodEnum<{
        HIGH: "HIGH";
        LOW: "LOW";
    }>;
    rationale: z.ZodString;
}, z.core.$strip>;
/**
 * Computes automated risk hints for a part based on its domain responsibilities.
 */
export declare function detectPartRiskFlags(part: PartSpec): string[];
/**
 * P1: Deterministic Workflow State Machine & Hash-Chained Audit Persistence.
 */
export declare class WorkflowEngine {
    readonly workspaceRoot: string;
    readonly whiteboxDir: string;
    readonly statePath: string;
    readonly ledger: AuditLedger;
    readonly gatekeeper: TurnGatekeeper;
    constructor(workspaceRoot: string);
    loadState(): Promise<WorkflowState | null>;
    initSession(forceReset?: boolean): Promise<WorkflowState>;
    private requireState;
    private requirePhase;
    private saveAndAudit;
    confirmClarification(input: Omit<ClarificationSummary, 'confirmedAt'>): Promise<WorkflowState>;
    /** Step 1: Code-enforced part decomposition. */
    submitParts(rawParts: PartSpec[]): Promise<WorkflowState>;
    /** Step 2: Code-enforced importance assessment with rationale + risk flags, arming Step 3 gate. */
    submitImportanceAssessments(rawAssessments: Array<Omit<ImportanceAssessment, 'riskFlags'>>): Promise<WorkflowState>;
    /** Step 3: Human review submission (requires host turn receipt!). */
    submitHumanReview(review: HumanReviewInput): Promise<WorkflowState>;
    /** Step 4: Deterministic triage — lock LOW parts with audit trail, queue HIGH parts. */
    triageParts(lowApproaches?: Record<string, string>): Promise<WorkflowState>;
    /** Step 5a: Persist verified GitHub search session executed by P3 tool. */
    recordSearchSession(session: SearchSessionRecord): Promise<WorkflowState>;
    /** Step 5b: Submit validated 6-field candidate solutions for one HIGH part. */
    submitCandidateOptions(partId: string, cards: CandidateSolution[]): Promise<WorkflowState>;
    /** Transitions from Step 5 to Step 6 once every HIGH part has candidate options, arming human decision gate. */
    requestHumanDecision(): Promise<WorkflowState>;
    /** Step 6: Human final decision locking (requires host turn receipt!). */
    submitHumanDecisions(decisions: HighPartDecisionInput[]): Promise<WorkflowState>;
    startImplementation(): Promise<WorkflowState>;
    recordVerification(result: {
        passed: boolean;
        summary: string;
        details: string[];
    }): Promise<WorkflowState>;
    /**
     * Used by P8 DSH `tools/pre-execute` waterfall hook to enforce code-level lockouts.
     */
    checkWriteAccess(): Promise<{
        allowed: boolean;
        phase: WorkflowPhase | 'NONE';
        reason: string;
    }>;
}
