import type { Repository } from '../types/repository';

export interface SnapshotEntry {
  fullName: string;
  popularityScore: number;
}

export interface SnapshotMetadata {
  _snapshotTakenAt: string | null;
}

export interface ContributionOpportunities {
  issueCount: number;
  repoCount: number;
}

export interface MomentumResult {
  delta: number;
  matchedCount: number;
  addedCount: number;
  removedCount: number;
  snapshotTakenAt: string | null;
}

const MAX_SNAPSHOT_AGE_MS = 8 * 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export function parseSnapshotTimestamp(value: string | null): number | null {
  if (!value || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const timestamp = Date.parse(value.replace(/(\.\d{3})\d+/, '$1').replace(/z$/, 'Z'));
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function getSnapshotStatus(snapshotTakenAt: string | null, now: Date): 'fresh' | 'stale' | 'unavailable' {
  const timestamp = parseSnapshotTimestamp(snapshotTakenAt);
  const nowTime = now.getTime();
  if (timestamp === null || !Number.isFinite(nowTime) || timestamp > nowTime + FUTURE_TOLERANCE_MS) {
    return 'unavailable';
  }
  return nowTime - timestamp > MAX_SNAPSHOT_AGE_MS ? 'stale' : 'fresh';
}

export function computeTotalRepos(data: Repository[]): number {
  return data.length;
}

export function computeActiveRepos(data: Repository[], referenceDate: Date): number {
  const cutoff = new Date(referenceDate);
  cutoff.setDate(cutoff.getDate() - 30);
  return data.filter(repo => new Date(repo.updatedAt) > cutoff).length;
}

export function computeContributionOpportunities(data: Repository[]): ContributionOpportunities {
  const reposWithIssues = data.filter(r => r.openedToContributionsIssues > 0);
  return {
    issueCount: reposWithIssues.reduce((sum, r) => sum + r.openedToContributionsIssues, 0),
    repoCount: reposWithIssues.length,
  };
}

export function computeTotalStars(data: Repository[]): number {
  return data.reduce((sum, r) => sum + r.stargazerCount, 0);
}

export function computeMomentum(
  data: Repository[],
  snapshot: SnapshotEntry[],
  metadata: SnapshotMetadata | null,
): MomentumResult {
  const snapshotMap = new Map(snapshot.map(s => [s.fullName, s.popularityScore]));
  const currentNames = new Set(data.map(r => r.fullName));
  let delta = 0;
  let matchedCount = 0;
  for (const repo of data) {
    const base = snapshotMap.get(repo.fullName);
    if (base !== undefined) {
      delta += repo.popularityScore - base;
      matchedCount++;
    }
  }
  return {
    delta,
    matchedCount,
    addedCount: data.length - matchedCount,
    removedCount: snapshot.filter(s => !currentNames.has(s.fullName)).length,
    snapshotTakenAt: metadata?._snapshotTakenAt ?? null,
  };
}
