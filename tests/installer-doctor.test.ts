import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../src/cli/doctor.js';
import { installDshAdapter, uninstallDshAdapter } from '../src/cli/installer.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))
  );
});

describe('P9: DSH Installer, Uninstaller, and Doctor CLI', () => {
  it('merges mcp.json without overwriting existing servers, creates backups, and uninstalls cleanly', async () => {
    const packageRoot = path.resolve('.');
    const workspaceRoot = await makeTempDir('wb-ws-');
    const fakeHome = await makeTempDir('wb-home-');

    const globalDshDir = path.join(fakeHome, '.dsh');
    await fs.mkdir(globalDshDir, { recursive: true });
    await fs.writeFile(
      path.join(globalDshDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          existingTool: { command: 'node', args: ['other.js'] },
        },
      }),
      'utf8'
    );

    const installed = await installDshAdapter({
      scope: 'global',
      workspaceRoot,
      packageRoot,
      homeDir: fakeHome,
    });

    expect(installed.backupsCreated.length).toBeGreaterThanOrEqual(1);

    const mergedMcp = JSON.parse(
      await fs.readFile(path.join(globalDshDir, 'mcp.json'), 'utf8')
    ) as { mcpServers: Record<string, unknown> };
    expect(mergedMcp.mcpServers.existingTool).toBeDefined();
    expect(mergedMcp.mcpServers.whitebox).toBeDefined();

    const doctorReport = await runDoctor({
      workspaceRoot,
      packageRoot,
      homeDir: fakeHome,
    });
    expect(doctorReport.checks.some((c) => c.name === 'Node.js runtime' && c.status === 'PASS')).toBe(
      true
    );

    const uninstalled = await uninstallDshAdapter({
      scope: 'global',
      workspaceRoot,
      packageRoot,
      homeDir: fakeHome,
    });
    expect(uninstalled.preserved).toContain(path.join(globalDshDir, 'mcp.json'));

    const postUninstallMcp = JSON.parse(
      await fs.readFile(path.join(globalDshDir, 'mcp.json'), 'utf8')
    ) as { mcpServers: Record<string, unknown> };
    expect(postUninstallMcp.mcpServers.existingTool).toBeDefined();
    expect(postUninstallMcp.mcpServers.whitebox).toBeUndefined();
  });
});
