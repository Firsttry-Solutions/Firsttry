/**
 * R77 golden equivalence: the neutral contracts, fed from the EXISTING synthetic Jira tenant (scale harness), reproduce the access flags and findings the existing
 * evidence document builder derives. Read-only mapping; the existing pipeline is not modified. SIMULATED data only.
 */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { generateTenant } from '../../support/scale/index.mts';
import { coverageObject, syntheticSnapshot } from '../../support/reporting/fixtures.mts';
import { derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { resourceIdentityOf } from '../../../src/domain/enterprise/resourceIdentity';
import { mapJiraToContracts, JIRA_CAPABILITIES, type JiraMappingInput } from '../../../src/domain/platform/adapters/jira';
import { summariseAccess, verifyEvidenceRecord, validatePermissionFact, makeResourceRef } from '../../../src/domain/platform';

const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'golden-test-secret').update(m).digest('hex') };
const T = '2026-12-05T09:00:00.000Z';

function inputOf(t: ReturnType<typeof generateTenant>): JiraMappingInput {
  const visible = t.visibleProjects('app');
  return {
    scope: 'site-synthetic', observedAtUtc: T, hmac,
    accounts: t.accounts, projects: visible, schemes: t.schemes as any, roles: t.roles,
    schemeOfProject: Object.fromEntries(visible.map(p => [p.id, t.schemeOfProject(p).id])),
    coverageByDataset: { accounts: 'COMPLETE', projects: 'COMPLETE', projectSchemeMapping: 'COMPLETE', projectRoles: 'COMPLETE', permissionSchemes: 'COMPLETE' },
  };
}

describe('Jira adapter: golden equivalence with the existing pipeline', () => {
  const t = generateTenant('small');
  const res = mapJiraToContracts(inputOf(t));
  const snap = syntheticSnapshot(t, coverageObject());

  it('per-project BROWSE and ADMINISTER flags equal the flags in the existing evidence snapshot', () => {
    const byKey = new Map(res.resources.filter(r => r.nativeKind === 'jira.project').map(r => [r.label, r]));
    expect(snap.accessGrants.projects.length).toBeGreaterThan(0);
    for (const p of snap.accessGrants.projects) {
      const ref = [...res.resources].find(r => r.nativeKind === 'jira.project' && r.id === t.projectByKey(p.key)!.id)!;
      expect(ref, p.key).toBeTruthy();
      for (const [perm, old] of [['BROWSE_PROJECTS', p.browse], ['ADMINISTER_PROJECTS', p.administer]] as const) {
        const n = summariseAccess(res.facts, ref, perm);
        expect({ anyone: n.anyone, anyLoggedIn: n.anyAuthenticated, groups: n.groups, roles: [...n.roles].sort(), direct: n.directPrincipals })
          .toEqual({ anyone: old.anyone, anyLoggedIn: old.anyLoggedIn, groups: Array.from(new Set(old.groups.map((g: any) => g.name))).sort(), roles: [...old.roles].sort(), direct: old.directUserGrants });
      }
    }
    void byKey;
  });

  it('planted PUBLIC_PROJECT_ACCESS and ANY_LOGGED_IN_BROWSE projects (ground truth of the harness) are the ones the neutral summary flags', () => {
    const publicIds = new Set(res.resources.filter(r => r.nativeKind === 'jira.project' && summariseAccess(res.facts, r, 'BROWSE_PROJECTS').anyone).map(r => r.id));
    const expectPublic = new Set(t.expected.findings.PUBLIC_PROJECT_ACCESS.map(k => t.projectByKey(k)!.id));
    for (const id of expectPublic) expect(publicIds.has(id as string)).toBe(true);
    const anyLogged = new Set(res.resources.filter(r => r.nativeKind === 'jira.project' && summariseAccess(res.facts, r, 'BROWSE_PROJECTS').anyAuthenticated).map(r => r.id));
    for (const k of t.expected.findings.ANY_LOGGED_IN_BROWSE) expect(anyLogged.has(t.projectByKey(k)!.id)).toBe(true);
  });

  it('actors: the original platform keeps the EXISTING pseudonym byte for byte; no account id appears anywhere in the output', () => {
    const a = t.accounts[0];
    expect(res.principals[0].actor.actor).toEqual(derivePseudonym(a.accountId, hmac));
    expect(res.principals[0].actor.platform).toBe('JIRA_CLOUD');
    const blob = JSON.stringify(res);
    for (const acc of t.accounts.slice(0, 50)) expect(blob.includes(acc.accountId)).toBe(false);
  });

  it('resource identity: id and label equal the existing resourceIdentityOf result for every project, scheme and role', () => {
    for (const p of t.visibleProjects('app')) {
      const old = resourceIdentityOf('PROJECT', { id: p.id, key: p.key });
      const n = res.resources.find(r => r.nativeKind === 'jira.project' && r.id === old.id)!;
      expect({ id: n.id, label: n.label, verified: n.verified }).toEqual({ id: old.id, label: old.label, verified: old.verified });
      expect(n.kind).toBe('CONTAINER');
    }
    for (const s of t.schemes) expect(res.resources.some(r => r.nativeKind === 'jira.permission_scheme' && r.id === resourceIdentityOf('PERMISSION_SCHEME', s).id)).toBe(true);
  });

  it('every fact validates; evidence records verify; tampering is detected; output is deterministic and pinned (golden hash)', () => {
    for (const f of res.facts) expect(validatePermissionFact(f).ok).toBe(true);
    for (const e of res.evidence) expect(verifyEvidenceRecord(e)).toBe(true);
    const e0 = res.evidence[0];
    expect(verifyEvidenceRecord({ ...e0, payload: [...e0.payload, { x: 1 }] } as any)).toBe(false);
    expect(mapJiraToContracts(inputOf(t)).evidence.map(e => e.contentHash)).toEqual(res.evidence.map(e => e.contentHash));
    // Golden pin: fails if the mapping of the existing fixture changes. Update only with a reviewed reason.
    expect(res.evidence[0].contentHash).toBe(GOLDEN_SMALL_FACTS_HASH);
  });

  it('coverage is carried, never upgraded: a PARTIAL source dataset makes the record PARTIAL with a reason', () => {
    const r = mapJiraToContracts({ ...inputOf(t), coverageByDataset: { accounts: 'COMPLETE', projects: 'COMPLETE', projectSchemeMapping: 'PARTIAL', projectRoles: 'COMPLETE', permissionSchemes: 'COMPLETE' } });
    expect(r.coverage).toBe('PARTIAL'); expect(r.evidence[0].coverage).toBe('PARTIAL'); expect(r.evidence[0].coverageReason).toBeTruthy();
  });

  it('capabilities descriptor is read-only', () => { expect(JIRA_CAPABILITIES.writeSupported).toBe(false); expect(JIRA_CAPABILITIES.maturity).toBe('VERIFIED_IN_PRODUCT'); });
  it('unverified identity stays unverified (no promotion from a label)', () => {
    const r = makeResourceRef('JIRA_CLOUD', 's', 'GROUP', 'jira.group', null, 'admins');
    expect(r.verified).toBe(false); expect(r.id).toBeNull();
    expect(makeResourceRef('JIRA_CLOUD', 's', 'GROUP', 'jira.group', 'g1', 'someone@example.com').label).toBeNull();
  });
});

const GOLDEN_SMALL_FACTS_HASH = 'b7b7e1cc90f2c495c128069376fa574a9a425eb0cfaa64915e522c481832c4d4';
