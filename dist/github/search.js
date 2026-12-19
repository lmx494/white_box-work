import { randomBytes } from 'node:crypto';
import { createGitHubClient, formatGitHubError, } from './client.js';
/**
 * Computes the UTC cutoff timestamp `maxAgeMonths` prior to `referenceDate`.
 */
export function computeMaintenanceCutoff(referenceDate, maxAgeMonths) {
    const cutoff = new Date(referenceDate.getTime());
    cutoff.setUTCMonth(cutoff.getUTCMonth() - maxAgeMonths);
    return cutoff;
}
/**
 * Hard filter: removes repositories that fail minStars, recent commit window, or non-archived status.
 * Non-matching repositories are deleted directly per workflow policy.
 */
export function filterQualifiedRepos(candidates, options) {
    const cutoffMs = computeMaintenanceCutoff(options.now, options.maxAgeMonths).getTime();
    const deduped = new Map();
    for (const repo of candidates) {
        const key = repo.fullName.toLowerCase();
        const existing = deduped.get(key);
        if (!existing || repo.stars > existing.stars) {
            deduped.set(key, repo);
        }
    }
    const qualified = [];
    let removedCount = 0;
    for (const repo of deduped.values()) {
        const pushedMs = Date.parse(repo.pushedAt);
        const passesStars = repo.stars >= options.minStars;
        const passesRecent = Number.isFinite(pushedMs) && pushedMs >= cutoffMs;
        const passesActive = !repo.archived && !repo.disabled;
        if (passesStars && passesRecent && passesActive) {
            qualified.push(repo);
        }
        else {
            removedCount += 1;
        }
    }
    qualified.sort((a, b) => b.stars - a.stars);
    return { qualified, removedCount };
}
function summarizeManifest(rawJson, label) {
    if (!rawJson)
        return '';
    if (label === 'package.json') {
        try {
            const pkg = JSON.parse(rawJson);
            const deps = Object.keys(pkg.dependencies ?? {}).slice(0, 15).join(', ');
            const peers = Object.keys(pkg.peerDependencies ?? {}).slice(0, 8).join(', ');
            return `package.json(name=${pkg.name ?? 'unknown'}; deps=[${deps}]; peers=[${peers}])`;
        }
        catch {
            return `package.json(raw): ${rawJson.slice(0, 200)}`;
        }
    }
    return `${label}: ${rawJson.slice(0, 300)}`;
}
/**
 * Default Octokit (REST Search + GraphQL Batch Details) backend.
 */
export class OctokitSearchBackend {
    resolved;
    octokit;
    constructor(config = {}) {
        this.resolved = createGitHubClient(config);
        this.octokit = this.resolved.octokit;
    }
    async searchRepositories(query, perPage) {
        try {
            const res = await this.octokit.rest.search.repos({
                q: query,
                sort: 'stars',
                order: 'desc',
                per_page: perPage,
            });
            return res.data.items.map((item) => ({
                fullName: item.full_name,
                htmlUrl: item.html_url,
                description: item.description ?? '',
                stars: item.stargazers_count,
                pushedAt: item.pushed_at ?? '',
                archived: Boolean(item.archived),
                disabled: Boolean(item.disabled),
            }));
        }
        catch (err) {
            throw formatGitHubError(err, this.resolved);
        }
    }
    async fetchRepoDetails(repos) {
        if (repos.length === 0)
            return {};
        // Build one GraphQL query using safe aliases (`r0`, `r1`, ...) to fetch README + manifests in one round-trip.
        const fragments = repos.map((repo, index) => {
            const ownerEscaped = JSON.stringify(repo.owner);
            const nameEscaped = JSON.stringify(repo.name);
            return `
        r${index}: repository(owner: ${ownerEscaped}, name: ${nameEscaped}) {
          readmeUpper: object(expression: "HEAD:README.md") { ... on Blob { text } }
          readmeLower: object(expression: "HEAD:readme.md") { ... on Blob { text } }
          pkgJson: object(expression: "HEAD:package.json") { ... on Blob { text } }
          pyproject: object(expression: "HEAD:pyproject.toml") { ... on Blob { text } }
        }
      `;
        });
        const query = `query BatchRepoDetails {\n${fragments.join('\n')}\n}`;
        try {
            const data = await this.octokit.graphql(query);
            const out = {};
            repos.forEach((repo, index) => {
                const key = `${repo.owner}/${repo.name}`;
                const node = data[`r${index}`];
                const readmeText = node?.readmeUpper?.text ?? node?.readmeLower?.text ?? '';
                const manifestSummary = summarizeManifest(node?.pkgJson?.text, 'package.json') ||
                    summarizeManifest(node?.pyproject?.text, 'pyproject.toml');
                out[key.toLowerCase()] = {
                    readmeExcerpt: readmeText.replace(/\s+/g, ' ').trim().slice(0, 600),
                    manifestSummary,
                };
            });
            return out;
        }
        catch (err) {
            // GraphQL requires authentication on GitHub; degrade gracefully to REST README fetch if unauthenticated.
            if (!this.resolved.authenticated) {
                return this.fetchRepoDetailsViaRest(repos);
            }
            throw formatGitHubError(err, this.resolved);
        }
    }
    async fetchRepoDetailsViaRest(repos) {
        const out = {};
        // REST 兜底路径并行化：原来最多 8 次顺序请求，未认证时每个都占搜索配额。
        await Promise.all(repos.map(async (repo) => {
            const key = `${repo.owner}/${repo.name}`.toLowerCase();
            let readmeExcerpt = '';
            try {
                const res = await this.octokit.rest.repos.getReadme({
                    owner: repo.owner,
                    repo: repo.name,
                });
                if ('content' in res.data && typeof res.data.content === 'string') {
                    readmeExcerpt = Buffer.from(res.data.content, 'base64')
                        .toString('utf8')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 600);
                }
            }
            catch {
                readmeExcerpt = '';
            }
            out[key] = { readmeExcerpt, manifestSummary: '' };
        }));
        return out;
    }
}
/**
 * 把硬过滤条件下沉为 GitHub 搜索限定符（stars:/pushed:/archived:false），
 * 让服务端只返回本来就合格的仓库——per_page 名额不再浪费在必然被删的
 * 结果上，召回率和精度同时提升。注意：GitHub 对重复限定符取并集而非交集，
 * 所以 query 里已含某类限定符时跳过追加，避免语义被悄悄改宽。
 */
