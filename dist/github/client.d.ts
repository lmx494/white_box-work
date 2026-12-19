import { Octokit } from 'octokit';
export interface GitHubClientConfig {
    token?: string;
    proxyUrl?: string;
    timeoutMs?: number;
}
export interface ResolvedGitHubClient {
    octokit: Octokit;
    authenticated: boolean;
    proxyUrl?: string;
}
export declare function resolveGhCliToken(): string | undefined;
/** Test hook: 清空 gh token 缓存。 */
export declare function clearGhTokenCache(): void;
/**
 * Resolves GitHub token and proxy settings from explicit overrides or environment.
 */
export declare function resolveGitHubEnvironment(config?: GitHubClientConfig): {
    token?: string;
    proxyUrl?: string;
    timeoutMs: number;
};
/**
 * Builds an Octokit client configured with Undici ProxyAgent when proxy env vars exist.
 */
export declare function createGitHubClient(config?: GitHubClientConfig): ResolvedGitHubClient;
/**
 * Formats network/rate-limit errors with clear remediation steps (never hiding failures).
 */
export declare function formatGitHubError(err: unknown, context: ResolvedGitHubClient): Error;
