import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearGraphCache, projectFiles } from 'archunit';
import ts from 'typescript';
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
export function inspectTypeScriptAst(
  filePath: string,
  content: string,
  options: { checkRegex: boolean }
): { imports: string[]; violations: AstViolation[] } {
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const violations: AstViolation[] = [];

  const getLine = (pos: number) =>
    sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      imports.push(node.arguments[0].text);
    }

    if (options.checkRegex) {
      if (ts.isRegularExpressionLiteral(node)) {
        violations.push({
          filePath,
          line: getLine(node.getStart(sourceFile)),
          kind: 'REGEX_FALLBACK',
          message: `Forbidden RegExp literal (${node.text}) in anti-regex guarded module.`,
        });
      } else if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'RegExp'
      ) {
        violations.push({
          filePath,
          line: getLine(node.getStart(sourceFile)),
          kind: 'REGEX_FALLBACK',
          message: 'Forbidden `new RegExp(...)` construction in anti-regex guarded module.',
        });
      } else if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'RegExp'
      ) {
        violations.push({
          filePath,
          line: getLine(node.getStart(sourceFile)),
          kind: 'REGEX_FALLBACK',
          message: 'Forbidden `RegExp(...)` call in anti-regex guarded module.',
        });
      }
    }

    if (
      ts.isThrowStatement(node) &&
      ts.isNewExpression(node.expression) &&
      node.expression.arguments &&
      node.expression.arguments.length === 1 &&
      ts.isStringLiteral(node.expression.arguments[0]!) &&
      /(todo|not implemented|stub|placeholder|未实现)/i.test(
        node.expression.arguments[0].text
      )
    ) {
      violations.push({
        filePath,
        line: getLine(node.getStart(sourceFile)),
        kind: 'EMPTY_STUB',
        message: `Detected stub error throw ("${node.expression.arguments[0].text}").`,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { imports, violations };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function hasImplementationFiles(srcDir: string): Promise<boolean> {
  const entries = await fs.readdir(srcDir, { recursive: true });
  return entries.some(
    (entry) => /\.[cm]?[jt]sx?$/.test(entry) && !/\.d\.[cm]?ts$/.test(entry)
  );
}

function normalizePosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function matchesPrefixPath(filePath: string, guardedPrefix: string): boolean {
  const normalizedFile = normalizePosix(filePath);
  const normalizedPrefix = normalizePosix(guardedPrefix).replace(/^\.\//, '');
  return (
    normalizedFile.includes(`/${normalizedPrefix}`) ||
    normalizedFile.startsWith(normalizedPrefix) ||
    normalizedFile === normalizedPrefix
  );
}

/**
 * P10: Post-implementation architectural & contract verification runner using ArchUnitTS (`archunit`)
 * + TypeScript AST inspection + declared dependency verification.
 */
export async function runImplementationVerification(
  options: VerificationOptions
): Promise<VerificationReport> {
  const details: string[] = [];
  let passed = true;

  const tsConfigResolved = options.tsConfigPath
    ? path.resolve(options.workspaceRoot, options.tsConfigPath)
    : path.join(options.workspaceRoot, 'tsconfig.json');

  if (!(await fileExists(tsConfigResolved))) {
    return {
      passed: false,
      summary: 'Missing tsconfig.json for ArchUnitTS verification.',
      details: [`Cannot find ${tsConfigResolved}`],
    };
  }

  clearGraphCache();

  // 1. ArchUnitTS cycle freedom check across src/**
  const srcDir = path.join(options.workspaceRoot, 'src');
  if (!(await fileExists(srcDir)) || !(await hasImplementationFiles(srcDir))) {
    return {
      passed: false,
      summary: 'P10 verification failed; no implementation source files found.',
      details: ['Expected at least one non-declaration JavaScript or TypeScript file under src/.'],
    };
  }

  try {
    const cycleViolations = await projectFiles(tsConfigResolved)
      .inFolder('src/**')
      .should()
      .haveNoCycles()
      .check({ allowEmptyTests: false, clearCache: true });

    if (cycleViolations.length > 0) {
      passed = false;
      details.push(
        `ArchUnitTS cycle check failed (${cycleViolations.length} violation(s)): ${cycleViolations
          .map((v) => String((v as { message?: string }).message ?? JSON.stringify(v)))
          .join('; ')}`
      );
    } else {
      details.push('ArchUnitTS cycle check passed: 0 circular dependencies in src/**.');
    }
  } catch (err) {
    passed = false;
    details.push(`ArchUnitTS cycle check error: ${(err as Error).message}`);
  }

  // 2. Collect all imports across project files and run ArchUnitTS custom AST rules
  const observedImports = new Set<string>();
  const guardedPaths = new Set<string>();
  for (const decision of options.state.highDecisions) {
    for (const p of decision.forbidRegexInPaths) {
      guardedPaths.add(p);
    }
  }
  for (const part of options.state.parts) {
    if (part.forbidRegexFallback && part.targetPaths) {
      for (const p of part.targetPaths) {
        guardedPaths.add(p);
      }
    }
  }

  const astViolations: AstViolation[] = [];
  let customRuleViolations: unknown[];
  try {
    customRuleViolations = await projectFiles(tsConfigResolved)
      .inFolder('src/**')
      .should()
      .adhereTo((fileInfo) => {
        const checkRegex = [...guardedPaths].some((gp) =>
          matchesPrefixPath(fileInfo.path, gp)
        );
        // Read relative to workspaceRoot because ArchUnitTS reads fileInfo.path relative to process.cwd()
        const resolvedFile = path.resolve(options.workspaceRoot, fileInfo.path);
        const sourceText = fsSync.existsSync(resolvedFile)
          ? fsSync.readFileSync(resolvedFile, 'utf8')
          : fileInfo.content;
        const result = inspectTypeScriptAst(fileInfo.path, sourceText, {
          checkRegex,
        });
        for (const imp of result.imports) {
          observedImports.add(imp);
        }
        astViolations.push(...result.violations);
        return result.violations.length === 0;
      }, 'Files must not contain anti-regex or stub violations')
      .check({ allowEmptyTests: false, clearCache: true });
  } catch (err) {
    return {
      passed: false,
      summary: 'P10 verification failed; see details.',
      details: [...details, `ArchUnitTS AST check error: ${(err as Error).message}`],
    };
  }

  if (customRuleViolations.length > 0 || astViolations.length > 0) {
    passed = false;
    for (const v of astViolations) {
      details.push(`[${v.kind}] ${v.filePath}:${v.line} — ${v.message}`);
    }
  } else {
    details.push('ArchUnitTS AST anti-stub & anti-regex checks passed.');
  }

  // 3. Verify declared expected dependencies from Step 6 decisions are genuinely installed & imported
  if (options.checkDependencies !== false) {
    const expectedDeps = new Set<string>();
    for (const decision of options.state.highDecisions) {
      for (const dep of decision.expectedDependencies) {
        expectedDeps.add(dep);
      }
    }

    if (expectedDeps.size > 0) {
      const pkgPath = path.join(options.workspaceRoot, 'package.json');
      let declaredDeps: Record<string, string> = {};
      if (await fileExists(pkgPath)) {
        const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        declaredDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      }

      for (const dep of expectedDeps) {
        const inPackageJson = Boolean(declaredDeps[dep]);
        const importedInCode = [...observedImports].some(
          (imp) => imp === dep || imp.startsWith(`${dep}/`)
        );
        if (!inPackageJson || !importedInCode) {
          passed = false;
          details.push(
            `ERR_MISSING_EXPECTED_DEPENDENCY: Decided dependency "${dep}" is missing (inPackageJson=${inPackageJson}, importedInCode=${importedInCode}).`
          );
        } else {
          details.push(`Verified decided dependency "${dep}" is installed and imported.`);
        }
      }
    }
  }

  return {
    passed,
    summary: passed
      ? 'All P10 ArchUnitTS, AST anti-stub/anti-regex, and contract dependency checks passed.'
      : 'P10 verification failed; see details.',
    details,
  };
}
