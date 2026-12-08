/**
 * G20 domain: the pure grant ledger. Every escalation path the planner and the evaluator must refuse, with negative controls.
 */
import { describe, it, expect } from 'vitest';
import {
  AUDITOR_ERASED_REF, AUDITOR_MAX_DAYS, EMPTY_AUDITOR_LEDGER, auditorLedgerRefCounts, eraseActorFromAuditorLedger, evaluateAuditorAccess, liveGrantsOf,
  planAuditorGrant, planAuditorRevoke, validateAuditorLedger, type AuditorLedger,
} from '../../../src/domain/enterprise/auditorGrants';
import type { ActorRef } from '../../../src/domain/enterprise/actorRef';

const DAY = 86_400_000; const NOW = Date.UTC(2026, 11, 8, 12, 0, 0); const T = 'aaaaaaaa-1111-2222-3333-444444444444'; const T2 = 'bbbbbbbb-1111-2222-3333-444444444444';
const actor = (hex: string): ActorRef => ({ kind: 'PSEUDONYM', ref: `ap1_${hex.padEnd(16, '0')}` }) as ActorRef;
const ADMIN = actor('a1'), AUD = actor('b2'), OTHER = actor('c3');
const ALL = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'];
const req = (over: Record<string, unknown> = {}) => ({ requestId: 'grant-request-0001', actor: AUD, classes: ['SNAPSHOTS'], expiresAtMs: NOW + 10 * DAY, tenantId: T, ...over });
const granted = (over: Record<string, unknown> = {}, ledger: AuditorLedger = EMPTY_AUDITOR_LEDGER): AuditorLedger => {
  const p = planAuditorGrant(ledger, req(over) as never, ADMIN, NOW); if (p.status !== 'PLANNED') throw new Error(JSON.stringify(p)); return p.ledger;
};

