import { getSnapshotStatus, parseSnapshotTimestamp, type MomentumResult } from './statsUtils';

const numberFormatter = new Intl.NumberFormat('en-US');
const dateFormatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

export function getMomentumPresentation(momentum: MomentumResult, now: Date | null):
  { value: string; label: string; detail: string } | null {
  const timestamp = parseSnapshotTimestamp(momentum.snapshotTakenAt);
  if (timestamp === null) return null;
  if (!now) {
    return { value: 'Unavailable', label: 'Snapshot freshness', detail: 'Enable JavaScript to check freshness' };
  }
  const status = getSnapshotStatus(momentum.snapshotTakenAt, now);
  if (status === 'unavailable') return null;
  const date = dateFormatter.format(new Date(timestamp));
  if (status === 'stale') {
    return { value: 'Unavailable', label: 'Snapshot is stale', detail: `Snapshot: ${date} UTC · older than 8 days` };
  }
  return {
    value: momentum.matchedCount > 0
      ? `${momentum.delta >= 0 ? '+' : ''}${numberFormatter.format(momentum.delta)}`
      : 'No shared repos',
    label: 'Stars+Watchers Change in Shared Repositories',
    detail: `Snapshot: ${date} UTC · ${numberFormatter.format(momentum.addedCount)} added · ${numberFormatter.format(momentum.removedCount)} removed`,
  };
}
