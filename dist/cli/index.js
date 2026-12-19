#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkflowEngine } from '../core/state-machine.js';
import { runImplementationVerification } from '../verifier/verify.js';
import { runDoctor } from './doctor.js';
import { installDshAdapter, uninstallDshAdapter } from './installer.js';
function getFlagValue(args, flag) {
    const idx = args.indexOf(flag);
    if (idx === -1 || idx + 1 >= args.length)
        return undefined;
    return args[idx + 1];
}
function getPackageRoot() {
    const here = path.dirname(fileURLToPath(import.meta.url));
    return path.resolve(here, '..', '..');
}
async function main() {
    const [, , command = 'help', ...rest] = process.argv;
    const workspaceRoot = path.resolve(getFlagValue(rest, '--workspace') ?? process.cwd());
    const homeDir = getFlagValue(rest, '--home');
    const scopeArg = getFlagValue(rest, '--scope') ?? 'project';
    const scope = scopeArg === 'global' ? 'global' : 'project';
    const packageRoot = getPackageRoot();
    switch (command) {
        case 'install': {
            const result = await installDshAdapter({
                scope,
                workspaceRoot,
                packageRoot,
                homeDir,
            });
            console.log(JSON.stringify(result, null, 2));
            return;
        }
        case 'uninstall': {
            const result = await uninstallDshAdapter({
                scope,
                workspaceRoot,
                packageRoot,
                homeDir,
            });
            console.log(JSON.stringify(result, null, 2));
            return;
        }
        case 'doctor': {
            const report = await runDoctor({
                workspaceRoot,
                packageRoot,
                homeDir,
                checkNetwork: rest.includes('--network'),
            });
            console.log(JSON.stringify(report, null, 2));
            if (report.overall === 'FAIL')
                process.exitCode = 1;
            return;
        }
        case 'status': {
            const engine = new WorkflowEngine(workspaceRoot);
            const state = await engine.loadState();
            const integrity = await engine.ledger.verifyIntegrity();
            console.log(JSON.stringify({ state, ledgerIntegrity: integrity }, null, 2));
            return;
        }
        case 'confirm-turn': {
            const utterance = getFlagValue(rest, '--utterance') ?? 'Human CLI confirmed';
            const engine = new WorkflowEngine(workspaceRoot);
            const state = await engine.loadState();
            if (!state?.pendingChallenge) {
                throw new Error('No pending human gate challenge in current workspace.');
            }
            const receipt = await engine.gatekeeper.stampReceipt({
                challenge: state.pendingChallenge,
                source: 'cli_confirm',
                userUtterance: utterance,
            });
            console.log(JSON.stringify(receipt, null, 2));
            return;
        }
        case 'verify': {
            const engine = new WorkflowEngine(workspaceRoot);
            const state = await engine.loadState();
            if (!state) {
                throw new Error('No active .whitebox session found.');
            }
            const report = await runImplementationVerification({ workspaceRoot, state });
            await engine.recordVerification(report);
            console.log(JSON.stringify(report, null, 2));
            if (!report.passed)
                process.exitCode = 1;
            return;
        }
        case 'reset': {
            const state = await new WorkflowEngine(workspaceRoot).initSession(true);
            console.log(JSON.stringify({ sessionId: state.sessionId, phase: state.phase }, null, 2));
            return;
        }
        default: {
            console.log([
                'Whitebox Workflow CLI (DSH-first edition)',
                '',
                'Commands:',
                '  install [--scope project|global] [--workspace <dir>]',
                '  uninstall [--scope project|global] [--workspace <dir>]',
                '  doctor [--workspace <dir>] [--network]',
                '  status [--workspace <dir>]',
                '  confirm-turn --utterance "<text>" [--workspace <dir>]',
                '  verify [--workspace <dir>]',
                '  reset [--workspace <dir>]',
            ].join('\n'));
        }
    }
}
main().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
//# sourceMappingURL=index.js.map