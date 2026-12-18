/**
 * C4 isolated privacy contract (R77, owner directive B): domain-level validators and refusal rules for a member pre-image, default OFF. No storage, no Jira adapter, no real or realistic person identifier anywhere in this file:
 * the only member references used are synthetic keyed-pseudonym shapes (`ap1_` + 16 hex) and the refusal cases use obviously synthetic strings.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { RETENTION_POLICY } from '../../../../src/domain/enterprise/retention';
import {
  C4_MAX_MEMBERS_PER_PREIMAGE, C4_PREIMAGE_FLAG, C4_PREIMAGE_MAX_RETENTION_DAYS, C4_PREIMAGE_RETENTION_CEILING_DAYS, C4_PRIVACY_CONTRACT, c4PreimageEnabled, erasePseudonymFromPreimage, validateMemberPreimage,
  type MemberPreimage,
} from '../../../../src/domain/enterprise/writes/groupMemberPreimage';

const NOW = Date.parse('2026-12-10T10:00:00Z'); const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const ON = { [C4_PREIMAGE_FLAG]: 'true' };
const ref = (n: number) => `ap1_${n.toString(16).padStart(16, '0')}`;
const good = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schema: 'ft.c4MemberPreimage@1', scope: scopeDigestOf('tenant-A'), changeId: `wc_${'1'.repeat(32)}`, groupRef: `grp_${'2'.repeat(32)}`, tier: 'KEYED_REFERENCE', memberCount: 3, memberRefs: [ref(1), ref(2), ref(3)], erasedCount: 0,
  capturedAtUtc: iso(NOW), expiresAtUtc: iso(NOW + 14 * DAY), ...over,
});
const check = (raw: unknown, env: Record<string, string | undefined> = ON, tenantId = 'tenant-A', nowMs = NOW) => validateMemberPreimage(raw, { env, tenantId, nowMs });

describe('C4 member pre-image contract: default OFF, no person identifier accepted, no storage', () => {
  it('the flag is OFF unless exactly "true": absent, empty, TRUE, 1, yes all refuse, and a refusal is the first thing evaluated (nothing else is inspected)', () => {
    for (const env of [{}, { [C4_PREIMAGE_FLAG]: '' }, { [C4_PREIMAGE_FLAG]: 'TRUE' }, { [C4_PREIMAGE_FLAG]: '1' }, { [C4_PREIMAGE_FLAG]: 'yes' }]) { expect(c4PreimageEnabled(env)).toBe(false); expect(check(good(), env)).toMatchObject({ ok: false, code: 'C4_PREIMAGE_DISABLED' }); expect(check('not even a record', env)).toMatchObject({ code: 'C4_PREIMAGE_DISABLED' }); }
    expect(c4PreimageEnabled(ON)).toBe(true); expect(check(good()).ok).toBe(true);
  });
  it('a COUNT_ONLY pre-image (no per-person data at all) and a KEYED_REFERENCE pre-image (opaque one-way pseudonyms) are the only shapes accepted', () => {
    expect(check(good({ tier: 'COUNT_ONLY', memberRefs: null })).ok).toBe(true);
    expect(check(good({ tier: 'COUNT_ONLY', memberRefs: [ref(1), ref(2), ref(3)] }))).toMatchObject({ code: 'PREIMAGE_MALFORMED', detail: 'COUNT_ONLY_CARRIES_REFERENCES' });
    const v = check(good()); expect(v.ok && v.value.memberRefs).toEqual([ref(1), ref(2), ref(3)]);
  });
  it('NEGATIVE CONTROL the restorable-identifier tier (actual account ids, needed for an automated re-add) is refused unconditionally; so is any unknown tier', () => {
    expect(check(good({ tier: 'RESTORABLE_IDENTIFIER' }))).toMatchObject({ ok: false, code: 'TIER_NOT_AUTHORISED', detail: 'RESTORABLE_IDENTIFIER' });
    for (const t of ['restorable_identifier', 'FULL', '', null, 7]) expect(check(good({ tier: t }))).toMatchObject({ ok: false });
    expect(C4_PRIVACY_CONTRACT.unauthorisedTiers).toEqual(['RESTORABLE_IDENTIFIER']); expect(C4_PRIVACY_CONTRACT.reversibleByAutomation).toBe(false);
  });
  it('NEGATIVE CONTROL person data in ANY position is refused and never echoed: e-mail shapes, account-id shapes (both forms), person-named keys, nested values, member references that are not pseudonyms', () => {
    const synthetic = ['someone@example.invalid', 'a.b+c@sub.example.invalid', '557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', '0123456789abcdef01234567'];
    for (const s of synthetic) {
      for (const where of ['memberRefs', 'groupRef', 'changeId', 'schema']) { const r = check(good({ [where]: where === 'memberRefs' ? [s] : s })); expect(r).toMatchObject({ ok: false, code: 'PERSON_IDENTIFIER_REFUSED' }); expect(JSON.stringify(r)).not.toContain(s); }
      expect(check(good({ extra: { deep: [s] } }))).toMatchObject({ code: 'PERSON_IDENTIFIER_REFUSED' });
    }
    for (const k of ['accountId', 'emailAddress', 'displayName', 'name', 'username', 'userKey', 'members', 'user', 'phone', 'avatarUrl']) expect(check(good({ [k]: 'x' }))).toMatchObject({ code: 'PERSON_IDENTIFIER_REFUSED' });
    for (const bad of ['Jane Doe', 'jane', ref(1).toUpperCase(), 'ap1_short']) expect(check(good({ memberRefs: [bad, ref(2), ref(3)] })).ok).toBe(false);   // a real-looking name is not a pseudonym: refused as malformed
  });
  it('malformed, cross-tenant, retention, count and expiry rules', () => {
    for (const bad of [null, undefined, [], 'x', 3]) expect(check(bad)).toMatchObject({ ok: false, code: 'PREIMAGE_MALFORMED' });
    for (const f of [(o: any) => { delete o.erasedCount; }, (o: any) => { o.schema = 'v2'; }, (o: any) => { o.groupRef = 'Engineering'; }, (o: any) => { o.changeId = 'x'; }, (o: any) => { o.capturedAtUtc = '2026-12-10'; }, (o: any) => { o.expiresAtUtc = o.capturedAtUtc; }, (o: any) => { o.memberCount = -1; }, (o: any) => { o.memberRefs = [ref(1), ref(1), ref(3)]; }]) { const o = good() as any; f(o); expect(check(o)).toMatchObject({ ok: false, code: 'PREIMAGE_MALFORMED' }); }
    expect(check(good(), ON, 'tenant-B')).toMatchObject({ code: 'PREIMAGE_CROSS_TENANT' });
    expect(check(good({ expiresAtUtc: iso(NOW + C4_PREIMAGE_MAX_RETENTION_DAYS * DAY) })).ok).toBe(true);
    expect(check(good({ expiresAtUtc: iso(NOW + C4_PREIMAGE_MAX_RETENTION_DAYS * DAY + 1000) }))).toMatchObject({ code: 'RETENTION_EXCEEDED' });
    expect(check(good({ expiresAtUtc: iso(NOW + 365 * DAY) }))).toMatchObject({ code: 'RETENTION_EXCEEDED' });
    expect(check(good(), ON, 'tenant-A', NOW + 14 * DAY)).toMatchObject({ code: 'PREIMAGE_EXPIRED' });
    expect(check(good({ capturedAtUtc: iso(NOW + 3_600_000), expiresAtUtc: iso(NOW + 4 * 3_600_000) }))).toMatchObject({ detail: 'CAPTURED_IN_FUTURE' });
    expect(check(good({ memberCount: 2 }))).toMatchObject({ code: 'MEMBER_COUNT_MISMATCH' }); expect(check(good({ erasedCount: 1 }))).toMatchObject({ code: 'MEMBER_COUNT_MISMATCH' });
    const many = Array.from({ length: C4_MAX_MEMBERS_PER_PREIMAGE + 1 }, (_v, i) => ref(i + 1)); expect(check(good({ memberCount: many.length, memberRefs: many }))).toMatchObject({ code: 'TOO_MANY_MEMBERS' });
    const max = many.slice(0, C4_MAX_MEMBERS_PER_PREIMAGE); expect(check(good({ memberCount: max.length, memberRefs: max })).ok).toBe(true);
  });
  it('retention is bounded by the existing retention classes: the pre-image window is at most 30 days and never beyond the governance-record class that already bounds every pseudonym', () => {
    expect(C4_PREIMAGE_MAX_RETENTION_DAYS).toBeLessThanOrEqual(C4_PREIMAGE_RETENTION_CEILING_DAYS); expect(C4_PREIMAGE_RETENTION_CEILING_DAYS).toBe(RETENTION_POLICY.GOVERNANCE_RECORDS.maxDays);
    expect(RETENTION_POLICY.GOVERNANCE_RECORDS.extendsPersonalDataRetention).toBe(false); expect(RETENTION_POLICY.ACTOR_REFERENCES.extendsPersonalDataRetention).toBe(false);
  });
  it('erasure of one person: the pseudonym is removed, the count kept, the erasure counted; unknown pseudonyms and COUNT_ONLY records are untouched; the result still validates', () => {
    const p = (check(good()) as { value: MemberPreimage }).value; const e = erasePseudonymFromPreimage(p, ref(2));
    expect(e.erased).toBe(true); expect(e.record.memberRefs).toEqual([ref(1), ref(3)]); expect(e.record.memberCount).toBe(3); expect(e.record.erasedCount).toBe(1); expect(check(e.record).ok).toBe(true);
    expect(erasePseudonymFromPreimage(e.record, ref(2)).erased).toBe(false); expect(erasePseudonymFromPreimage(p, ref(9)).erased).toBe(false);
    const c = (check(good({ tier: 'COUNT_ONLY', memberRefs: null })) as { value: MemberPreimage }).value; expect(erasePseudonymFromPreimage(c, ref(1))).toEqual({ record: c, erased: false });
    expect(p.memberRefs).toEqual([ref(1), ref(2), ref(3)]);   // the input was not mutated
  });
  it('the contract states what it is: nothing stored, no identifier collected, separate authorisation named for everything beyond it', () => {
    expect(C4_PRIVACY_CONTRACT).toMatchObject({ defaultState: 'OFF', stores: 'NOTHING', personIdentifiersCollected: false, authorisedTiers: ['COUNT_ONLY', 'KEYED_REFERENCE'] });
    expect(C4_PRIVACY_CONTRACT.requiresSeparateAuthorisationFor).toEqual(expect.arrayContaining(['RESTORABLE_IDENTIFIER tier', 'any Jira adapter', 'deletion-registry entry']));
  });
});

describe('C4 isolation: no storage, no Jira adapter, no reachability, no scope', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const root = join(__dirname, '../../../../');
  it('the module imports only pure domain primitives (no @forge, no storage, no fetch, no port, no clock); nothing in src/ outside the writes folder references it; there is no C4 write port or variant', () => {
    const src = readFileSync(join(root, 'src/domain/enterprise/writes/groupMemberPreimage.ts'), 'utf8');
    for (const imp of [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1])) expect(['../actorRef', '../auditEvent', '../canonical', '../retention', '../../../shared/writeAdapter']).toContain(imp);
    expect(src).not.toMatch(/@forge|kvs|storage\.|fetch\(|requestJira|Date\.now|new Date\(|Math\.random|crypto/);
    const offenders = walk(join(root, 'src')).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.includes('/domain/enterprise/writes/') && /groupMemberPreimage/.test(readFileSync(p, 'utf8'))); expect(offenders).toEqual([]);
    expect(readdirSync(join(root, 'src/domain/enterprise/writes')).filter((f) => /group/i.test(f)).sort()).toEqual(['groupMemberPreimage.ts', 'groupMemberRestorableTier.ts']);   // the second is the design-only, refused RESTORABLE-IDENTIFIER tier (c4RestorableTier.r77.test.ts)
  });
  it('the manifest keeps exactly its three scopes (no group scope), and no manifest or variant mentions the C4 flag', () => {
    const manifest = readFileSync(join(root, 'manifest.yml'), 'utf8'); const scopes = manifest.slice(manifest.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim());
    expect(scopes).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']); expect(manifest).not.toMatch(/group:jira|ENTERPRISE_C4/);
  });
});
