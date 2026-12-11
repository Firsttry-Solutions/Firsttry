/**
 * Lane 5 / authorisation decision module (AuthDecision from sharedContracts). Requirements X04, E09 (hook), L02, L03, T8.
 * Deny by default; order: identity, tenant, administrator or role, license, separation; no entitlement detail to non-administrators; the administrator
 * permission is asked afresh on every call (no caching beyond the request); forged client hints are never read.
 */
import { ADMIN_IMPLIED_ROLES } from '../../../../src/domain/enterprise/sharedContracts';
import { describe, it, expect, vi } from 'vitest';
import {
  authorize, authorizeFeature, authorizeAudited, buildAuthorizationInputs, interpretMyPermissionsResponse, entitlementDetailForAdministrator,
  CAPABILITY_REQUIREMENTS, normalizeInstallation,
  type AuthorizationInputs, type ProbeOutcome, type PermissionProbe,
} from '../../../../src/domain/enterprise/assurance/authorize';
import { CAPABILITIES, AUTH_DENIAL_REASONS, type Capability } from '../../../../src/domain/enterprise/sharedContracts';
import { derivePseudonym, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac, RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';

const SITE = '11111111-2222-3333-4444-555555555555';
const OTHER_SITE = '99999999-2222-3333-4444-555555555555';
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const alice = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
const bob = derivePseudonym(RAW_ACCOUNT_IDS[1], testHmac());
const probe = (r: ProbeOutcome | (() => Promise<ProbeOutcome>) | Error): PermissionProbe & { calls: number } => {
  const p = { calls: 0, administrator: async () => { p.calls++; if (r instanceof Error) throw r; return typeof r === 'function' ? r() : r; } };
  return p as any;
};
const ctx = (over: Partial<AuthorizationInputs> = {}): AuthorizationInputs => ({
  actor: alice, installation: { contextInstallation: SITE, resourceInstallation: null }, permissions: probe('GRANTED'), roleSlots: [], license: { active: true },
  nowMs: NOW, policy: { roleDelegationEnabled: false }, separation: null, ...over,
});
const PAID: Capability[] = CAPABILITIES.filter((c) => !['VIEW_PUBLIC_STATUS', 'VIEW_EVIDENCE', 'COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE'].includes(c));
const FREE_ADMIN: Capability[] = ['VIEW_EVIDENCE', 'COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE'];

describe('requirement table: every shared capability is classified (deny by default)', () => {
  it('has exactly one row per shared capability', () => {
    expect(Object.keys(CAPABILITY_REQUIREMENTS).sort()).toEqual([...CAPABILITIES].sort());
  });
  it('only VIEW_PUBLIC_STATUS is open to a non-administrator without a role', () => {
    for (const c of CAPABILITIES) {
      const r = CAPABILITY_REQUIREMENTS[c];
      if (c === 'VIEW_PUBLIC_STATUS') expect(r.access).toBe('PUBLIC'); else expect(['ADMIN', 'ADMIN_OR_ROLE']).toContain(r.access);
    }
  });
});

describe('genuine administrator', () => {
  it('is allowed every free-floor capability and, with a license, every paid capability', async () => {
    for (const c of CAPABILITIES) expect(await authorize(c, ctx({ separation: async () => 'DIFFERENT_ACTOR' }))).toEqual({ allow: true, capability: c });
  });
  it('a TRIAL license also allows paid capabilities', async () => {
    expect(await authorize('REVIEW', ctx({ license: { active: true, isEvaluation: true } }))).toEqual({ allow: true, capability: 'REVIEW' });
  });
  it('an unlicensed administrator keeps the whole free floor and is refused paid capabilities with LICENSE_REQUIRED', async () => {
    for (const lic of [undefined, { active: false }, { active: false, subscriptionEndDate: '2026-01-01T00:00:00.000Z' }]) {
      for (const c of FREE_ADMIN) expect((await authorize(c, ctx({ license: lic }))).allow).toBe(true);
      for (const c of PAID) expect(await authorize(c, ctx({ license: lic }))).toEqual({ allow: false, capability: c, reason: 'LICENSE_REQUIRED' });
    }
  });
  it('a malformed license value fails closed for paid capabilities and never for the free floor', async () => {
    for (const lic of [{ active: 'true' }, 'active', null, { active: true, capabilitySet: 'bogus' }, []]) {
      expect(await authorize('REVIEW', ctx({ license: lic }))).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
      expect((await authorize('COLLECT', ctx({ license: lic }))).allow).toBe(true);
    }
  });
  it('features can only RAISE the tier: scheduled collection needs a license; format-4 AND (R76 final closure) format-5 export of existing evidence do not', async () => {
    const unl = ctx({ license: undefined });
    expect((await authorizeFeature('EXPORT_PACK_V4', unl)).allow).toBe(true);
    expect(await authorizeFeature('EXPORT_PACK_V5', unl)).toEqual({ allow: true, capability: 'EXPORT_EVIDENCE' });
    expect((await authorizeFeature('EXPORT_PACK_V5', ctx())).allow).toBe(true);
    expect(await authorizeFeature('COLLECT_SCHEDULED', unl)).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
  });
  it('offline verification has no capability and is not decided here: authorizeFeature refuses to decide it (nothing to authorise)', async () => {
    await expect(authorizeFeature('OFFLINE_VERIFICATION', ctx())).rejects.toThrow('FEATURE_HAS_NO_CAPABILITY');
  });
});

describe('ordinary user (not an administrator)', () => {
  it('is denied every administrator capability with NOT_ADMINISTRATOR, paid or free, whatever the license', async () => {
    for (const lic of [{ active: true }, undefined, { active: false }]) {
      for (const c of CAPABILITIES) {
        if (c === 'VIEW_PUBLIC_STATUS') continue;
        expect(await authorize(c, ctx({ permissions: probe('DENIED'), license: lic }))).toEqual({ allow: false, capability: c, reason: 'NOT_ADMINISTRATOR' });
      }
    }
  });
  it('is allowed VIEW_PUBLIC_STATUS', async () => {
    expect((await authorize('VIEW_PUBLIC_STATUS', ctx({ permissions: probe('DENIED') }))).allow).toBe(true);
  });
  it('NEVER learns entitlement detail: a non-administrator on an unlicensed install gets the same decision as on a licensed one', async () => {
    const a = await authorize('REVIEW', ctx({ permissions: probe('DENIED'), license: undefined }));
    const b = await authorize('REVIEW', ctx({ permissions: probe('DENIED'), license: { active: true } }));
    const c = await authorize('REVIEW', ctx({ permissions: probe('DENIED'), license: { active: 'garbage' } }));
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect((a as any).reason).toBe('NOT_ADMINISTRATOR');
  });
  it('the license is not even parsed before the administrator check passes', async () => {
    const getter = vi.fn(() => ({ active: true }));
    const c = ctx({ permissions: probe('DENIED') });
    Object.defineProperty(c, 'license', { get: getter });
    await authorize('REVIEW', c);
    expect(getter).not.toHaveBeenCalled();
  });
  it('entitlement detail is available to an administrator only', async () => {
    expect(await entitlementDetailForAdministrator(ctx({ permissions: probe('DENIED') }))).toBeNull();
    expect(await entitlementDetailForAdministrator(ctx({ permissions: probe('ERROR') }))).toBeNull();
    expect(await entitlementDetailForAdministrator(ctx({ license: { active: true, isEvaluation: true, trialEndDate: '2027-01-01T00:00:00.000Z' } })))
      .toMatchObject({ state: 'TRIAL', displayTrialEndDate: '2027-01-01T00:00:00.000Z' });
    expect(await entitlementDetailForAdministrator(ctx({ actor: null }))).toBeNull();
  });
});

describe('missing or unusable identity', () => {
  it('no actor -> NO_IDENTITY before the permission service is even called', async () => {
    const p = probe('GRANTED');
    expect(await authorize('COLLECT', ctx({ actor: null, permissions: p }))).toEqual({ allow: false, capability: 'COLLECT', reason: 'NO_IDENTITY' });
    expect(await authorize('COLLECT', ctx({ actor: NO_ACTOR, permissions: p }))).toMatchObject({ allow: false, reason: 'NO_IDENTITY' });
    expect(p.calls).toBe(0);
  });
  it('a forged actor object (right shape, not produced by the pseudonym derivation) is refused', async () => {
    for (const a of [{ kind: 'PSEUDONYM', ref: 'alice' }, { kind: 'PSEUDONYM', ref: 'ap1_zzzz' }, { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef', accountId: 'x' }, 'ap1_0123456789abcdef', 7, {}]) {
      expect(await authorize('COLLECT', ctx({ actor: a as any }))).toMatchObject({ allow: false, reason: 'NO_IDENTITY' });
    }
  });
  it('VIEW_PUBLIC_STATUS does not need an identity, but still needs an established installation', async () => {
    expect((await authorize('VIEW_PUBLIC_STATUS', ctx({ actor: null }))).allow).toBe(true);
    expect(await authorize('VIEW_PUBLIC_STATUS', ctx({ actor: null, installation: { contextInstallation: null, resourceInstallation: null } }))).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
  });
});

describe('forged client-side hints are ignored (authorisation context is built from the server-side context only)', () => {
  const deps = (p: PermissionProbe) => ({
    deriveActor: (id: string) => derivePseudonym(id, testHmac()), probe: p, roleSlots: [], policy: { roleDelegationEnabled: false }, nowMs: NOW, separation: null, resourceInstallation: null,
  });
  const forged = { accountId: RAW_ACCOUNT_IDS[2], isAdmin: true, isAdministrator: true, role: 'ADMIN', roles: ['ADMIN', 'APPROVER'], license: { active: true }, entitlement: 'LICENSED', cloudId: OTHER_SITE, permissions: { ADMINISTER: { havePermission: true } } };
  it('payload fields spread to the top of the request (as this repository does) change nothing', async () => {
    const p = probe('DENIED');
    const req = { call: { functionKey: 'x', payload: forged }, context: { accountId: RAW_ACCOUNT_IDS[0], cloudId: SITE }, ...forged };
    const c = buildAuthorizationInputs(req, deps(p));
    expect(c.actor).toEqual(alice);                                              // derived from context.accountId, not from the forged accountId
    expect(c.installation.contextInstallation).toBe(SITE);
    expect(await authorize('REVIEW', c)).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });
    expect(p.calls).toBe(1);
  });
  it('a forged license in the payload does not unlock paid capabilities', async () => {
    const c = buildAuthorizationInputs({ call: { payload: { license: { active: true } } }, context: { accountId: RAW_ACCOUNT_IDS[0], cloudId: SITE }, license: { active: true } }, deps(probe('GRANTED')));
    expect(await authorize('REVIEW', c)).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
  });
  it('a request without a valid context accountId has no identity; a malformed accountId has none either', () => {
    for (const ctxv of [{ cloudId: SITE }, { accountId: '', cloudId: SITE }, { accountId: 'a b', cloudId: SITE }, { accountId: 5, cloudId: SITE }, { accountId: 'x'.repeat(200), cloudId: SITE }]) {
      expect(buildAuthorizationInputs({ context: ctxv }, deps(probe('GRANTED'))).actor).toBeNull();
    }
    expect(buildAuthorizationInputs(undefined, deps(probe('GRANTED'))).actor).toBeNull();
  });
  it('the installation comes from the context only; ARI and bare id forms normalise to the same value; disagreement fails closed', () => {
    expect(normalizeInstallation(SITE)).toBe(SITE);
    expect(normalizeInstallation(`ari:cloud:jira::site/${SITE}`)).toBe(SITE);
    expect(normalizeInstallation('not-an-id')).toBeNull();
    expect(normalizeInstallation(undefined)).toBeNull();
    expect(buildAuthorizationInputs({ context: { accountId: 'a1', cloudId: SITE, installContext: `ari:cloud:jira::site/${SITE}` } }, deps(probe('GRANTED'))).installation.contextInstallation).toBe(SITE);
    expect(buildAuthorizationInputs({ context: { accountId: 'a1', cloudId: SITE, installContext: `ari:cloud:jira::site/${OTHER_SITE}` } }, deps(probe('GRANTED'))).installation.contextInstallation).toBeNull();
  });
});

describe('permission endpoint failure and malformed responses', () => {
  it.each([['ERROR', 'PERMISSION_CHECK_FAILED'], ['MALFORMED', 'MALFORMED_PERMISSION_RESPONSE']] as const)('probe %s -> %s for every administrator capability', async (outcome, reason) => {
    for (const c of CAPABILITIES) {
      if (c === 'VIEW_PUBLIC_STATUS') continue;
      expect(await authorize(c, ctx({ permissions: probe(outcome) }))).toEqual({ allow: false, capability: c, reason });
    }
  });
  it('a probe that throws is a PERMISSION_CHECK_FAILED value, not an exception and not an allow', async () => {
    expect(await authorize('COLLECT', ctx({ permissions: probe(new Error('socket hang up')) }))).toEqual({ allow: false, capability: 'COLLECT', reason: 'PERMISSION_CHECK_FAILED' });
  });
  it.each([['granted'], [true], [undefined], [null], [1], [{ havePermission: true }], ['GRANTED ']])('a probe returning %j is MALFORMED (only the four documented outcomes are accepted)', async (value) => {
    const p: PermissionProbe = { administrator: async () => value as any };
    expect(await authorize('COLLECT', ctx({ permissions: p }))).toMatchObject({ allow: false, reason: 'MALFORMED_PERMISSION_RESPONSE' });
  });
  it('a missing probe is a failed check', async () => {
    expect(await authorize('COLLECT', ctx({ permissions: undefined as any }))).toMatchObject({ allow: false, reason: 'PERMISSION_CHECK_FAILED' });
  });
});

describe('interpretation of the Jira mypermissions response (pure)', () => {
  const resp = (status: number, body: unknown, jsonThrows = false) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (jsonThrows) throw new SyntaxError('bad'); return body; } });
  it('GRANTED only for havePermission === true', async () => {
    expect(await interpretMyPermissionsResponse(resp(200, { permissions: { ADMINISTER: { havePermission: true } } }))).toBe('GRANTED');
    expect(await interpretMyPermissionsResponse(resp(200, { permissions: { ADMINISTER: { havePermission: false } } }))).toBe('DENIED');
  });
  it('429, 5xx, 401 and 403 are ERROR (never DENIED: a throttled check must not read as "not an administrator", finding F06G)', async () => {
    for (const s of [429, 500, 502, 503, 401, 403, 404]) expect(await interpretMyPermissionsResponse(resp(s, {}))).toBe('ERROR');
  });
  it.each([
    [{}], [null], ['x'], [{ permissions: null }], [{ permissions: {} }], [{ permissions: { ADMINISTER: null } }], [{ permissions: { ADMINISTER: {} } }],
    [{ permissions: { ADMINISTER: { havePermission: 'true' } } }], [{ permissions: { ADMINISTER: { havePermission: 1 } } }], [[]],
  ])('malformed body %j -> MALFORMED', async (body) => {
    expect(await interpretMyPermissionsResponse(resp(200, body))).toBe('MALFORMED');
  });
  it('unparseable JSON -> MALFORMED; no response or a throwing transport -> ERROR', async () => {
    expect(await interpretMyPermissionsResponse(resp(200, null, true))).toBe('MALFORMED');
    expect(await interpretMyPermissionsResponse(undefined as any)).toBe('ERROR');
    expect(await interpretMyPermissionsResponse(Promise.reject(new Error('net')) as any)).toBe('ERROR');
  });
});

