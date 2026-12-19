import { describe, expect, it } from 'vitest';
import {
  filterQualifiedRepos,
  searchAndFilterGitHub,
  withServerSideQualifiers,
  type GitHubSearchBackend,
  type RawRepoCandidate,
} from '../src/github/search.js';

describe('P3: GitHub batch search and strict hard filtering', () => {
  const now = new Date('2026-12-08T10:00:00.000Z');

  it('deletes repos with <100 stars, >6 months inactivity, or archived=true', () => {
    const raw: RawRepoCandidate[] = [
      {
        fullName: 'ok/high-star-recent',
        htmlUrl: 'https://github.com/ok/high-star-recent',
        description: 'Passes all filters',
        stars: 1200,
        pushedAt: '2026-11-20T00:00:00.000Z',
        archived: false,
      },
      {
        fullName: 'ok/exact-boundary',
        htmlUrl: 'https://github.com/ok/exact-boundary',
        description: 'Exactly 100 stars and 6 months ago',
        stars: 100,
        pushedAt: '2026-06-08T10:00:00.000Z',
        archived: false,
      },
      {
        fullName: 'bad/low-stars',
        htmlUrl: 'https://github.com/bad/low-stars',
        description: '99 stars should be removed',
        stars: 99,
        pushedAt: '2026-12-01T00:00:00.000Z',
        archived: false,
      },
      {
        fullName: 'bad/stale-repo',
        htmlUrl: 'https://github.com/bad/stale-repo',
        description: 'Last push > 6 months ago',
        stars: 5000,
        pushedAt: '2026-05-01T00:00:00.000Z',
        archived: false,
      },
      {
        fullName: 'bad/archived-repo',
        htmlUrl: 'https://github.com/bad/archived-repo',
        description: 'Archived repo',
        stars: 9000,
        pushedAt: '2026-12-05T00:00:00.000Z',
        archived: true,
      },
    ];

    const { qualified, removedCount } = filterQualifiedRepos(raw, {
      minStars: 100,
      maxAgeMonths: 6,
      now,
    });

    expect(removedCount).toBe(3);
    expect(qualified.map((r) => r.fullName)).toEqual([
      'ok/high-star-recent',
      'ok/exact-boundary',
    ]);
  });

  it('batches queries, fetches README/manifests, and enables AI supplement when < 3 repos survive', async () => {
    const fakeBackend: GitHubSearchBackend = {
      async searchRepositories(query) {
        if (query.includes('state machine')) {
          return [
            {
              fullName: 'statelyai/xstate',
              htmlUrl: 'https://github.com/statelyai/xstate',
              description: 'State machines',
              stars: 30600,
              pushedAt: '2026-12-01T00:00:00.000Z',
              archived: false,
            },
            {
              fullName: 'tiny/toy',
              htmlUrl: 'https://github.com/tiny/toy',
              description: 'Low star',
              stars: 12,
              pushedAt: '2026-12-01T00:00:00.000Z',
              archived: false,
            },
          ];
        }
        return [
          {
            fullName: 'statelyai/xstate', // duplicate across batch queries
            htmlUrl: 'https://github.com/statelyai/xstate',
            description: 'State machines',
            stars: 30600,
            pushedAt: '2026-12-01T00:00:00.000Z',
            archived: false,
          },
          {
            fullName: 'mastra-ai/mastra',
            htmlUrl: 'https://github.com/mastra-ai/mastra',
            description: 'AI workflows',
            stars: 30100,
            pushedAt: '2026-12-06T00:00:00.000Z',
            archived: false,
          },
        ];
      },
      async fetchRepoDetails() {
        return {
          'statelyai/xstate': {
            readmeExcerpt: 'Actor-based state machine library',
            manifestSummary: 'package.json(name=xstate)',
          },
          'mastra-ai/mastra': {
            readmeExcerpt: 'TypeScript agent framework',
            manifestSummary: 'package.json(name=mastra)',
          },
        };
      },
    };

    const record = await searchAndFilterGitHub({
      partId: 'P1',
      queries: ['typescript state machine', 'typescript agent workflow'],
      now,
      searchBackend: fakeBackend,
    });

    expect(record.rawCount).toBe(4);
    expect(record.removedCount).toBe(1);
    expect(record.qualifiedRepos).toHaveLength(2);
    expect(record.allowAiSupplement).toBe(true);
    expect(record.qualifiedRepos[0]!.readmeExcerpt).toContain('Actor-based');
  });

  it('appends server-side qualifiers and skips ones the query already declares', () => {
    const now = new Date('2026-12-08T10:00:00.000Z');
    const opts = { minStars: 100, maxAgeMonths: 6, now };

    const q1 = withServerSideQualifiers('typescript state machine', opts);
    expect(q1).toContain('stars:>=100');
    expect(q1).toContain('pushed:>=2026-06-08');
    expect(q1).toContain('archived:false');
    expect(q1.startsWith('typescript state machine')).toBe(true);

    // 已有同类限定符时不重复追加（GitHub 重复限定符是并集会放宽语义）。
    const q2 = withServerSideQualifiers('stars:>=500 pushed:>=2025-01-01 archived:true', opts);
    expect(q2).not.toContain('stars:>=100');
    expect(q2).not.toContain('pushed:>=2026-06-08');
    expect(q2).not.toContain('archived:false');
  });
});
