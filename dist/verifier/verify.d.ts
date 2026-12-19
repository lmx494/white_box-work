import type { WorkflowState } from '../core/types.js';
export interface VerificationOptions {
    workspaceRoot: string;
    state: WorkflowState;
    tsConfigPath?: string;
    checkDependencies?: boolean;
}
export interface VerificationReport {
    passed: boolean;
    summary: string;
    details: string[];
}
export interface AstViolation {
    filePath: string;
    line: number;
    kind: 'REGEX_FALLBACK' | 'EMPTY_STUB';
    message: string;
}
/**
 * Uses the real TypeScript AST parser (not regex) to inspect a file for:
 * 1. Regex literals or `new RegExp(...)` when regex fallback is forbidden for that module.
 * 2. Stub placeholders (`throw new Error('TODO' | 'Not implemented')` or empty body functions marked TODO).
 */
export declare function inspectTypeScriptAst(filePath: string, content: string, options: {
    checkRegex: boolean;
}): {
    imports: string[];
    violations: AstViolation[];
};
/**
 * P10: Post-implementation architectural & contract verification runner using ArchUnitTS (`archunit`)
 * + TypeScript AST inspection + declared dependency verification.
 */
export declare function runImplementationVerification(options: VerificationOptions): Promise<VerificationReport>;