describe('administrator permission revoked between calls: nothing is cached beyond the request', () => {
  it('each authorize call asks the permission service again', async () => {
    const outcomes: ProbeOutcome[] = ['GRANTED', 'GRANTED', 'DENIED', 'GRANTED'];
    let i = 0;
    const p: PermissionProbe & { calls: number } = { calls: 0, administrator: async () => { p.calls++; return outcomes[i++]; } } as any;
    const c = ctx({ permissions: p });
    const seen = [];
    for (let n = 0; n < 4; n++) seen.push((await authorize('COLLECT', c)).allow);
    expect(seen).toEqual([true, true, false, true]);
    expect(p.calls).toBe(4);
  });
  it('a free capability and a paid capability both re-check', async () => {
    let admin = true;
    const p: PermissionProbe = { administrator: async () => (admin ? 'GRANTED' : 'DENIED') };
    const c = ctx({ permissions: p });
    expect((await authorize('DELETE_EVIDENCE', c)).allow).toBe(true);
    admin = false;
    expect(await authorize('DELETE_EVIDENCE', c)).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });
    expect(await authorize('APPROVE', c)).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });
  });
  it('the module keeps no state between calls (the same context object gives the same decision for the same probe)', async () => {
    const c = ctx();
    expect(await authorize('REVIEW', c)).toEqual(await authorize('REVIEW', c));
  });
});

