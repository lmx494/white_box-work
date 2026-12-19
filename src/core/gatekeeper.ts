import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { TurnChallenge, TurnReceipt } from './types.js';

/**
 * P2: Human Gatekeeper & Turn-Nonce Receipt Guard.
 *
 * Prevents an AI agent from faking human confirmation inside the same turn.
 * Only an explicit human `/wb-approve` command (DSH) or CLI action may stamp
 * `.whitebox/turn-receipt.json` matching the active challenge.
 */
export class TurnGatekeeper {
  readonly receiptPath: string;

  constructor(whiteboxDir: string) {
    this.receiptPath = path.join(whiteboxDir, 'turn-receipt.json');
  }

  static createChallenge(purpose: TurnChallenge['purpose']): TurnChallenge {
    return {
      challengeId: randomBytes(8).toString('hex'),
      nonce: randomBytes(16).toString('hex'),
      purpose,
      issuedAt: new Date().toISOString(),
    };
  }

  /**
   * Records an explicit human approval receipt for the currently pending challenge.
   * Should ONLY be called by the DSH approval command / human CLI, never by AI MCP tools.
   */
  async stampReceipt(params: {
    challenge: TurnChallenge;
    source: TurnReceipt['source'];
    userUtterance: string;
  }): Promise<TurnReceipt> {
    const trimmed = params.userUtterance.trim();
    if (!trimmed) {
      throw new Error('Cannot stamp turn receipt for an empty user utterance.');
    }

    const utteranceSha256 = createHash('sha256').update(trimmed, 'utf8').digest('hex');
    const receipt: TurnReceipt = {
      challengeId: params.challenge.challengeId,
      nonce: params.challenge.nonce,
      source: params.source,
      utteranceSha256,
      utterancePreview: trimmed.slice(0, 120),
      issuedAt: new Date().toISOString(),
    };

    await fs.mkdir(path.dirname(this.receiptPath), { recursive: true });
    await fs.writeFile(this.receiptPath, JSON.stringify(receipt, null, 2), 'utf8');
    return receipt;
  }

  async readReceipt(): Promise<TurnReceipt | null> {
    try {
      const raw = await fs.readFile(this.receiptPath, 'utf8');
      return JSON.parse(raw) as TurnReceipt;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async clearReceipt(): Promise<void> {
    try {
      await fs.unlink(this.receiptPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }

  /**
   * Verifies that a valid, unconsumed host turn receipt exists for the active challenge.
   */
  async verifyChallengeReceipt(
    challenge: TurnChallenge | undefined,
    usedNonces: string[]
  ): Promise<TurnReceipt> {
    if (!challenge) {
      throw new Error(
        'ERR_NO_PENDING_CHALLENGE: Workflow is not currently waiting for a human gate.'
      );
    }
    if (challenge.consumedAt || usedNonces.includes(challenge.nonce)) {
      throw new Error(
        'ERR_CHALLENGE_ALREADY_CONSUMED: This human gate challenge was already used.'
      );
    }

    const receipt = await this.readReceipt();
    if (!receipt) {
      throw new Error(
        'ERR_MISSING_USER_TURN_RECEIPT: No explicit human approval receipt found. Ask the user to run /wb-approve or whitebox confirm-turn; ordinary chat replies do not unlock this gate.'
      );
    }
    if (
      receipt.challengeId !== challenge.challengeId ||
      receipt.nonce !== challenge.nonce
    ) {
      throw new Error(
        `ERR_TURN_RECEIPT_MISMATCH: Receipt nonce (${receipt.challengeId}) does not match active challenge (${challenge.challengeId}). Wait for a fresh explicit human approval command.`
      );
    }

    return receipt;
  }
}
