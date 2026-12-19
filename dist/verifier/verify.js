import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearGraphCache, projectFiles } from 'archunit';
import ts from 'typescript';
/**
 * Uses the real TypeScript AST parser (not regex) to inspect a file for:
 * 1. Regex literals or `new RegExp(...)` when regex fallback is forbidden for that module.
 * 2. Stub placeholders (`throw new Error('TODO' | 'Not implemented')` or empty body functions marked TODO).
 */
export function inspectTypeScriptAst(filePath, content, options) {
    const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
    const imports = [];
    const violations = [];
    const getLine = (pos) => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
    function visit(node) {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            imports.push(node.moduleSpecifier.text);
        }
        else if (ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 'require' &&
            node.arguments.length === 1 &&
            ts.isStringLiteral(node.arguments[0])) {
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
            }
            else if (ts.isNewExpression(node) &&
                ts.isIdentifier(node.expression) &&
                node.expression.text === 'RegExp') {
                violations.push({
                    filePath,
                    line: getLine(node.getStart(sourceFile)),
                    kind: 'REGEX_FALLBACK',
                    message: 'Forbidden `new RegExp(...)` construction in anti-regex guarded module.',
                });
            }
            else if (ts.isCallExpression(node) &&
                ts.isIdentifier(node.expression) &&
                node.expression.text === 'RegExp') {
                violations.push({
                    filePath,
                    line: getLine(node.getStart(sourceFile)),
                    kind: 'REGEX_FALLBACK',
                    message: 'Forbidden `RegExp(...)` call in anti-regex guarded module.',
                });
            }
        }
        if (ts.isThrowStatement(node) &&
            ts.isNewExpression(node.expression) &&
            node.expression.arguments &&
            node.expression.arguments.length === 1 &&
            ts.isStringLiteral(node.expression.arguments[0]) &&
            /(todo|not implemented|stub|placeholder|未实现)/i.test(node.expression.arguments[0].text)) {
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
async function fileExists(filePath) {
    try {
        await fs.access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
async function hasImplementationFiles(srcDir) {
    const entries = await fs.readdir(srcDir, { recursive: true });
    return entries.some((entry) => /\.[cm]?[jt]sx?$/.test(entry) && !/\.d\.[cm]?ts$/.test(entry));
}
/** 逐文件扫描时跳过的目录：依赖、VCS、构建产物与状态目录。 */
const SOURCE_SCAN_SKIP_DIRS = new Set([
    'node_modules',
    '.git',
    '.hg',
    '.svn',
    '.whitebox',
    'dist',
    'build',
    'coverage',
    'out',
    '.next',
    '.nuxt',
    '.turbo',
    '.cache',
    '.parcel-cache',
    '.vercel',
    'backups',
    '.backup',
]);
/** 单次验证最多扫描的源文件数，防止在超大目录里跑飞。 */
const SOURCE_SCAN_MAX_FILES = 5000;
/**
 * 没有 tsconfig/src 约定时的兜底：递归收集 workspace 下所有 JS/TS 实现文件，
 * 供逐文件 AST 检查与依赖导入收集使用。
 */
async function collectSourceFiles(root) {
    const files = [];
    const walk = async (dir) => {
        if (files.length >= SOURCE_SCAN_MAX_FILES)
            return;
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (files.length >= SOURCE_SCAN_MAX_FILES)
                return;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!SOURCE_SCAN_SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
                    await walk(full);
                }
            }
            else if (/\.[cm]?[jt]sx?$/.test(entry.name) &&
                !/\.d\.[cm]?ts$/.test(entry.name)) {
                files.push(full);
            }
        }
    };
    await walk(root);
    return files;
}
function normalizePosix(p) {
    return p.replace(/\\/g, '/');
}
function matchesPrefixPath(filePath, guardedPrefix) {
    const normalizedFile = normalizePosix(filePath);
    const normalizedPrefix = normalizePosix(guardedPrefix).replace(/^\.\//, '');
    return (normalizedFile.includes(`/${normalizedPrefix}`) ||
        normalizedFile.startsWith(normalizedPrefix) ||
        normalizedFile === normalizedPrefix);
}
/**
 * P10: Post-implementation architectural & contract verification runner using ArchUnitTS (`archunit`)
 * + TypeScript AST inspection + declared dependency verification.
 */
export async function runImplementationVerification(options) {
    const details = [];
    let passed = true;
    const tsConfigResolved = options.tsConfigPath
        ? path.resolve(options.workspaceRoot, options.tsConfigPath)
        : path.join(options.workspaceRoot, 'tsconfig.json');
    // ArchUnitTS 的项目级检查（循环依赖、自定义规则收集）依赖 tsconfig + src/
    // 约定。纯 JS 或根目录布局的项目没有这两个文件时不再硬性失败，
    // 降级为对全 workspace 的逐文件 AST 检查；AST/依赖契约校验照常执行。
    const tsConfigExists = await fileExists(tsConfigResolved);
    const srcDir = path.join(options.workspaceRoot, 'src');
    const srcHasFiles = (await fileExists(srcDir)) && (await hasImplementationFiles(srcDir));
    const useArchUnit = tsConfigExists && srcHasFiles;
    const sourceFiles = await collectSourceFiles(options.workspaceRoot);
    if (sourceFiles.length === 0) {
        return {
            passed: false,
            summary: 'P10 verification failed; no implementation source files found.',
            details: [
                'Expected at least one non-declaration JavaScript or TypeScript file in the workspace.',
            ],
        };
    }
    clearGraphCache();
    if (!tsConfigExists) {
        details.push(`ArchUnitTS project checks skipped: no tsconfig.json at ${tsConfigResolved}.`);
    }
    if (!srcHasFiles) {
        details.push('ArchUnitTS project checks skipped: no implementation files under src/.');
    }
    // 1. ArchUnitTS cycle freedom check across src/**（仅 tsconfig+src 俱备时）
    if (useArchUnit) {
        try {
            const cycleViolations = await projectFiles(tsConfigResolved)
                .inFolder('src/**')
                .should()
                .haveNoCycles()
                .check({ allowEmptyTests: false, clearCache: true });
            if (cycleViolations.length > 0) {
                passed = false;
                details.push(`ArchUnitTS cycle check failed (${cycleViolations.length} violation(s)): ${cycleViolations
                    .map((v) => String(v.message ?? JSON.stringify(v)))
                    .join('; ')}`);
            }
            else {
                details.push('ArchUnitTS cycle check passed: 0 circular dependencies in src/**.');
            }
        }
        catch (err) {
            passed = false;
            details.push(`ArchUnitTS cycle check error: ${err.message}`);
        }
    }
    // 2. Collect all imports across project files and run ArchUnitTS custom AST rules
    const observedImports = new Set();
    const guardedPaths = new Set();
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
    const astViolations = [];
    if (useArchUnit) {
        let customRuleViolations;
        try {
            customRuleViolations = await projectFiles(tsConfigResolved)
                .inFolder('src/**')
                .should()
                .adhereTo((fileInfo) => {
                const checkRegex = [...guardedPaths].some((gp) => matchesPrefixPath(fileInfo.path, gp));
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
            if (customRuleViolations.length > 0 || astViolations.length > 0) {
                passed = false;
            }
        }
        catch (err) {
            return {
                passed: false,
                summary: 'P10 verification failed; see details.',
                details: [...details, `ArchUnitTS AST check error: ${err.message}`],
            };
        }
    }
    else {
        // 无 tsconfig/src 时的逐文件扫描：与 adhereTo 回调同一套判定，
        // 覆盖全 workspace（已排除依赖/构建/状态目录）。
        for (const file of sourceFiles) {
            const rel = normalizePosix(path.relative(options.workspaceRoot, file));
            const checkRegex = [...guardedPaths].some((gp) => matchesPrefixPath(rel, gp));
            let sourceText;
            try {
                sourceText = fsSync.readFileSync(file, 'utf8');
            }
            catch {
                continue;
            }
            const result = inspectTypeScriptAst(rel, sourceText, { checkRegex });
            for (const imp of result.imports) {
                observedImports.add(imp);
            }
            astViolations.push(...result.violations);
        }
        if (astViolations.length > 0)
            passed = false;
    }
    if (astViolations.length > 0) {
        for (const v of astViolations) {
            details.push(`[${v.kind}] ${v.filePath}:${v.line} — ${v.message}`);
        }
    }
    else if (useArchUnit) {
        details.push('ArchUnitTS AST anti-stub & anti-regex checks passed.');
    }
    else {
        details.push(`AST anti-stub & anti-regex checks passed (${sourceFiles.length} files scanned; ArchUnitTS project rules skipped).`);
    }
    // 3. Verify declared expected dependencies from Step 6 decisions are genuinely installed & imported
    if (options.checkDependencies !== false) {
        const expectedDeps = new Set();
        for (const decision of options.state.highDecisions) {
            for (const dep of decision.expectedDependencies) {
                expectedDeps.add(dep);
            }
        }
        if (expectedDeps.size > 0) {
            const pkgPath = path.join(options.workspaceRoot, 'package.json');
            let declaredDeps = {};
            if (await fileExists(pkgPath)) {
                const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
                declaredDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
            }
            for (const dep of expectedDeps) {
                const inPackageJson = Boolean(declaredDeps[dep]);
                const importedInCode = [...observedImports].some((imp) => imp === dep || imp.startsWith(`${dep}/`));
                if (!inPackageJson || !importedInCode) {
                    passed = false;
                    details.push(`ERR_MISSING_EXPECTED_DEPENDENCY: Decided dependency "${dep}" is missing (inPackageJson=${inPackageJson}, importedInCode=${importedInCode}).`);
                }
                else {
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
//# sourceMappingURL=verify.js.map