export function withServerSideQualifiers(query, options) {
    const qualifiers = [];
    if (!/\bstars\s*:/i.test(query)) {
        qualifiers.push(`stars:>=${options.minStars}`);
    }
    if (!/\bpushed\s*:/i.test(query)) {
        const cutoff = computeMaintenanceCutoff(options.now, options.maxAgeMonths);
        qualifiers.push(`pushed:>=${cutoff.toISOString().slice(0, 10)}`);
    }
    if (!/\barchived\s*:/i.test(query)) {
        qualifiers.push('archived:false');
    }
    return qualifiers.length > 0 ? `${query} ${qualifiers.join(' ')}` : query;
}
/** 详情拉取的进程内短缓存：agent 重试同一 query 时免重复打搜索 API。 */
const SEARCH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SEARCH_CACHE_MAX = 200;
const searchCache = new Map();
function cacheKey(query, perPage, minStars, maxAgeMonths) {
    return `${query}|${perPage}|${minStars}|${maxAgeMonths}`;
}
function cachedSearch(key) {
    const hit = searchCache.get(key);
    if (!hit)
        return undefined;
    if (hit.expiresAt < Date.now()) {
        searchCache.delete(key);
        return undefined;
    }
    return hit.items;
}
function storeSearch(key, items) {
    if (searchCache.size >= SEARCH_CACHE_MAX) {
        const oldest = searchCache.keys().next().value;
        if (oldest !== undefined)
            searchCache.delete(oldest);
    }
    searchCache.set(key, { items, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS });
}
/** Test hook: 清空搜索缓存。 */
export function clearGitHubSearchCache() {
    searchCache.clear();
}
/**
 * Executes Step 5 batch GitHub search, applies hard star/age/archived filtering,
 * fetches README/manifest details for surviving candidates, and computes allowAiSupplement.
 */
export async function searchAndFilterGitHub(options) {
    const queries = options.queries.map((q) => q.trim()).filter((q) => q.length > 0);
    if (queries.length === 0) {
        throw new Error('ERR_EMPTY_QUERIES: Provide at least one search query.');
    }
    const minStars = options.minStars ?? 100;
    const maxAgeMonths = options.maxAgeMonths ?? 6;
    const perQueryLimit = options.perQueryLimit ?? 10;
    const maxDetails = options.maxDetails ?? 8;
    const now = options.now ?? new Date();
    const backend = options.searchBackend ?? new OctokitSearchBackend(options.clientConfig);
    // 注入的测试 backend 不走缓存，保证调用次数断言确定。
    const cacheable = !options.searchBackend;
    // 各 query 并行请求：串行时 N 组检索词要 N×RTT，搜索 API 配额
    // （认证 30/min、未认证 10/min）足以支撑单零件的并发突发。
    const settled = await Promise.all(queries.map(async (query) => {
        const effective = withServerSideQualifiers(query, {
            minStars,
            maxAgeMonths,
            now,
        });
        const key = cacheKey(effective, perQueryLimit, minStars, maxAgeMonths);
        const hit = cacheable ? cachedSearch(key) : undefined;
        if (hit)
            return hit;
        const items = await backend.searchRepositories(effective, perQueryLimit);
        if (cacheable)
            storeSearch(key, items);
        return items;
    }));
    const rawResults = settled.flat();
    const { qualified, removedCount } = filterQualifiedRepos(rawResults, {
        minStars,
        maxAgeMonths,
        now,
    });
    const inspected = qualified.slice(0, maxDetails);
    const parsedOwners = inspected
        .map((repo) => {
        const [owner, name] = repo.fullName.split('/');
        return owner && name ? { owner, name } : null;
    })
        .filter((v) => v !== null);
    const detailsMap = parsedOwners.length > 0 ? await backend.fetchRepoDetails(parsedOwners) : {};
    const qualifiedRepos = inspected.map((repo) => {
        const details = detailsMap[repo.fullName.toLowerCase()];
        return {
            fullName: repo.fullName,
            htmlUrl: repo.htmlUrl,
            description: repo.description,
            stars: repo.stars,
            pushedAt: repo.pushedAt,
            archived: repo.archived,
            readmeExcerpt: details?.readmeExcerpt ?? '',
            manifestSummary: details?.manifestSummary ?? '',
        };
    });
    return {
        searchSessionId: randomBytes(6).toString('hex'),
        partId: options.partId,
        queries,
        executedAt: now.toISOString(),
        minStars,
        maxAgeMonths,
        rawCount: rawResults.length,
        removedCount,
        qualifiedRepos,
        allowAiSupplement: qualifiedRepos.length < 3,
    };
}
//# sourceMappingURL=search.js.map