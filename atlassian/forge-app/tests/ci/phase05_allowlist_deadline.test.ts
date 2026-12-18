import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const run = (today: string) => spawnSync('bash', ['tools/audit/v3_1/lib/validate_phase05_allowlist.sh'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PHASE05_ALLOWLIST_TODAY_UTC: today } });

describe('F100 Phase 05 allowlist review deadline (fails closed after the calendar date)', () => {
  it('passes before the deadline', () => { expect(run('2026-12-17').status).toBe(0); });
  it('passes on the deadline day and fails the day after, naming the deadline', () => {
    expect(run('2027-03-31').status).toBe(0);
    const r = run('2027-04-01'); expect(r.status).toBe(1); expect(r.stderr).toContain('review deadline 2027-03-31 has passed');
  });
});