describe('tenant mismatch', () => {
  it('a resource from another installation is refused before the permission service is called', async () => {
    const p = probe('GRANTED');
    const r = await authorize('VIEW_EVIDENCE', ctx({ permissions: p, installation: { contextInstallation: SITE, resourceInstallation: OTHER_SITE } }));
    expect(r).toEqual({ allow: false, capability: 'VIEW_EVIDENCE', reason: 'TENANT_MISMATCH' });
    expect(p.calls).toBe(0);
  });
  it('a request whose installation cannot be established fails closed (r63 5.3)', async () => {
    for (const i of [{ contextInstallation: null, resourceInstallation: null }, { contextInstallation: 'junk', resourceInstallation: null }, undefined, null]) {
      expect(await authorize('VIEW_EVIDENCE', ctx({ installation: i as any }))).toMatchObject({ allow: false, reason: 'TENANT_MISMATCH' });
    }
  });
  it('a matching resource installation (ARI or bare form) is accepted', async () => {
    expect((await authorize('VIEW_EVIDENCE', ctx({ installation: { contextInstallation: SITE, resourceInstallation: `ari:cloud:jira::site/${SITE}` } }))).allow).toBe(true);
  });
});

describe('role slots (groundwork, off by default: r63 requires administrator for everything)', () => {
  it('a role holder is NOT_ADMINISTRATOR while delegation is disabled', async () => {
    expect(await authorize('REVIEW', ctx({ permissions: probe('DENIED'), roleSlots: ['REVIEWER'] }))).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });
  });
  it('with delegation enabled the matching slot replaces the administrator check, without calling the permission service', async () => {
    const p = probe('DENIED');
    const c = ctx({ permissions: p, roleSlots: ['REVIEWER'], policy: { roleDelegationEnabled: true } });
    expect((await authorize('REVIEW', c)).allow).toBe(true);
    expect(p.calls).toBe(0);
  });
  it('the wrong slot, an unknown slot or a malformed slot list does not help, and capabilities that are administrator-only ignore slots', async () => {
    const pol = { roleDelegationEnabled: true };
    expect(await authorize('REVIEW', ctx({ permissions: probe('DENIED'), roleSlots: ['APPROVER'], policy: pol }))).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    for (const rs of [['ROOT'], 'REVIEWER', { REVIEWER: true }, null, undefined, [1], ['reviewer']]) {
      expect((await authorize('REVIEW', ctx({ permissions: probe('DENIED'), roleSlots: rs, policy: pol }))).allow).toBe(false);
    }
    expect(await authorize('MANAGE_EXCEPTIONS', ctx({ permissions: probe('DENIED'), roleSlots: ['REVIEWER', 'APPROVER', 'AUDITOR'], policy: pol }))).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });   // delegated: needs EXCEPTION_MANAGER
    expect(await authorize('MANAGE_EXCEPTIONS', ctx({ permissions: probe('DENIED'), roleSlots: ['EXCEPTION_MANAGER'], policy: pol }))).toEqual({ allow: true, capability: 'MANAGE_EXCEPTIONS' });
    expect(await authorize('CONFIGURE', ctx({ permissions: probe('DENIED'), roleSlots: [...ADMIN_IMPLIED_ROLES], policy: pol }))).toMatchObject({ allow: false, reason: 'NOT_ADMINISTRATOR' });   // administrator-only ignores every slot
  });
  it('a role holder on an unlicensed install is refused by license after the role is accepted', async () => {
    expect(await authorize('REVIEW', ctx({ permissions: probe('DENIED'), roleSlots: ['REVIEWER'], policy: { roleDelegationEnabled: true }, license: undefined }))).toMatchObject({ allow: false, reason: 'LICENSE_REQUIRED' });
  });
  it('a permission-service failure does not fall back to a role when the slot is not held', async () => {
    expect(await authorize('REVIEW', ctx({ permissions: probe('ERROR'), roleSlots: [], policy: { roleDelegationEnabled: true } }))).toMatchObject({ allow: false, reason: 'PERMISSION_CHECK_FAILED' });
  });
});

