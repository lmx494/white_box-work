import { WorkflowEngine } from '../core/state-machine.js';
import type { DshCordisContext, DshToolPreExecuteContext } from './cordis-types.js';
export declare const name = "whitebox-dsh-plugin";
export declare const version = "0.1.0";
export declare const inject: string[];
/**
 * Evaluates whether a DSH tool execution should be blocked by the Whitebox gatekeeper.
 */
export declare function evaluateToolPreExecute(engine: WorkflowEngine, toolCtx: DshToolPreExecuteContext): Promise<{
    allow: boolean;
    reason?: string;
}>;
export interface WhiteboxPluginOptions {
    workspaceRoot?: string;
}
/**
 * P8: DSH Cordis Plugin Entry (`apply(ctx)`).
 */
export declare function apply(ctx: DshCordisContext, options?: WhiteboxPluginOptions): void;
