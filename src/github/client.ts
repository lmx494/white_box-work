import { Octokit } from 'octokit';
import { spawnSync } from 'node:child_process';
import { ProxyAgent, fetch as undiciFetch } from 'undici';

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

/**
 * `gh auth token` 兜底：DSH 桌面进程的环境变量里通常没有 GITHUB_TOKEN，
 * 但本机装了 GitHub CLI 并登录时可以直接取。结果进程内缓存（含失败），
 * 避免每次搜索都 spawn 子进程。token 只用于 Authorization 头，不落日志。
 */
let ghTokenCache: { tried: boolean; value?: string } = { tried: false };

export function resolveGhCliToken(): string | undefined {
  if (ghTokenCache.tried) return ghTokenCache.value;
  ghTokenCache.tried = true;
  for (const bin of ['gh', 'gh.exe']) {
    try {
      const res = spawnSync(bin, ['auth', 'token'], {
        timeout: 5000,
        encoding: 'utf8',
      });
      const token =
        !res.error && res.status === 0 ? res.stdout?.trim() : '';
      if (token) {
        ghTokenCache.value = token;
        return token;
      }
    } catch {
      // 二进制不存在或超时：尝试下一个候选名。
    }
  }
  return undefined;
}

/** Test hook: 清空 gh token 缓存。 */
export function clearGhTokenCache(): void {
  ghTokenCache = { tried: false };
}

/**
 * Resolves GitHub token and proxy settings from explicit overrides or environment.
 */
export function resolveGitHubEnvironment(config: GitHubClientConfig = {}): {
  token?: string;
  proxyUrl?: string;
  timeoutMs: number;
} {
  const token =
    config.token ??
    process.env.WHITEBOX_GITHUB_TOKEN ??
    process.env.GITHUB_TOKEN ??
    process.env.GH_TOKEN ??
    resolveGhCliToken();

  const proxyUrl =
    config.proxyUrl ??
    process.env.WHITEBOX_GITHUB_PROXY ??
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    process.env.HTTP_PROXY ??
    process.env.http_proxy;

  return {
    token: token?.trim() || undefined,
    proxyUrl: proxyUrl?.trim() || undefined,
    timeoutMs: config.timeoutMs ?? 15000,
  };
}

/**
 * Builds an Octokit client configured with Undici ProxyAgent when proxy env vars exist.
 */
export function createGitHubClient(config: GitHubClientConfig = {}): ResolvedGitHubClient {
  const env = resolveGitHubEnvironment(config);
  const proxyAgent = env.proxyUrl ? new ProxyAgent(env.proxyUrl) : undefined;

  const customFetch: typeof fetch = async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), env.timeoutMs);
    const signal = init?.signal
      ? AbortSignal.any([init.signal, controller.signal])
      : controller.signal;

    try {
      const response = await undiciFetch(input as string | URL, {
        ...(init as Record<string, unknown>),
        signal,
        ...(proxyAgent ? { dispatcher: proxyAgent } : {}),
      });
      return response as unknown as Response;
    } finally {
      clearTimeout(timer);
    }
  };

  const octokit = new Octokit({
    auth: env.token,
    userAgent: 'whitebox-workflow/0.1.0',
    request: {
      fetch: customFetch,
    },
  });

  return {
    octokit,
    authenticated: Boolean(env.token),
    proxyUrl: env.proxyUrl,
  };
}

/**
 * Formats network/rate-limit errors with clear remediation steps (never hiding failures).
 */
export function formatGitHubError(err: unknown, context: ResolvedGitHubClient): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;

  if (status === 403 || status === 429) {
    return new Error(
      `ERR_GITHUB_RATE_LIMIT (status ${status}): ${msg}. Authenticated=${context.authenticated} (${context.authenticated ? '30 req/min limit' : '10 req/min limit — set GITHUB_TOKEN or WHITEBOX_GITHUB_TOKEN to raise limit'}).`
    );
  }

  if (/(EOF|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|AbortError)/i.test(msg)) {
    return new Error(
      `ERR_GITHUB_NETWORK: Unable to reach api.github.com (${msg}). Current proxy=${context.proxyUrl ?? 'NONE'}. If behind a proxy, set HTTPS_PROXY or WHITEBOX_GITHUB_PROXY and retry.`
    );
  }

  return new Error(`ERR_GITHUB_API: ${msg}`);
}
