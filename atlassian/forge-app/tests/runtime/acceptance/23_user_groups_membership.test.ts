/**
 * R68 (C): group membership through the CURRENT scope route (GET /rest/api/3/user/groups?accountId=, read:jira-user, one call per account) as an alternative to GET /group/member
 * (manage:jira-configuration or granular read:group, read:user, read:avatar). Harness only: completeness against ground truth on a small site, and calls, points and hours per size class
 * (points per call = 1 + 2 x groups returned, the same model the quota governor uses; hourly allowance 3,000 points is an ASSUMPTION, 65,000 the documented default pool, tier unverified).
 * Artifact: tests/support/scale/results/user_groups_capacity.json (rewritten with FT_WRITE_CAPACITY=1).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec, generateTenant, SIZE_CLASSES } from '../../support/scale/index.mts';

const ARTIFACT = join(__dirname, '../../support/scale/results/user_groups_capacity.json');
const classRow = (cls: 'small' | 'medium' | 'large' | 'xl') => {
  const t = generateTenant(cls); const accounts = t.accounts; const points = accounts.reduce((s, a) => s + 1 + 2 * a.groupIdx.length, 0);
  return { users: SIZE_CLASSES[cls].users, calls: accounts.length, points, hoursAt3000: Math.round((points / 3000) * 10) / 10, hoursAt65000: Math.round((points / 65000) * 100) / 100, meanGroupsPerUser: Math.round((accounts.reduce((s, a) => s + a.groupIdx.length, 0) / accounts.length) * 10) / 10 };
};

describe('group membership through user/groups (current scope)', () => {
  it('rebuilds per-group member counts that equal the ground truth when every account is enumerated, with no account identifier kept', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ug', users: 60, projects: 6, groups: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
    const t = (a.rt.world as any).tenant; const counts = new Map<string, number>(); let calls = 0; const before = a.rt.world.meter.jira.points;
    for (const acc of t.accounts) {
      const r: any = await a.rt.world.jira.asApp().requestJira(`/rest/api/3/user/groups?accountId=${acc.accountId}`); calls++;
      expect(r.status).toBe(200); for (const g of await r.json()) counts.set(g.name, (counts.get(g.name) ?? 0) + 1);   // counted in memory; the identifier is dropped at once
    }
    const truth = new Map<string, number>(); for (const acc of t.accounts) for (const g of acc.groupIdx) truth.set(t.groups[g], (truth.get(t.groups[g]) ?? 0) + 1);
    expect([...counts.entries()].sort()).toEqual([...truth.entries()].sort());
    expect(calls).toBe(t.accounts.length); expect(a.rt.world.meter.jira.points - before).toBeGreaterThanOrEqual(calls);
    expect(JSON.stringify([...counts])).not.toMatch(/[0-9a-f]{24}/);   // no account id in what is kept
  }, 120000);
  it('measures calls, points and hours per class; matches the committed artifact', () => {
    const fresh = Object.fromEntries((['small', 'medium', 'large', 'xl'] as const).map((c) => [c, classRow(c)]));
    const out = { evidenceClass: 'MEASURED_IN_HARNESS', note: 'one GET /user/groups per account; points = 1 + 2 x groups returned; hours at an ASSUMED 3,000 points/h and at the documented 65,000 points/h default pool (tier unverified); no hosted measurement', classes: fresh };
    if (process.env.FT_WRITE_CAPACITY === '1' || !existsSync(ARTIFACT)) writeFileSync(ARTIFACT, JSON.stringify(out, null, 1) + '\n');
    expect(JSON.parse(readFileSync(ARTIFACT, 'utf8'))).toEqual(out);
    expect(fresh.xl.calls).toBe(50_000); expect(fresh.large.calls).toBe(10_000);
  });
});
