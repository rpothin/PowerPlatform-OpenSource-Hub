import { getMomentumPresentation } from '../../src/utils/momentumPresentation';
import type { MomentumResult } from '../../src/utils/statsUtils';

const momentum: MomentumResult = {
  delta: 42, matchedCount: 2, addedCount: 1, removedCount: 3,
  snapshotTakenAt: '2026-04-28T00:00:00.7860227Z',
};
const now = new Date('2026-04-29T00:00:00Z');

it('shows matched growth, date, and membership changes for a fresh snapshot', () => {
  expect(getMomentumPresentation(momentum, now)).toEqual({
    value: '+42',
    label: 'Stars+Watchers Change in Shared Repositories',
    detail: 'Snapshot: Apr 28, 2026 UTC · 1 added · 3 removed',
  });
});

it('does not present a stale snapshot as current', () => {
  expect(getMomentumPresentation(momentum, new Date('2026-05-07T00:00:01Z')))
    .toEqual({ value: 'Unavailable', label: 'Snapshot is stale', detail: 'Snapshot: Apr 28, 2026 UTC · older than 8 days' });
});

it('handles missing timestamps, no shared repos, and the pre-hydration state', () => {
  expect(getMomentumPresentation({ ...momentum, snapshotTakenAt: null }, now)).toBeNull();
  expect(getMomentumPresentation({ ...momentum, snapshotTakenAt: null }, null)).toBeNull();
  expect(getMomentumPresentation({ ...momentum, matchedCount: 0 }, now)?.value).toBe('No shared repos');
  expect(getMomentumPresentation(momentum, null)?.value).toBe('Unavailable');
});
