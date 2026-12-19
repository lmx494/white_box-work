import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AuditEntry, WorkflowPhase } from './types.js';

const GENESIS_HASH = '0'.repeat(64);

/**
 * Computes canonical SHA-256 hash over an audit entry (excluding `hash`).
 */
export function computeAuditHash(entry: Omit<AuditEntry, 'hash'>): string {
  const canonical = JSON.stringify({
    seq: entry.seq,
    timestamp: entry.timestamp,
    event: entry.event,
    phase: entry.phase,
    payload: entry.payload,
    prevHash: entry.prevHash,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Append-only SHA-256 hash-chained audit ledger (`audit.jsonl`).
 */
export class AuditLedger {
  readonly filePath: string;

  constructor(whiteboxDir: string) {
    this.filePath = path.join(whiteboxDir, 'audit.jsonl');
  }

  async readAll(): Promise<AuditEntry[]> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const lines = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return lines.map((line, index) => {
        try {
          return JSON.parse(line) as AuditEntry;
        } catch (err) {
          throw new Error(
            `Audit ledger corrupted at line ${index + 1}: ${(err as Error).message}`
          );
        }
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw err;
    }
  }

  async append(event: string, phase: WorkflowPhase, payload: unknown): Promise<AuditEntry> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const existing = await this.readAll();
    const prev = existing.at(-1);
    const seq = prev ? prev.seq + 1 : 1;
    const prevHash = prev ? prev.hash : GENESIS_HASH;
    const timestamp = new Date().toISOString();

    const unsigned: Omit<AuditEntry, 'hash'> = {
      seq,
      timestamp,
      event,
      phase,
      payload,
      prevHash,
    };
    const entry: AuditEntry = {
      ...unsigned,
      hash: computeAuditHash(unsigned),
    };

    await fs.appendFile(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  }

  /**
   * Verifies sequential numbering, prevHash linkage, and SHA-256 digest of every entry.
   */
  async verifyIntegrity(): Promise<{ valid: boolean; count: number; error?: string }> {
    let entries: AuditEntry[];
    try {
      entries = await this.readAll();
    } catch (err) {
      return { valid: false, count: 0, error: (err as Error).message };
    }

    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (entry.seq !== i + 1) {
        return {
          valid: false,
          count: entries.length,
          error: `Sequence gap at index ${i}: expected ${i + 1}, got ${entry.seq}`,
        };
      }
      if (entry.prevHash !== expectedPrev) {
        return {
          valid: false,
          count: entries.length,
          error: `Hash chain broken at seq ${entry.seq}: prevHash mismatch`,
        };
      }
      const recomputed = computeAuditHash({
        seq: entry.seq,
        timestamp: entry.timestamp,
        event: entry.event,
        phase: entry.phase,
        payload: entry.payload,
        prevHash: entry.prevHash,
      });
      if (entry.hash !== recomputed) {
        return {
          valid: false,
          count: entries.length,
          error: `Tampered payload detected at seq ${entry.seq}`,
        };
      }
      expectedPrev = entry.hash;
    }

    return { valid: true, count: entries.length };
  }
}