describe('planAuditorGrant: refusals', () => {
  it('plans a read-only grant by default (export false) and validates', () => {
    const p = planAuditorGrant(EMPTY_AUDITOR_LEDGER, req() as never, ADMIN, NOW);
    expect(p).toMatchObject({ status: 'PLANNED', entry: { grantId: 'ag_1', exportAllowed: false, classes: ['SNAPSHOTS'], campaigns: [], tenantId: T } });
    expect(validateAuditorLedger((p as { ledger: unknown }).ledger).ok).toBe(true);
  });
  it.each([
    ['self grant', { actor: ADMIN }, 'SELF_GRANT_REFUSED'],
    ['expiry in the past', { expiresAtMs: NOW - 1 }, 'EXPIRY_IN_THE_PAST'],
    ['expiry now', { expiresAtMs: NOW }, 'EXPIRY_IN_THE_PAST'],
    ['expiry beyond the maximum', { expiresAtMs: NOW + (AUDITOR_MAX_DAYS * DAY) + 1 }, 'EXPIRY_BEYOND_MAXIMUM'],
    ['no expiry', { expiresAtMs: undefined }, 'EXPIRY_INVALID'],
    ['non integer expiry', { expiresAtMs: NOW + 1.5 }, 'EXPIRY_INVALID'],
    ['no classes', { classes: [] }, 'CLASSES_INVALID'],
    ['unknown class', { classes: ['EVERYTHING'] }, 'CLASSES_INVALID'],
    ['duplicate class', { classes: ['SNAPSHOTS', 'SNAPSHOTS'] }, 'CLASSES_INVALID'],
    ['export with a campaign restriction', { classes: ALL, campaigns: ['camp_one'], exportAllowed: true }, 'CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY'],
    ['campaigns with another class', { classes: ['SNAPSHOTS'], campaigns: ['camp_one'] }, 'CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY'],
    ['export flag not boolean', { exportAllowed: 'yes' }, 'EXPORT_FLAG_INVALID'],
    ['bad request id', { requestId: 'x' }, 'REQUEST_ID_INVALID'],
    ['bad assignee (no pseudonym)', { actor: { kind: 'NONE', ref: null } }, 'ASSIGNEE_INVALID'],
    ['erased assignee', { actor: { kind: 'PSEUDONYM', ref: AUDITOR_ERASED_REF } }, 'ASSIGNEE_INVALID'],
    ['bad tenant', { tenantId: '' }, 'TENANT_INVALID'],
  ])('%s is refused (%s)', (_n, over, code) => {
    expect(planAuditorGrant(EMPTY_AUDITOR_LEDGER, req(over) as never, ADMIN, NOW)).toEqual({ status: 'REFUSED', code });
  });
  it('AUDITOR2 rule: an export grant may be scoped to fewer classes (the old EXPORT_REQUIRES_FULL_SCOPE refusal was removed on purpose; the export is filtered to the granted scope and signed over the final content); the campaign restriction still needs the audit-history class', () => {
    expect(planAuditorGrant(EMPTY_AUDITOR_LEDGER, req({ classes: ['SNAPSHOTS'], exportAllowed: true }) as never, ADMIN, NOW)).toMatchObject({ status: 'PLANNED', entry: { exportAllowed: true, classes: ['SNAPSHOTS'] } });
    expect(planAuditorGrant(EMPTY_AUDITOR_LEDGER, req({ classes: ['SNAPSHOTS'], campaigns: ['camp_one'], exportAllowed: true }) as never, ADMIN, NOW)).toEqual({ status: 'REFUSED', code: 'CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY' });
  });
  it('an ungrounded grantor (no pseudonym) is refused', () => {
    expect(planAuditorGrant(EMPTY_AUDITOR_LEDGER, req() as never, { kind: 'NONE', ref: null } as never, NOW)).toEqual({ status: 'REFUSED', code: 'GRANTOR_NOT_ATTRIBUTED' });
  });
  it('no silent widening or extension: a second grant while one is live is refused; after expiry or revoke a new one is allowed', () => {
    const l = granted();
    expect(planAuditorGrant(l, req({ requestId: 'grant-request-0002', classes: ALL, exportAllowed: true }) as never, ADMIN, NOW + DAY)).toEqual({ status: 'REFUSED', code: 'ALREADY_GRANTED_REVOKE_FIRST' });
    expect(planAuditorGrant(l, req({ requestId: 'grant-request-0003', expiresAtMs: NOW + 30 * DAY }) as never, ADMIN, NOW + 11 * DAY).status).toBe('PLANNED');   // after the first expired
    const rv = planAuditorRevoke(l, { requestId: 'revoke-request-001', grantId: 'ag_1', tenantId: T }, ADMIN, NOW + DAY) as { ledger: AuditorLedger };
    expect(planAuditorGrant(rv.ledger, req({ requestId: 'grant-request-0004' }) as never, ADMIN, NOW + 2 * DAY).status).toBe('PLANNED');
  });
  it('same request id with the same content is a replay; with different content it is refused', () => {
    const l = granted();
    expect(planAuditorGrant(l, req() as never, ADMIN, NOW + 1).status).toBe('REPLAY');
    expect(planAuditorGrant(l, req({ classes: ALL }) as never, ADMIN, NOW + 1)).toEqual({ status: 'REFUSED', code: 'REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT' });
    expect(planAuditorGrant(l, req({ expiresAtMs: NOW + 20 * DAY }) as never, ADMIN, NOW + 1)).toEqual({ status: 'REFUSED', code: 'REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT' });
  });
});

