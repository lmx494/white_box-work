import type { AuditEntry, WorkflowPhase } from './types.js';
/**
 * Computes canonical SHA-256 hash over an audit entry (excluding `hash`).
 */
export declare function computeAuditHash(entry: Omit<AuditEntry, 'hash'>): string;
/**
 * Append-only SHA-256 hash-chained audit ledger (`audit.jsonl`).
 */
export declare class AuditLedger {
    readonly filePath: string;
    constructor(whiteboxDir: string);
    readAll(): Promise<AuditEntry[]>;
    append(event: string, phase: WorkflowPhase, payload: unknown): Promise<AuditEntry>;
    /**
     * Verifies sequential numbering, prevHash linkage, and SHA-256 digest of every entry.
     */
    verifyIntegrity(): Promise<{
        valid: boolean;
        count: number;
        error?: string;
    }>;
}
