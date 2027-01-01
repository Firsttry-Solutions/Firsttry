// @vitest-environment jsdom
// Build identity shown in the dashboard's technical details: the UI's own build (state.buildInfo, set by main.ts after mapping) wins, the backend's identity from the resolver response is the
// fallback, and when neither is there the page says so in words. This file renders the REAL dashboard (renderL0Dashboard) and reads the text it shows; the earlier version recomputed the
// expression inside the test, which proved nothing about the page, and expected a "NOT_AVAILABLE" text the page no longer shows (it shows "(Build identity not provided)").
import { describe, it, expect } from 'vitest';
import { mapL0SnapshotResponse, renderL0Dashboard } from '../../src/gadget-ui/src/l0_snapshot_mapper';

const BACKEND_SHA = '91884ff67c435497b5456501df540bd7f920c1a4', UI_SHA = 'aaaaaaa67c435497b5456501df540bd7f920c1a4';
const response = (extra: Record<string, unknown> = {}) => ({ data: { status: 'AVAILABLE', snapshotId: 'test-123', createdAtUtc: '2026-02-03T14:00:00Z', schemaVersion: 'L0', ...extra } });
const shown = (state: ReturnType<typeof mapL0SnapshotResponse>) => (renderL0Dashboard(state).textContent ?? '').replace(/\s+/g, ' ');

describe('Dashboard build identity (rendered page)', () => {
  it('shows the backend build SHA and time when the UI build info is missing', () => {
    const state = mapL0SnapshotResponse(response({ backend_git_sha: BACKEND_SHA, backend_build_time_utc: '2026-02-03T13:13:16Z', backend_app_version: '2.14.0' }));
    expect(state.backendBuildSha).toBe(BACKEND_SHA); expect(state.backendBuildTimeUtc).toBe('2026-02-03T13:13:16Z');
    const text = shown(state);
    expect(text).toContain(BACKEND_SHA); expect(text).toContain('2026-02-03T13:13:16Z'); expect(text).not.toContain('Build identity not provided');
  });
  it('prefers the UI build info (set after mapping, as main.ts does) over the backend identity', () => {
    const state = mapL0SnapshotResponse(response({ backend_git_sha: BACKEND_SHA, backend_build_time_utc: '2026-02-03T13:13:16Z' }));
    state.buildInfo = { buildSha: UI_SHA, buildTimeUtc: '2026-01-01T00:00:00Z' } as typeof state.buildInfo;
    const text = shown(state);
    expect(text).toContain(UI_SHA); expect(text).toContain('2026-01-01T00:00:00Z'); expect(text).not.toContain(BACKEND_SHA);
  });
  it('ignores a buildInfo object inside the response (only the UI itself sets state.buildInfo)', () => {
    const state = mapL0SnapshotResponse(response({ buildInfo: { buildSha: UI_SHA, buildTimeUtc: '2026-01-01T00:00:00Z' }, backend_git_sha: BACKEND_SHA }));
    expect(state.buildInfo).toBeUndefined(); expect(shown(state)).toContain(BACKEND_SHA); expect(shown(state)).not.toContain(UI_SHA);
  });
  it('says in words that the build identity was not provided when neither source has it, also for null/undefined backend fields', () => {
    for (const extra of [{}, { backend_git_sha: undefined, backend_build_time_utc: null }]) {
      const text = shown(mapL0SnapshotResponse(response(extra)));
      expect(text).toContain('(Build identity not provided)'); expect(text).toContain('(Build time not provided)');
    }
  });
  it('keeps the backend app version in the state', () => {
    expect(mapL0SnapshotResponse(response({ backend_git_sha: BACKEND_SHA, backend_build_time_utc: '2026-02-03T13:13:16Z', backend_app_version: '2.15.0' })).backendAppVersion).toBe('2.15.0');
  });
});