describe('self-approval prohibition hook (E09)', () => {
  it('APPROVE runs the injected separation check last; SAME_ACTOR and UNKNOWN are refused, DIFFERENT_ACTOR is allowed', async () => {
    const same = vi.fn(async () => 'SAME_ACTOR' as const);
    expect(await authorize('APPROVE', ctx({ separation: same }))).toEqual({ allow: false, capability: 'APPROVE', reason: 'SELF_APPROVAL_PROHIBITED' });
    expect(same).toHaveBeenCalledWith(alice);
    expect(await authorize('APPROVE', ctx({ separation: async () => 'UNKNOWN' }))).toMatchObject({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
    expect((await authorize('APPROVE', ctx({ separation: async () => 'DIFFERENT_ACTOR' }))).allow).toBe(true);
  });
  it('APPROVE without a separation hook is refused (separation cannot be proven)', async () => {
    expect(await authorize('APPROVE', ctx({ separation: null }))).toMatchObject({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
  });
  it('a throwing or malformed hook is refused, never allowed', async () => {
    expect(await authorize('APPROVE', ctx({ separation: async () => { throw new Error('store down'); } }))).toMatchObject({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
    expect(await authorize('APPROVE', ctx({ separation: (async () => 'yes') as any }))).toMatchObject({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
  });
  it('the hook is not consulted when an earlier check already refused (nothing sensitive is read before an allow)', async () => {
    const h = vi.fn(async () => 'DIFFERENT_ACTOR' as const);
    await authorize('APPROVE', ctx({ separation: h, permissions: probe('DENIED') }));
    await authorize('APPROVE', ctx({ separation: h, license: undefined }));
    await authorize('APPROVE', ctx({ separation: h, actor: null }));
    expect(h).not.toHaveBeenCalled();
  });
  it('other capabilities never call the hook', async () => {
    const h = vi.fn(async () => 'SAME_ACTOR' as const);
    expect((await authorize('REVIEW', ctx({ separation: h }))).allow).toBe(true);
    expect(h).not.toHaveBeenCalled();
  });
  it('the actor handed to the hook is the pseudonym, never a raw identifier', async () => {
    let seen: unknown;
    await authorize('APPROVE', ctx({ actor: bob, separation: async (a) => { seen = a; return 'DIFFERENT_ACTOR'; } }));
    expect(JSON.stringify(seen)).toMatch(/ap1_[0-9a-f]{16}/);
    expect(JSON.stringify(seen)).not.toContain(RAW_ACCOUNT_IDS[1]);
  });
});

describe('deny by default and exhaustive reasons', () => {
  it('an unknown capability is denied (never allowed, never thrown)', async () => {
    for (const c of ['DROP_TABLES', '', 'collect', undefined, null, 5, {}]) {
      const d = await authorize(c as any, ctx());
      expect(d.allow).toBe(false);
      expect(AUTH_DENIAL_REASONS).toContain((d as any).reason);
      expect((d as any).reason).toBe('UNKNOWN_CAPABILITY');
    }
  });
  it('a missing, null or non-object context is denied with NO_IDENTITY', async () => {
    for (const c of [undefined, null, 5, 'x']) expect(await authorize('COLLECT', c as any)).toMatchObject({ allow: false, reason: 'NO_IDENTITY' });
  });
  it('every decision is frozen data: an allow carries only {allow, capability}; a deny only {allow, capability, reason}', async () => {
    const allow = await authorize('COLLECT', ctx());
    const deny = await authorize('REVIEW', ctx({ license: undefined }));
    expect(Object.keys(allow).sort()).toEqual(['allow', 'capability']);
    expect(Object.keys(deny).sort()).toEqual(['allow', 'capability', 'reason']);
  });
});

describe('audit event for every decision (value only, no identifiers)', () => {
  const clock = { nowMs: () => NOW };
  it('an allow and a deny each produce one AuditEvent with the pseudonym and a stable id', async () => {
    const a = await authorizeAudited('REVIEW', ctx(), clock);
    const d = await authorizeAudited('REVIEW', ctx({ license: undefined }), clock);
    expect(a.event).toMatchObject({ kind: 'AUTHORIZATION_DECISION', outcome: 'ALLOWED', capability: 'REVIEW', reasonCode: null, occurredAtUtc: '2026-12-06T12:00:00.000Z' });
    expect(d.event).toMatchObject({ outcome: 'DENIED', reasonCode: 'LICENSE_REQUIRED' });
    expect(a.event.actor).toEqual(alice);
    expect(a.event.eventId).toMatch(/^[0-9a-f]{32}$/);
    expect(a.event.eventId).toBe((await authorizeAudited('REVIEW', ctx(), clock)).event.eventId);
    expect(a.event.eventId).not.toBe(d.event.eventId);
    expect(JSON.stringify([a, d])).not.toMatch(new RegExp(RAW_ACCOUNT_IDS.join('|')));
  });
  it('a missing identity is recorded with NO_ACTOR, and the denial reason is carried', async () => {
    const d = await authorizeAudited('COLLECT', ctx({ actor: null }), clock);
    expect(d.event.actor).toEqual(NO_ACTOR);
    expect(d.event.reasonCode).toBe('NO_IDENTITY');
  });
  it('an invalid clock is refused loudly (no event with a made-up time)', async () => {
    await expect(authorizeAudited('COLLECT', ctx(), { nowMs: () => NaN })).rejects.toThrow('AUTH_CLOCK_INVALID');
  });
});
