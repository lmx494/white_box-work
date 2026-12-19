import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkflowEngine } from '../core/state-machine.js';
import { createGitHubClient, formatGitHubError, resolveGitHubEnvironment, } from '../github/client.js';
async function exists(p) {
    try {
        await fs.access(p);
        return true;
    }
    catch {
        return false;
    }
}
/**
 * P9: Environment & installation diagnostics (`whitebox doctor`).
 */
export async function runDoctor(options) {
    const checks = [];
    const homeDir = options.homeDir ?? os.homedir();
    // 1. Node version >= 20
    const major = Number(process.versions.node.split('.')[0]);
    checks.push({
        name: 'Node.js runtime',
        status: major >= 20 ? 'PASS' : 'FAIL',
        detail: `v${process.versions.node} (requires >= 20)`,
    });
    // 2. Build artifacts check
    const pluginDist = path.join(options.packageRoot, 'dist', 'dsh', 'plugin.js');
    const mcpDist = path.join(options.packageRoot, 'dist', 'mcp', 'index.js');
    const hasPluginDist = await exists(pluginDist);
    const hasMcpDist = await exists(mcpDist);
    checks.push({
        name: 'Compiled JS artifacts',
        status: hasPluginDist && hasMcpDist ? 'PASS' : 'FAIL',
        detail: `plugin=${hasPluginDist}, mcp=${hasMcpDist} (run \`pnpm run build\` if false)`,
    });
    // 3. GitHub token & proxy visibility
    const ghEnv = resolveGitHubEnvironment();
    checks.push({
        name: 'GitHub token configuration',
        status: ghEnv.token ? 'PASS' : 'WARN',
        detail: ghEnv.token
            ? 'Token detected (30 req/min Search API limit + GraphQL batch details enabled).'
            : 'No GITHUB_TOKEN/WHITEBOX_GITHUB_TOKEN found (10 req/min limit; GraphQL falls back to REST).',
    });
    checks.push({
        name: 'GitHub proxy environment',
        status: 'PASS',
        detail: ghEnv.proxyUrl
            ? `Using proxy ${ghEnv.proxyUrl}`
            : 'No HTTPS_PROXY/WHITEBOX_GITHUB_PROXY set (direct connection).',
    });
    // 4. Optional live GitHub API check
    if (options.checkNetwork) {
        const client = createGitHubClient();
        try {
            const res = await client.octokit.rest.rateLimit.get();
            checks.push({
                name: 'Live GitHub API connectivity',
                status: 'PASS',
                detail: `Reachable. Search remaining=${res.data.resources.search.remaining}/${res.data.resources.search.limit}.`,
            });
        }
        catch (err) {
            checks.push({
                name: 'Live GitHub API connectivity',
                status: 'FAIL',
                detail: formatGitHubError(err, client).message,
            });
        }
    }
    // 5. DSH adapter files (project or global)
    const projSkill = path.join(options.workspaceRoot, '.dsh', 'skills', 'whitebox', 'SKILL.md');
    const globalSkill = path.join(homeDir, '.dsh', 'skills', 'whitebox', 'SKILL.md');
    const hasProj = await exists(projSkill);
    const hasGlobal = await exists(globalSkill);
    checks.push({
        name: 'DSH /whitebox Skill & Cordis patch',
        status: hasProj || hasGlobal ? 'PASS' : 'WARN',
        detail: `projectInstalled=${hasProj}, globalInstalled=${hasGlobal}`,
    });
    // 6. Active workspace ledger check
    const engine = new WorkflowEngine(options.workspaceRoot);
    const state = await engine.loadState();
    if (state) {
        const integrity = await engine.ledger.verifyIntegrity();
        checks.push({
            name: 'Workspace audit ledger integrity',
            status: integrity.valid ? 'PASS' : 'FAIL',
            detail: integrity.valid
                ? `Valid (${integrity.count} entries), current phase=${state.phase}`
                : `Corrupted: ${integrity.error}`,
        });
    }
    else {
        checks.push({
            name: 'Workspace audit ledger integrity',
            status: 'PASS',
            detail: 'No active .whitebox session in workspace yet.',
        });
    }
    const hasFail = checks.some((c) => c.status === 'FAIL');
    const hasWarn = checks.some((c) => c.status === 'WARN');
    return {
        overall: hasFail ? 'FAIL' : hasWarn ? 'WARN' : 'PASS',
        checks,
    };
}
//# sourceMappingURL=doctor.js.map