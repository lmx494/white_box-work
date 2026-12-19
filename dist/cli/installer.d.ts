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
/**
 * Safely installs Whitebox DSH Skill, Cordis plugin patch, and MCP server registration
 * into project (`.dsh/`) or global (`~/.dsh/`) without overwriting existing entries.
 */
export declare function installDshAdapter(options: InstallOptions): Promise<InstallResult>;
/**
 * Cleanly uninstalls Whitebox entries from `.dsh/` or `~/.dsh/` while preserving user configs.
 */
export declare function uninstallDshAdapter(options: {
    scope: InstallScope;
    workspaceRoot: string;
    packageRoot: string;
    homeDir?: string;
}): Promise<{
    removed: string[];
    preserved: string[];
}>;
