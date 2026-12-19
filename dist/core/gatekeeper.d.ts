import type { TurnChallenge, TurnReceipt } from './types.js';
/**
 * P2: Human Gatekeeper & Turn-Nonce Receipt Guard.
 *
 * Prevents an AI agent from faking human confirmation inside the same turn.
 * Only an explicit human `/wb-approve` command (DSH) or CLI action may stamp
 * `.whitebox/turn-receipt.json` matching the active challenge.
 */
export declare class TurnGatekeeper {
    readonly receiptPath: string;
    constructor(whiteboxDir: string);
    static createChallenge(purpose: TurnChallenge['purpose']): TurnChallenge;
    /**
     * Records an explicit human approval receipt for the currently pending challenge.
     * Should ONLY be called by the DSH approval command / human CLI, never by AI MCP tools.
     */
    stampReceipt(params: {
        challenge: TurnChallenge;
        source: TurnReceipt['source'];
        userUtterance: string;
    }): Promise<TurnReceipt>;
    readReceipt(): Promise<TurnReceipt | null>;
    clearReceipt(): Promise<void>;
    /**
     * Verifies that a valid, unconsumed host turn receipt exists for the active challenge.
     */
    verifyChallengeReceipt(challenge: TurnChallenge | undefined, usedNonces: string[]): Promise<TurnReceipt>;
}
