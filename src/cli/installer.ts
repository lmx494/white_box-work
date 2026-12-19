import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type InstallScope = 'project' | 'global';

export interface InstallOptions {
  scope: InstallScope;
  workspaceRoot: string;
  packageRoot: string;
  homeDir?: string;
}

export interface InstallResult {
  scope: InstallScope;
  targetDshDir: string;
  installedFiles: string[];
  backupsCreated: string[];
  patchCommandHint: string;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function backupIfExists(filePath: string): Promise<string | null> {
  if (!(await exists(filePath))) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${filePath}.bak.${stamp}`;
  await fs.copyFile(filePath, backupPath);
  return backupPath;
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown>> {
  if (!(await exists(filePath))) return {};
  const raw = await fs.readFile(filePath, 'utf8');
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Safely installs Whitebox DSH Skill, Cordis plugin patch, and MCP server registration
 * into project (`.dsh/`) or global (`~/.dsh/`) without overwriting existing entries.
 */
export async function installDshAdapter(options: InstallOptions): Promise<InstallResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const targetDshDir =
    options.scope === 'global'
      ? path.join(homeDir, '.dsh')
      : path.join(path.resolve(options.workspaceRoot), '.dsh');

  const backupsCreated: string[] = [];
  const installedFiles: string[] = [];

  // 1. Copy SKILL.md
  const sourceSkillPath = path.join(
    options.packageRoot,
    '.dsh',
    'skills',
    'whitebox',
    'SKILL.md'
  );
  const targetSkillDir = path.join(targetDshDir, 'skills', 'whitebox');
  const targetSkillPath = path.join(targetSkillDir, 'SKILL.md');

  const skillContent = await fs.readFile(sourceSkillPath, 'utf8');
  await fs.mkdir(targetSkillDir, { recursive: true });
  if (path.resolve(sourceSkillPath) !== path.resolve(targetSkillPath)) {
    const existingBackup = await backupIfExists(targetSkillPath);
    if (existingBackup) backupsCreated.push(existingBackup);
    await fs.writeFile(targetSkillPath, skillContent, 'utf8');
  }
  installedFiles.push(targetSkillPath);

  // 2. Write resolved Cordis patch file pointing to compiled dist/dsh/plugin.js
  const pluginEntry = path
    .join(options.packageRoot, 'dist', 'dsh', 'plugin.js')
    .replace(/\\/g, '/');
  const patchPath = path.join(targetDshDir, 'plugins', 'whitebox-cordis.patch.yml');
  await fs.mkdir(path.dirname(patchPath), { recursive: true });
  const patchBackup = await backupIfExists(patchPath);
  if (patchBackup) backupsCreated.push(patchBackup);
  await fs.writeFile(
    patchPath,
    `- insert:\n    - id: whitebox\n      name: '${pluginEntry}'\n`,
    'utf8'
  );
  installedFiles.push(patchPath);

  // 3. Merge MCP entry into mcp.json without clobbering user servers
  const mcpConfigPath = path.join(targetDshDir, 'mcp.json');
  const mcpBackup = await backupIfExists(mcpConfigPath);
  if (mcpBackup) backupsCreated.push(mcpBackup);
  const mcpConfig = await readJsonSafe(mcpConfigPath);
  const existingServers =
    typeof mcpConfig.mcpServers === 'object' && mcpConfig.mcpServers !== null
      ? (mcpConfig.mcpServers as Record<string, unknown>)
      : {};
  const mcpEntry = path.join(options.packageRoot, 'dist', 'mcp', 'index.js');

  mcpConfig.mcpServers = {
    ...existingServers,
    whitebox: {
      command: process.execPath,
      args: [mcpEntry],
      env: {
        WHITEBOX_WORKSPACE: options.workspaceRoot,
      },
    },
  };
  await fs.writeFile(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');
  installedFiles.push(mcpConfigPath);

  // 4. Write install manifest for clean uninstall
  const manifestPath = path.join(targetDshDir, 'whitebox-install-manifest.json');
  await fs.writeFile(
    manifestPath,
    JSON.stringify(
      {
        installedAt: new Date().toISOString(),
        scope: options.scope,
        packageRoot: options.packageRoot,
        files: installedFiles,
      },
      null,
      2
    ),
    'utf8'
  );
  installedFiles.push(manifestPath);

  return {
    scope: options.scope,
    targetDshDir,
    installedFiles,
    backupsCreated,
    patchCommandHint: `dsh web --patch "${patchPath}"`,
  };
}

/**
 * Cleanly uninstalls Whitebox entries from `.dsh/` or `~/.dsh/` while preserving user configs.
 */
export async function uninstallDshAdapter(options: {
  scope: InstallScope;
  workspaceRoot: string;
  packageRoot: string;
  homeDir?: string;
}): Promise<{ removed: string[]; preserved: string[] }> {
  const homeDir = options.homeDir ?? os.homedir();
  const targetDshDir =
    options.scope === 'global'
      ? path.join(homeDir, '.dsh')
      : path.join(path.resolve(options.workspaceRoot), '.dsh');

  const removed: string[] = [];
  const preserved: string[] = [];

  // Remove skill only if not inside the source package repo itself
  const sourceSkillPath = path.resolve(
    options.packageRoot,
    '.dsh',
    'skills',
    'whitebox',
    'SKILL.md'
  );
  const targetSkillPath = path.resolve(targetDshDir, 'skills', 'whitebox', 'SKILL.md');
  if (sourceSkillPath !== targetSkillPath && (await exists(targetSkillPath))) {
    await fs.rm(path.dirname(targetSkillPath), { recursive: true, force: true });
    removed.push(path.dirname(targetSkillPath));
  } else if (sourceSkillPath === targetSkillPath) {
    preserved.push(targetSkillPath);
  }

  const patchPath = path.join(targetDshDir, 'plugins', 'whitebox-cordis.patch.yml');
  if (await exists(patchPath)) {
    await fs.rm(patchPath, { force: true });
    removed.push(patchPath);
  }

  const mcpConfigPath = path.join(targetDshDir, 'mcp.json');
  if (await exists(mcpConfigPath)) {
    const mcpConfig = await readJsonSafe(mcpConfigPath);
    const servers =
      typeof mcpConfig.mcpServers === 'object' && mcpConfig.mcpServers !== null
        ? ({ ...(mcpConfig.mcpServers as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    if ('whitebox' in servers) {
      delete servers.whitebox;
      mcpConfig.mcpServers = servers;
      await fs.writeFile(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');
      removed.push(`${mcpConfigPath}#mcpServers.whitebox`);
    }
    if (Object.keys(servers).length > 0) {
      preserved.push(mcpConfigPath);
    }
  }

  const manifestPath = path.join(targetDshDir, 'whitebox-install-manifest.json');
  if (await exists(manifestPath)) {
    await fs.rm(manifestPath, { force: true });
    removed.push(manifestPath);
  }

  return { removed, preserved };
}
