/** OPS-LICENCE-SEATS VARIANT (R77): the granular read:application-role:jira scope is prepared ONLY in an isolated, default-OFF, non-production capability. Synthetic answers only; nothing hosted. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readApplicationRoleSeats, licenceSeatsEnabled, LICENCE_SEATS_FLAG, REQUIRED_SCOPE } from '../../variants/ops-licence-seats/applicationRoleSeats';

const APP = join(__dirname, '../..');
const ok = (v: unknown) => async () => ({ status: 'OK', value: v }) as never;
const role = (o: object) => ({ key: 'jira-software', numberOfSeats: 100, remainingSeats: 40, userCount: 60, hasUnlimitedSeats: false, ...o });
const scopes = (t: string) => { const m = t.match(/permissions:\s*\n\s*scopes:\n((?:\s+- [^\n]+\n)+)/); return m![1].split('\n').map((l) => l.trim().replace(/^- /, '')).filter(Boolean); };

describe('flag and manifest isolation', () => {
  it('default OFF and exact', () => { expect(LICENCE_SEATS_FLAG).toBe('ENTERPRISE_LICENCE_SEATS'); for (const v of [undefined, '', 'false', 'TRUE', '1', 'true ']) expect(licenceSeatsEnabled({ [LICENCE_SEATS_FLAG]: v })).toBe(false); expect(licenceSeatsEnabled({ [LICENCE_SEATS_FLAG]: 'true' })).toBe(true); });
  it('the shipped manifest is untouched; the variant adds exactly read:application-role:jira and never manage:jira-configuration', () => {
    const shipped = readFileSync(join(APP, 'manifest.yml'), 'utf8'); const v = readFileSync(join(APP, 'variants/ops-licence-seats/manifest.ops-licence-seats.variant.yml'), 'utf8');
    expect(scopes(shipped)).not.toContain(REQUIRED_SCOPE); expect(scopes(v).filter((s) => !scopes(shipped).includes(s))).toEqual([REQUIRED_SCOPE]); expect(scopes(shipped).filter((s) => !scopes(v).includes(s))).toEqual([]);
    expect(v).not.toMatch(/^\s*- manage:jira-configuration/m); expect(shipped).not.toMatch(/^\s*- manage:jira-configuration/m);
    for (const f of ['src/infra/enterprise/deps.ts', 'src/resolvers/enterprise/modules.ts', 'src/resolvers/enterprise/registry.ts']) expect(readFileSync(join(APP, f), 'utf8'), f).not.toMatch(/ENTERPRISE_LICENCE_SEATS|applicationRoleSeats/);
  });
});
describe('readApplicationRoleSeats', () => {
  it('states reported seats, separates what is not measured, claims no saving', async () => {
    const r = await readApplicationRoleSeats(ok([role({}), role({ key: 'jira-core', numberOfSeats: 10, userCount: 3, remainingSeats: 7 })]));
    expect(r.status).toBe('READ'); expect(r.roles.map((x) => x.key)).toEqual(['jira-core', 'jira-software']); expect(r.roles[1]).toEqual({ key: 'jira-software', reportedSeats: 100, consumedSeats: 60, remainingSeats: 40, seatsConsistent: true });
    expect([r.accountActivity, r.billableUsers, r.contractualExpenditure, r.realisedSavings]).toEqual(['NOT_MEASURED', 'NOT_MEASURED', 'NOT_MEASURED', 'NOT_MEASURED']); expect(r.statement).toMatch(/not billable users/);
  });
  it('unlimited seats are not a number; an inconsistent figure is flagged, not corrected', async () => {
    const r = await readApplicationRoleSeats(ok([role({ hasUnlimitedSeats: true }), role({ key: 'b', remainingSeats: 5 })]));
    expect(r.roles.find((x) => x.key === 'jira-software')).toMatchObject({ reportedSeats: 'UNLIMITED', remainingSeats: 'UNLIMITED' }); expect(r.roles.find((x) => x.key === 'b')!.seatsConsistent).toBe(false);
  });
  it('unknown, never zero: missing or malformed numbers', async () => {
    const r = await readApplicationRoleSeats(ok([role({ numberOfSeats: undefined, userCount: -1, remainingSeats: '3' })])); expect(r.roles[0]).toMatchObject({ reportedSeats: 'UNKNOWN', consumedSeats: 'UNKNOWN', remainingSeats: 'UNKNOWN', seatsConsistent: 'UNKNOWN' });
  });
  it.each([['not an array', { a: 1 }], ['duplicate key', [role({}), role({})]], ['bad key', [role({ key: '../x' })]], ['too many roles', Array.from({ length: 51 }, (_, i) => role({ key: `r${i}` }))]])('%s -> UNKNOWN', async (_n, v) => { const r = await readApplicationRoleSeats(ok(v)); expect(r).toMatchObject({ status: 'UNKNOWN', roles: [] }); });
  it('a missing scope or a failed read is UNKNOWN with a reason, never an empty success', async () => {
    expect(await readApplicationRoleSeats(async () => ({ status: 'FORBIDDEN' }) as never)).toMatchObject({ status: 'UNKNOWN', reason: 'SCOPE_OR_PERMISSION_MISSING' });
    expect(await readApplicationRoleSeats(async () => ({ status: 'ERROR', transient: true }) as never)).toMatchObject({ status: 'UNKNOWN', reason: 'READ_FAILED' });
  });
  it('reads exactly one allow-listed path', async () => { const seen: string[] = []; await readApplicationRoleSeats(async (p) => { seen.push(p); return { status: 'OK', value: [] } as never; }); expect(seen).toEqual(['/rest/api/3/applicationrole']); });
});