describe('planAuditorRevoke', () => {
  it('revokes by id and keeps the entry as history; replays; refuses unknown, other installation, already revoked', () => {
    const l = granted();
    const r = planAuditorRevoke(l, { requestId: 'revoke-request-001', grantId: 'ag_1', tenantId: T }, ADMIN, NOW + DAY);
    expect(r).toMatchObject({ status: 'PLANNED', entry: { revokedAtMs: NOW + DAY } }); const l2 = (r as { ledger: AuditorLedger }).ledger; expect(l2.entries).toHaveLength(1);
    expect(planAuditorRevoke(l2, { requestId: 'revoke-request-001', grantId: 'ag_1', tenantId: T }, ADMIN, NOW + 2 * DAY).status).toBe('REPLAY');
    expect(planAuditorRevoke(l2, { requestId: 'revoke-request-002', grantId: 'ag_1', tenantId: T }, ADMIN, NOW + 2 * DAY)).toEqual({ status: 'REFUSED', code: 'NO_ACTIVE_GRANT' });
    expect(planAuditorRevoke(l, { requestId: 'revoke-request-003', grantId: 'ag_9', tenantId: T }, ADMIN, NOW)).toEqual({ status: 'REFUSED', code: 'NO_ACTIVE_GRANT' });
    expect(planAuditorRevoke(l, { requestId: 'revoke-request-004', grantId: 'ag_1', tenantId: T2 }, ADMIN, NOW)).toEqual({ status: 'REFUSED', code: 'NO_ACTIVE_GRANT' });
    expect(planAuditorRevoke(l, { requestId: 'revoke-request-005', grantId: '../x', tenantId: T }, ADMIN, NOW)).toEqual({ status: 'REFUSED', code: 'GRANT_ID_INVALID' });
  });
});

describe('evaluateAuditorAccess: recomputed on every call', () => {
  const need = (evidenceClass: string, extra: Record<string, unknown> = {}) => ({ evidenceClass, ...extra }) as never;
  it('allows exactly the granted class, in the granted installation, for the granted actor, before expiry', () => {
    const l = granted();
    expect(evaluateAuditorAccess(l, AUD, T, NOW + DAY, need('SNAPSHOTS')).allow).toBe(true);
    expect(evaluateAuditorAccess(l, AUD, T, NOW + DAY, need('AUDIT_HISTORY'))).toEqual({ allow: false, code: 'OUT_OF_SCOPE' });
    expect(evaluateAuditorAccess(l, OTHER, T, NOW + DAY, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'NO_GRANT' });
    expect(evaluateAuditorAccess(l, AUD, T2, NOW + DAY, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'NO_GRANT' });   // cross-installation
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 10 * DAY, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'EXPIRED' });   // the expiry instant itself is out
    expect(evaluateAuditorAccess(l, AUD, T, NOW - 1, need('SNAPSHOTS'))).toMatchObject({ allow: false });                       // before the grant started
  });
  it('revoked is reported as revoked, and a revoked entry never allows', () => {
    const l = (planAuditorRevoke(granted(), { requestId: 'revoke-request-001', grantId: 'ag_1', tenantId: T }, ADMIN, NOW + DAY) as { ledger: AuditorLedger }).ledger;
    expect(evaluateAuditorAccess(l, AUD, T, NOW + DAY, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'REVOKED' });
  });
  it('export is a separate permission; read-only never exports', () => {
    expect(evaluateAuditorAccess(granted({ classes: ALL }), AUD, T, NOW + 1, need('PACKS', { export: true }))).toEqual({ allow: false, code: 'EXPORT_NOT_GRANTED' });
    expect(evaluateAuditorAccess(granted({ classes: ALL, exportAllowed: true }), AUD, T, NOW + 1, need('PACKS', { export: true })).allow).toBe(true);
  });
  it('campaign restriction: a campaign filter is required and must be one of the granted; a client-claimed scope is not an input', () => {
    const l = granted({ classes: ['AUDIT_HISTORY'], campaigns: ['camp_one', 'camp_two'] });
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 1, need('AUDIT_HISTORY'))).toEqual({ allow: false, code: 'CAMPAIGN_FILTER_REQUIRED' });
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 1, need('AUDIT_HISTORY', { campaignId: 'camp_three' }))).toEqual({ allow: false, code: 'CAMPAIGN_OUT_OF_SCOPE' });
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 1, need('AUDIT_HISTORY', { campaignId: 'camp_two' })).allow).toBe(true);
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 1, need('AUDIT_HISTORY', { campaignDeferred: true })).allow).toBe(true);   // the guard admits; the handler MUST re-check (tested through the resolver)
    expect(evaluateAuditorAccess(l, AUD, T, NOW + 1, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'OUT_OF_SCOPE' });
  });
  it('malformed input fails closed', () => {
    const l = granted();
    expect(evaluateAuditorAccess(l, { kind: 'NONE', ref: null } as never, T, NOW, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'NO_ACTOR' });
    expect(evaluateAuditorAccess(l, AUD, T, Number.NaN, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'NO_ACTOR' });
    expect(evaluateAuditorAccess(EMPTY_AUDITOR_LEDGER, AUD, T, NOW, need('SNAPSHOTS'))).toEqual({ allow: false, code: 'NO_GRANT' });
  });
  it('liveGrantsOf returns only the actor\'s own live entries of this installation', () => {
    const l = granted({}, granted({ requestId: 'grant-request-0009', actor: OTHER }));
    expect(liveGrantsOf(l, AUD, T, NOW + 1).map((e) => e.actor)).toEqual([AUD.ref]);
    expect(liveGrantsOf(l, AUD, T2, NOW + 1)).toEqual([]);
  });
});

