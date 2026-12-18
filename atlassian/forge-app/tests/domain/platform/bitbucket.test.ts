/** WS6 (XP22 rank 2) three Bitbucket workspace-permission fixtures -> NormalisedGrant (source=UNKNOWN). FAKE fixtures; no platform support claimed. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { mapBitbucketPermissions } from '../../../src/domain/platform/adapters/bitbucket';
import { countByProvenance, validateGrant } from '../../../src/domain/platform';
import { WS, SENTINELS, UUIDS, RUUIDS, WORKSPACE_MEMBERSHIPS, WORKSPACE_REPOSITORIES, REPOSITORY_PERMISSIONS } from '../../support/platform/bitbucketFixtures.mts';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'bb-test-secret').update(m).digest('hex') };
const c = { workspace: WS, nowUtc: '2026-12-10T12:00:00.000Z', hmac };

describe('Bitbucket workspace-permission fixtures -> NormalisedGrant', () => {
  it('all three payload families map, validate, and are COMPLETE', () => {
    const a = mapBitbucketPermissions('WORKSPACE_MEMBERSHIPS', WORKSPACE_MEMBERSHIPS, c), b = mapBitbucketPermissions('WORKSPACE_REPOSITORIES', WORKSPACE_REPOSITORIES, c), r = mapBitbucketPermissions('REPOSITORY', REPOSITORY_PERMISSIONS, c);
    expect([a.grants.length, b.grants.length, r.grants.length]).toEqual([3, 3, 2]);
    for (const x of [a, b, r]) { expect(x.coverage).toBe('COMPLETE'); expect(x.skipped).toBe(0); for (const g of x.grants) expect(validateGrant(g).ok).toBe(true); }
    expect(a.grants.map((g) => g.effectiveLevel).sort()).toEqual(['collaborator', 'member', 'owner']);
    expect(a.grants.every((g) => g.resource.nativeKind === 'bitbucket.workspace')).toBe(true);
    expect(b.grants.filter((g) => g.resource.id === RUUIDS.R1).length).toBe(2);
  });
  it('provenance is UNKNOWN for every grant: effective-level payloads never claim DIRECT, GROUP or INHERITED', () => {
    for (const [k, p] of [['WORKSPACE_MEMBERSHIPS', WORKSPACE_MEMBERSHIPS], ['WORKSPACE_REPOSITORIES', WORKSPACE_REPOSITORIES], ['REPOSITORY', REPOSITORY_PERMISSIONS]] as const) {
      const r = mapBitbucketPermissions(k, p, c); expect(countByProvenance(r.grants)).toEqual({ DIRECT: 0, GROUP: 0, INHERITED: 0, UNKNOWN: r.grants.length });
    }
    // hostile: a payload that CLAIMS provenance fields must not change the result
    const lying = { values: [{ type: 'repository_permission', permission: 'read', source: 'direct', direct: true, via_group: false, user: { uuid: UUIDS.U1 }, repository: { uuid: RUUIDS.R1 } }] };
    expect(mapBitbucketPermissions('REPOSITORY', lying, c).grants[0].source).toBe('UNKNOWN');
  });
  it('same person maps to the same pseudonym across families; different workspace scope gives a different pseudonym; no direct identifier is stored', () => {
    const a = mapBitbucketPermissions('WORKSPACE_MEMBERSHIPS', WORKSPACE_MEMBERSHIPS, c), b = mapBitbucketPermissions('WORKSPACE_REPOSITORIES', WORKSPACE_REPOSITORIES, c);
    const ref = (xs: any[], i: string) => xs.find((g) => g.dataset && g.principal.actor.ref)?.principal.actor.ref;
    expect(a.grants.map((g) => g.principal.actor.ref)).toContain(b.grants.find((g) => g.effectiveLevel === 'admin')!.principal.actor.ref);
    const other = mapBitbucketPermissions('WORKSPACE_MEMBERSHIPS', WORKSPACE_MEMBERSHIPS, { ...c, workspace: 'other-ws' });
    expect(other.grants.map((g) => g.principal.actor.ref).some((x) => a.grants.map((g) => g.principal.actor.ref).includes(x))).toBe(false); void ref;
    const blob = JSON.stringify([a, b]); for (const s of SENTINELS) expect(blob.includes(s), s).toBe(false);
    for (const u of Object.values(UUIDS)) expect(blob.includes(u)).toBe(false);
    expect(a.grants.every((g) => g.principal.actor.kind === 'PSEUDONYM' && g.principal.platform === 'BITBUCKET_CLOUD')).toBe(true);
  });
  it('is deterministic and order-independent', () => {
    const rev = { ...WORKSPACE_REPOSITORIES, values: [...WORKSPACE_REPOSITORIES.values].reverse() };
    expect(mapBitbucketPermissions('WORKSPACE_REPOSITORIES', rev, c)).toEqual(mapBitbucketPermissions('WORKSPACE_REPOSITORIES', WORKSPACE_REPOSITORIES, c));
  });
  it('hostile: unknown levels, wrong-family levels, missing ids, non-objects and prototype keys are skipped and disclosed; coverage is never COMPLETE', () => {
    const bad = { values: [{ permission: 'superadmin', user: { uuid: UUIDS.U1 } }, { permission: 'admin', user: { uuid: UUIDS.U1 } }, { permission: 'owner', user: { uuid: UUIDS.U1 }, repository: { uuid: RUUIDS.R1 } }, { permission: 'read', user: {}, repository: { uuid: RUUIDS.R1 } }, { permission: 'read', user: { uuid: 'has space' }, repository: { uuid: RUUIDS.R1 } }, null, 'x', 5, { permission: 'read', user: { uuid: UUIDS.U1 }, repository: { uuid: RUUIDS.R1 } }] };
    const r = mapBitbucketPermissions('REPOSITORY', bad, c);
    expect(r.grants.length).toBe(1); expect(r.skipped).toBe(8); expect(r.coverage).toBe('PARTIAL'); expect(r.reasons).toContain('RECORDS_SKIPPED_MALFORMED');
    expect(mapBitbucketPermissions('WORKSPACE_MEMBERSHIPS', { values: [{ permission: 'admin', user: { uuid: UUIDS.U1 } }] }, c).grants).toEqual([]);   // repo level on a membership payload
    const proto = JSON.parse('{"__proto__":{"values":[{"permission":"read"}]},"values":null}');
    expect(mapBitbucketPermissions('REPOSITORY', proto, c).coverage).toBe('FAILED');
    for (const body of [null, undefined, 5, 'x', [], {}, { values: {} }]) expect(mapBitbucketPermissions('REPOSITORY', body, c)).toMatchObject({ grants: [], coverage: 'FAILED' });
    expect(() => mapBitbucketPermissions('NOPE' as any, {}, c)).toThrow('PAYLOAD_KIND_INVALID');
  });
  it('a payload with a next page is PARTIAL (more pages not fetched), never COMPLETE', () => {
    const r = mapBitbucketPermissions('WORKSPACE_REPOSITORIES', { ...WORKSPACE_REPOSITORIES, next: 'https://evil.invalid/2.0/x?page=2' }, c);
    expect(r.coverage).toBe('PARTIAL'); expect(r.reasons).toContain('MORE_PAGES_NOT_FETCHED'); expect(r.grants.every((g) => g.coverage === 'PARTIAL')).toBe(true); expect(JSON.stringify(r).includes('evil.invalid')).toBe(false);
  });
  it('record flood is capped and disclosed', () => {
    const many = { values: Array.from({ length: 10_050 }, (_, i) => ({ permission: 'read', user: { uuid: `u${i}` }, repository: { uuid: RUUIDS.R1 } })) };
    const r = mapBitbucketPermissions('REPOSITORY', many, c); expect(r.grants.length).toBe(10_000); expect(r.reasons).toContain('RECORD_LIMIT_REACHED'); expect(r.coverage).toBe('PARTIAL');
  });
});
