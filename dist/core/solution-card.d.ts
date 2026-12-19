import { z } from 'zod';
import type { CandidateSolution, SearchSessionRecord } from './types.js';
export declare const CandidateSolutionSchema: z.ZodObject<{
    partId: z.ZodString;
    optionId: z.ZodString;
    schemeName: z.ZodString;
    whatItIs: z.ZodString;
    howItBehaves: z.ZodString;
    pros: z.ZodString;
    cons: z.ZodString;
    userCost: z.ZodString;
    notFitFor: z.ZodString;
    source: z.ZodDiscriminatedUnion<[z.ZodObject<{
        kind: z.ZodLiteral<"github">;
        searchSessionId: z.ZodString;
        repoFullName: z.ZodString;
        repoUrl: z.ZodString;
        stars: z.ZodNumber;
        pushedAt: z.ZodUnion<[z.ZodString, z.ZodString]>;
    }, z.core.$strip>, z.ZodObject<{
        kind: z.ZodLiteral<"ai_proposed">;
        verificationMethod: z.ZodString;
    }, z.core.$strip>, z.ZodObject<{
        kind: z.ZodLiteral<"user_specified">;
        note: z.ZodString;
    }, z.core.$strip>], "kind">;
    expectedDependencies: z.ZodOptional<z.ZodArray<z.ZodString>>;
    forbidRegexInPaths: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
/**
 * Validates a candidate solution against the 6-field card schema AND verifies
 * real GitHub search evidence / AI supplement eligibility.
 */
export declare function validateCandidateSolution(input: CandidateSolution, searchSessions: SearchSessionRecord[]): CandidateSolution;
/**
 * Renders a validated solution card into the user's canonical 6-field Markdown format.
 */
export declare function renderSolutionCardMarkdown(card: CandidateSolution): string;