describe('ledger validation and identity erasure', () => {
  it('a tampered ledger is invalid (extra field, widened expiry beyond the cap, bad class, missing tenant)', () => {
    const l = granted(); const e = l.entries[0];
    for (const bad of [{ ...e, extra: 1 }, { ...e, expiresAtMs: e.grantedAtMs + (AUDITOR_MAX_DAYS + 1) * DAY }, { ...e, classes: ['ALL'] }, { ...e, tenantId: undefined }, { ...e, exportAllowed: 'true' }]) {
      expect(validateAuditorLedger({ version: 1, entries: [bad] }).ok, JSON.stringify(Object.keys(bad))).toBe(false);
    }
    expect(validateAuditorLedger({ version: 1, entries: [e], x: 1 }).ok).toBe(false);
  });
  it('erasure replaces the pseudonym of the auditor, the grantor and the revoker; the entry stays as history and grants nothing', () => {
    const l = (planAuditorRevoke(granted(), { requestId: 'revoke-request-001', grantId: 'ag_1', tenantId: T }, OTHER, NOW + DAY) as { ledger: AuditorLedger }).ledger;
    expect([...auditorLedgerRefCounts(l).keys()].sort()).toEqual([ADMIN.ref, AUD.ref, OTHER.ref].sort());
    const e = eraseActorFromAuditorLedger(l, AUD.ref as string);
    expect(e.changed).toBe(1); expect(e.ledger.entries[0].actor).toBe(AUDITOR_ERASED_REF); expect(e.ledger.entries[0].grantedBy).toBe(ADMIN.ref);
    expect(evaluateAuditorAccess(e.ledger, AUD, T, NOW + 1, { evidenceClass: 'SNAPSHOTS' })).toEqual({ allow: false, code: 'NO_GRANT' });
    expect(evaluateAuditorAccess(e.ledger, { kind: 'PSEUDONYM', ref: AUDITOR_ERASED_REF } as never, T, NOW + 1, { evidenceClass: 'SNAPSHOTS' }).allow).toBe(false);   // an erased identity can never be "the" holder
    const all = eraseActorFromAuditorLedger(l, null); expect(all.ledger.entries[0]).toMatchObject({ actor: AUDITOR_ERASED_REF, grantedBy: AUDITOR_ERASED_REF, revokedBy: AUDITOR_ERASED_REF });
    expect(eraseActorFromAuditorLedger(all.ledger, null).changed).toBe(0);   // idempotent
    expect(validateAuditorLedger(all.ledger).ok).toBe(true);
  });
});
