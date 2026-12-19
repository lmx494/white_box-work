import type { SearchSessionRecord } from '../core/types.js';
import { type GitHubClientConfig } from './client.js';
export interface RawRepoCandidate {
    fullName: string;
    htmlUrl: string;
    description: string;
    stars: number;
    pushedAt: string;
    archived: boolean;
    disabled?: boolean;
}
export interface SearchFilterOptions {
    partId: string;
    queries: string[];
    minStars?: number;
    maxAgeMonths?: number;
    perQueryLimit?: number;
    maxDetails?: number;
    now?: Date;
    clientConfig?: GitHubClientConfig;
    /** Optional injected search adapter for deterministic tests. */
    searchBackend?: GitHubSearchBackend;
}
export interface GitHubSearchBackend {
    searchRepositories(query: string, perPage: number): Promise<RawRepoCandidate[]>;
    fetchRepoDetails(repos: Array<{
        owner: string;
        name: string;
    }>): Promise<Record<string, {
        readmeExcerpt: string;
        manifestSummary: string;
    }>>;
}
/**
 * Computes the UTC cutoff timestamp `maxAgeMonths` prior to `referenceDate`.
 */
export declare function computeMaintenanceCutoff(referenceDate: Date, maxAgeMonths: number): Date;
/**
 * Hard filter: removes repositories that fail minStars, recent commit window, or non-archived status.
 * Non-matching repositories are deleted directly per workflow policy.
 */
export declare function filterQualifiedRepos(candidates: RawRepoCandidate[], options: {
    minStars: number;
    maxAgeMonths: number;
    now: Date;
}): {
    qualified: RawRepoCandidate[];
    removedCount: number;
};
/**
 * Default Octokit (REST Search + GraphQL Batch Details) backend.
 */
export declare class OctokitSearchBackend implements GitHubSearchBackend {
    private readonly resolved;
    private readonly octokit;
    constructor(config?: GitHubClientConfig);
    searchRepositories(query: string, perPage: number): Promise<RawRepoCandidate[]>;
    fetchRepoDetails(repos: Array<{
        owner: string;
        name: string;
    }>): Promise<Record<string, {
        readmeExcerpt: string;
        manifestSummary: string;
    }>>;
    private fetchRepoDetailsViaRest;
}
/**
 * 把硬过滤条件下沉为 GitHub 搜索限定符（stars:/pushed:/archived:false），
 * 让服务端只返回本来就合格的仓库——per_page 名额不再浪费在必然被删的
 * 结果上，召回率和精度同时提升。注意：GitHub 对重复限定符取并集而非交集，
 * 所以 query 里已含某类限定符时跳过追加，避免语义被悄悄改宽。
 */
export declare function withServerSideQualifiers(query: string, options: {
    minStars: number;
    maxAgeMonths: number;
    now: Date;
}): string;
/** Test hook: 清空搜索缓存。 */
export declare function clearGitHubSearchCache(): void;
/**
 * Executes Step 5 batch GitHub search, applies hard star/age/archived filtering,
 * fetches README/manifest details for surviving candidates, and computes allowAiSupplement.
 */
export declare function searchAndFilterGitHub(options: SearchFilterOptions): Promise<SearchSessionRecord>;
