import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { projectFiles } from 'archunit';
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkflowState } from '../src/core/types.js';
import { runImplementationVerification } from '../src/verifier/verify.js';

const tempDirs: string[] = [];

async function makeTempProject(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'whitebox-arch-'));
  tempDirs.push(dir);
  return dir;
}

function makeEmptyState(workspaceRoot: string): WorkflowState {
  return {
    version: 1,
    sessionId: 'empty-project',
    workspaceRoot,
    phase: 'IMPLEMENTING',
    createdAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
    parts: [],
    assessments: [],
    lowLocks: [],
    highPartQueue: [],
    searchSessions: [],
    candidateSolutions: [],
    highDecisions: [],
    usedNonces: [],
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

describe('P10: ArchUnitTS architectural guardrails & anti-regex/anti-stub verification', () => {
  it('keeps Whitebox src/ free of circular dependencies', async () => {
    const rule = projectFiles().inFolder('src/**').should().haveNoCycles();
    await expect(rule).toPassAsync({ allowEmptyTests: false });
  });

  it('keeps src/core independent from github, mcp, dsh, verifier, and cli layers', async () => {
    for (const infraFolder of [
      'src/github/**',
      'src/mcp/**',
      'src/dsh/**',
      'src/verifier/**',
      'src/cli/**',
    ]) {
      const rule = projectFiles()
        .inFolder('src/core/**')
        .shouldNot()
        .dependOnFiles()
        .inFolder(infraFolder);
      await expect(rule).toPassAsync({ allowEmptyTests: false });
    }
  });

  it('rejects hidden RegExp fallback and missing decided dependencies in a verified project', async () => {
    const proj = await makeTempProject();
    await fs.mkdir(path.join(proj, 'src', 'selector'), { recursive: true });
    await fs.writeFile(
      path.join(proj, 'package.json'),
      JSON.stringify({
        name: 'demo-selector',
        dependencies: {
          zod: '^4.0.0',
        },
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(proj, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
        },
        include: ['src/**/*'],
      }),
      'utf8'
    );

    // Bad implementation: uses a regex guess and never imports decided `zod` / `openai`
    await fs.writeFile(
      path.join(proj, 'src', 'selector', 'index.ts'),
      `export function pickModel(prompt: string): string {\n  return /fast|cheap/i.test(prompt) ? 'mini' : 'pro';\n}\n`,
      'utf8'
    );

    const mockState: WorkflowState = {
      version: 1,
      sessionId: 's1',
      workspaceRoot: proj,
      phase: 'IMPLEMENTING',
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T00:00:00.000Z',
      parts: [
        {
          partId: 'P_SEL',
          name: 'Model Selector',
          responsibility: 'Select model using capabilities registry',
          nonResponsibility: 'None',
          inputs: ['config'],
          outputs: ['modelId'],
          acceptanceCriteria: 'No regex guessing',
          forbidRegexFallback: true,
          targetPaths: ['src/selector'],
        },
      ],
      assessments: [],
      lowLocks: [],
      highPartQueue: ['P_SEL'],
      searchSessions: [],
      candidateSolutions: [],
      highDecisions: [
        {
          partId: 'P_SEL',
          partName: 'Model Selector',
          selectedOptionId: 'A',
          schemeName: 'Structured Registry',
          source: { kind: 'ai_proposed', verificationMethod: 'AST check' },
          expectedDependencies: ['zod'],
          forbidRegexInPaths: ['src/selector'],
          decidedAt: '2026-12-08T00:00:00.000Z',
        },
      ],
      usedNonces: [],
    };

    const failReport = await runImplementationVerification({
      workspaceRoot: proj,
      state: mockState,
    });
    expect(failReport.passed).toBe(false);
    expect(failReport.details.some((d) => d.includes('REGEX_FALLBACK'))).toBe(true);
    expect(failReport.details.some((d) => d.includes('ERR_MISSING_EXPECTED_DEPENDENCY'))).toBe(
      true
    );

    // Fix implementation: import `zod` and remove regex guessing
    await fs.writeFile(
      path.join(proj, 'src', 'selector', 'index.ts'),
      `import { z } from 'zod';\nconst Schema = z.object({ tier: z.enum(['fast', 'deep']) });\nexport function pickModel(raw: unknown): string {\n  const parsed = Schema.parse(raw);\n  return parsed.tier === 'fast' ? 'model-fast' : 'model-deep';\n}\n`,
      'utf8'
    );

    const passReport = await runImplementationVerification({
      workspaceRoot: proj,
      state: mockState,
    });
    expect(passReport.passed).toBe(true);
  });

  it('rejects a types-only project with no implementation files under src/', async () => {
    const proj = await makeTempProject();
    await fs.writeFile(path.join(proj, 'global.d.ts'), 'declare type OnlyTypes = string;\n');
    await fs.writeFile(
      path.join(proj, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'ES2022' }, files: ['global.d.ts'] })
    );

    const report = await runImplementationVerification({
      workspaceRoot: proj,
      state: makeEmptyState(proj),
    });
    expect(report.passed).toBe(false);
    expect(report.summary).toContain('no implementation source files');
  });

  it('returns a failed report instead of throwing for an invalid TypeScript project config', async () => {
    const proj = await makeTempProject();
    await fs.mkdir(path.join(proj, 'src'), { recursive: true });
    await fs.writeFile(path.join(proj, 'src', 'index.ts'), 'export const implemented = true;\n');
    await fs.writeFile(
      path.join(proj, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { target: 'ES2022' }, include: ['missing/**/*'] })
    );

    const report = await runImplementationVerification({
      workspaceRoot: proj,
      state: makeEmptyState(proj),
    });
    expect(report.passed).toBe(false);
    expect(report.details.some((detail) => /check error/i.test(detail))).toBe(true);
  });

  it('verifies a plain-JS root-layout project without tsconfig or src/', async () => {
    const proj = await makeTempProject();
    await fs.writeFile(
      path.join(proj, 'miniTest.js'),
      `function ok(cond, msg) { if (!cond) throw new Error(msg); }\nmodule.exports = { ok };\n`,
      'utf8'
    );

    const report = await runImplementationVerification({
      workspaceRoot: proj,
      state: makeEmptyState(proj),
    });
    expect(report.passed).toBe(true);
    expect(report.details.some((d) => d.includes('ArchUnitTS project checks skipped'))).toBe(true);
  });

  it('still rejects stub throws in a no-tsconfig workspace scan', async () => {
    const proj = await makeTempProject();
    await fs.writeFile(
      path.join(proj, 'feature.js'),
      `throw new Error('TODO: not implemented');\n`,
      'utf8'
    );

    const report = await runImplementationVerification({
      workspaceRoot: proj,
      state: makeEmptyState(proj),
    });
    expect(report.passed).toBe(false);
    expect(report.details.some((d) => d.includes('EMPTY_STUB'))).toBe(true);
  });
});
