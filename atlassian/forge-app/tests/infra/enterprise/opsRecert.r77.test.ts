/**
 * R77 recertification DATA SOURCE (decision ledger + complete-observation collector) through the REAL resolver handlers and the REAL storage module over an in-memory kv.
 * The run source is injected (a committed deep run needs the sharded evidence store); the default source is proven separately to answer UNKNOWN when no committed run exists.
 */
import { describe, it, expect } from 'vitest';
import { opsRecertSourceModule } from '../../../src/resolvers/enterprise/modules/opsRecertSource';
import { collectObservation, loadDecisions, loadObservations, recordDecision, type RunSource } from '../../../src/infra/enterprise/opintelRecert';
import { buildObservation, isDecisionShape, isObservationShape, entitlementKeyOf, presenceIn } from '../../../src/domain/enterprise/opintel/recertSource';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { OPS_RECERT_SOURCE_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsRecertSource';
import { journeyWorld } from '../../support/r77/journeyWorld.mts';
import { unregisteredKeys } from '../../../src/domain/enterprise/deletionCoverage';

const perm = (o: Partial<Record<string, unknown>> = {}) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o });
const proj = (key: string, browse: Record<string, unknown>, administer: Record<string, unknown> = {}) => ({ key, name: key, style: 'classic', schemeId: '1', schemeName: 'S', browse: perm(browse), administer: perm(administer) });
const GRANTS = (status = 'EVALUATED', failed = 0, projects: unknown[] = [proj('AAA', { groups: [{ name: 'jira-users', via: 'direct' }], directUserGrants: 3 }, { groups: [{ name: 'admins', via: 'direct' }] }), proj('BBB', { anyLoggedIn: true })]) => ({ status, projects, projectsFailed: failed });
const sourceOf = (runId: string, grants: unknown): RunSource => async () => ({ status: 'OK', run: { runId, contentHash: 'h'.repeat(64), grants: grants as never } });
const K_USERS = 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:jira-users', K_ADM = 'acc:AAA:ADMINISTER_PROJECTS:GROUP_DIRECT:admins', K_ANY = 'acc:BBB:BROWSE_PROJECTS:ANY_LOGGED_IN:-';
const T0 = '2026-12-10T10:00:00.000Z';

describe('recertification data source', () => {
  it('observes entitlements of a complete run: non-person holders only, individual users counted but never keyed, stored once per run, with a ttl', async () => {
    const w = journeyWorld(); const r = await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS())); expect(r.status).toBe('OBSERVED');
    const o = (r as any).observation; expect(o.complete).toBe(true); expect(o.keys).toEqual([K_USERS, K_ANY, K_ADM].sort()); expect(o.skippedHolders).toBe(1); expect(JSON.stringify(o)).not.toMatch(/accountId/);
    expect((await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS()))).status).toBe('ALREADY_OBSERVED'); const k = [...w.kv.data.keys()].filter((x) => x.includes(':rco:')); expect(k).toHaveLength(1); expect((w.kv.ttls.get(k[0]) as any).unit).toBe('DAYS');
  });
  it('COMPLETE-OR-UNKNOWN: a run with failed projects, a non-evaluated analysis, no projects, or an unrepresentable holder is stored INCOMPLETE; it confirms presence but never absence', async () => {
    for (const [g, why] of [[GRANTS('PARTIAL', 2), 'GRANT_ANALYSIS_PARTIAL'], [GRANTS('EVALUATED', 1), 'PROJECTS_NOT_EVALUATED'], [GRANTS('EVALUATED', 0, []), 'NO_PROJECTS_EVALUATED'], [GRANTS('EVALUATED', 0, [proj('CCC', { groups: [{ name: 'gruppe-ü', via: 'direct' }] })]), 'HOLDER_NOT_REPRESENTABLE']] as const) {
      const w = journeyWorld(); const r: any = await collectObservation(w.kv, T0, sourceOf('run-x', g)); expect(r.status).toBe('OBSERVED'); expect(r.observation.complete).toBe(false); expect(r.observation.reasons).toContain(why);
      expect(presenceIn(r.observation, K_USERS)).not.toBe(false); expect(presenceIn(r.observation, 'acc:ZZZ:BROWSE_PROJECTS:ANYONE:-')).toBeNull();
    }
    const c = buildObservation({ runId: 'r', runContentHash: 'h', observedAtUtc: T0, grantsStatus: 'EVALUATED', projectsFailed: 0, projects: [proj('AAA', { anyone: true })] as never }); expect(presenceIn(c, 'acc:AAA:BROWSE_PROJECTS:ANY_LOGGED_IN:-')).toBe(false);   // complete: absent is absent
  });
  it('no committed deep run (the shipped default source) is UNKNOWN, not "no entitlements"; a malformed grants block is UNKNOWN; nothing is stored', async () => {
    const w = journeyWorld(); const r = await collectObservation(w.kv, T0); expect(r.status).toBe('NO_DEEP_RUN');
    expect((await collectObservation(w.kv, T0, sourceOf('r', { status: 'EVALUATED' }))).status).toBe('RUN_UNREADABLE'); expect([...w.kv.data.keys()].filter((x) => x.includes(':rco:'))).toEqual([]);
    const h: any = await opsRecertSourceModule.resolvers.ft_recertObserve_v1({ payload: {} }, w.call(1) as never); expect(h.ok).toBe(true); expect(h.data.status).toBe('UNKNOWN');
    const s: any = await opsRecertSourceModule.resolvers.ft_recertStatus_v1({ payload: {} }, w.call(1) as never); expect(s.data).toMatchObject({ status: 'UNKNOWN', reason: 'NO_OBSERVATION' });
  });
  it('decision ledger: appends chained create-only records (pseudonymous decider, never the raw id), only for an observed entitlement, and re-verifies on read (a tampered record is counted, not trusted)', async () => {
    const w = journeyWorld(); await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS())); const call = w.call(1) as any;
    const d1: any = await opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: { key: K_USERS, outcome: 'CONFIRM_ACCESS' } }, call); expect(d1.ok, JSON.stringify(d1)).toBe(true); expect(d1.data.decision).toMatchObject({ seq: 1, approved: false });
    const d2: any = await opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: { key: K_USERS, outcome: 'REVOKE_REQUESTED', reasonCode: 'NO_LONGER_NEEDED' } }, call); expect(d2.data.decision.seq).toBe(2); expect(d2.data.statement).toMatch(/Nothing was changed in Jira/);
    const l = await loadDecisions(w.kv); expect(l.decisions).toHaveLength(2); expect(l.decisions.every(isDecisionShape)).toBe(true); expect(l.decisions[0].decidedBy.kind).toBe('PSEUDONYM');
    const key = [...w.kv.data.keys()].find((x) => x.includes(':rcd:'))!; w.kv.data.set(key, { ...(w.kv.data.get(key) as any), outcome: 'CONFIRM_ACCESS', reasonCode: 'ROLE_CHANGE' }); const l2 = await loadDecisions(w.kv); expect(l2.invalid).toBe(1); expect(l2.decisions).toHaveLength(1);
    expect(unregisteredKeys([...w.kv.data.keys()])).toEqual([]);
  });
  it('NEGATIVE: unknown keys/outcomes/reasons/fields, an entitlement the latest observation did not see, a missing observation, and missing attribution are all refused and store nothing', async () => {
    const w = journeyWorld(); const call = w.call(1) as any; const dec = (payload: object, c = call) => opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload }, c) as Promise<any>;
    expect(await dec({ key: K_USERS, outcome: 'CONFIRM_ACCESS' })).toMatchObject({ ok: false, code: 'NO_OBSERVATION' });
    await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS()));
    expect(await dec({ key: 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:nobody', outcome: 'CONFIRM_ACCESS' })).toMatchObject({ code: 'ENTITLEMENT_NOT_OBSERVED' });
    expect(await dec({ key: K_USERS, outcome: 'GRANT' })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await dec({ key: K_USERS, outcome: 'DEFER', reasonCode: 'because i said so' })).toMatchObject({ code: 'REQUEST_INVALID' });
    expect(await dec({ key: K_USERS, outcome: 'DEFER', extra: 1 })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await dec({ key: 'x'.repeat(400), outcome: 'DEFER' })).toMatchObject({ code: 'REQUEST_INVALID' });
    const noId = w.call(1) as any; noId.attribution = { state: 'X', persistable: false, storedActor: noId.attribution.storedActor }; expect(await dec({ key: K_USERS, outcome: 'DEFER' }, noId)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect((await loadDecisions(w.kv)).decisions).toEqual([]);
    expect(await recordDecision(w.kv, { key: K_USERS, outcome: 'DEFER', reasonCode: 'NEEDS_MORE_TIME', decidedAtUtc: T0, decidedBy: { kind: 'NONE' } as never })).toMatchObject({ status: 'REFUSED' });
  });
  it('FEEDS the recertification workflow: a revocation is VERIFIED only by a LATER COMPLETE observation that shows the entitlement absent; an incomplete later observation leaves it pending (UNKNOWN is not absent)', async () => {
    const w = journeyWorld(); const call = w.call(1) as any; await collectObservation(w.kv, '2026-12-01T10:00:00.000Z', sourceOf('run-1', GRANTS()));
    w.clock.t = Date.parse('2026-12-02T10:00:00Z'); const dd: any = await opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: { key: K_USERS, outcome: 'REVOKE_REQUESTED', reasonCode: 'NO_LONGER_NEEDED' } }, call); expect(dd.ok).toBe(true);
    const st = async () => ((await opsRecertSourceModule.resolvers.ft_recertStatus_v1({ payload: {} }, call)) as any).data; const rowOf = (d: any) => d.rows.find((r: any) => r.key === K_USERS);
    w.clock.t = Date.parse('2026-12-03T10:00:00Z'); expect(rowOf(await st())).toMatchObject({ state: 'REVOKE_PENDING' });
    // a LATER observation of a PARTIAL run in which the entitlement is not listed: UNKNOWN, still pending
    await collectObservation(w.kv, '2026-12-04T10:00:00.000Z', sourceOf('run-2', GRANTS('PARTIAL', 1, [proj('BBB', { anyLoggedIn: true })]))); w.clock.t = Date.parse('2026-12-04T12:00:00Z'); let d = await st(); expect(rowOf(d)).toMatchObject({ state: 'REVOKE_PENDING', reasons: ['LATER_OBSERVATION_NOT_EVALUATED'] }); expect(d.complete).toBe(false); expect(d.revokeVerified).toBe(0);
    // a LATER COMPLETE observation without it: verified
    await collectObservation(w.kv, '2026-12-05T10:00:00.000Z', sourceOf('run-3', GRANTS('EVALUATED', 0, [proj('BBB', { anyLoggedIn: true })]))); w.clock.t = Date.parse('2026-12-06T10:00:00Z'); d = await st(); expect(rowOf(d)).toMatchObject({ state: 'REVOKE_VERIFIED' }); expect(d.revokeVerified).toBe(1); expect(d.complete).toBe(true);
    // an observation OLDER than the decision never verifies it
    const w2 = journeyWorld(); const c2 = w2.call(1) as any; await collectObservation(w2.kv, '2026-12-01T10:00:00.000Z', sourceOf('run-1', GRANTS())); w2.clock.t = Date.parse('2026-12-02T10:00:00Z'); await opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: { key: K_USERS, outcome: 'REVOKE_REQUESTED' } }, c2);
    await collectObservation(w2.kv, '2026-12-01T12:00:00.000Z', sourceOf('run-0', GRANTS('EVALUATED', 0, []))); w2.clock.t = Date.parse('2026-12-03T10:00:00Z'); expect(rowOf(((await opsRecertSourceModule.resolvers.ft_recertStatus_v1({ payload: {} }, c2)) as any).data)).toMatchObject({ state: 'REVOKE_PENDING' });
  });
  it('SECOND-PERSON APPROVAL: ACCEPT_RISK stays DUE until a DIFFERENT administrator approves it; then RISK_ACCEPTED; self-approval, wrong sequence, superseded, repeated and non-risk approvals are refused; a CONFIRM_ACCESS certifies', async () => {
    const w = journeyWorld(); const call = w.call(1) as any; await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS()));
    const dec = (p: object) => opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: p }, call) as Promise<any>; const appr = (who: number, p: object) => w.invoke('ft_recertApproveRisk_v1', p, who);
    await dec({ key: K_ADM, outcome: 'ACCEPT_RISK', reasonCode: 'BUSINESS_EXCEPTION' }); await dec({ key: K_USERS, outcome: 'CONFIRM_ACCESS' });
    const st = async (who = 1) => (await w.invoke('ft_recertStatus_v1', {}, who)).data; const adm = (d: any) => d.rows.find((r: any) => r.key === K_ADM);
    let d = await st(); expect(adm(d)).toMatchObject({ state: 'DUE', reasons: ['RISK_ACCEPTANCE_NOT_APPROVED'] }); expect(d.rows.find((r: any) => r.key === K_USERS).state).toBe('CERTIFIED'); expect(d.rows.find((r: any) => r.key === K_ANY).state).toBe('NEVER_CERTIFIED');
    expect(d.decisions.find((x: any) => x.key === K_ADM)).toMatchObject({ approved: false, canApprove: false }); expect((await st(2)).decisions.find((x: any) => x.key === K_ADM).canApprove).toBe(true);
    expect(await appr(1, { key: K_ADM, seq: 1 })).toMatchObject({ ok: false });                                     // the decider (central separation rule)
    expect(await appr(2, { key: K_USERS, seq: 1 })).toMatchObject({ ok: false });                                   // not a risk acceptance
    expect(await appr(2, { key: K_ADM, seq: 7 })).toMatchObject({ ok: false, code: 'DECISION_NOT_FOUND' }); expect(await appr(2, { key: 'acc:nope', seq: 1 })).toMatchObject({ ok: false });
    expect(await appr(2, { key: K_ADM, seq: 1, extra: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' }); expect(await appr(2, { key: K_ADM, seq: 'x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect((await st()).byState.RISK_ACCEPTED).toBeUndefined();
    const ok = await appr(2, { key: K_ADM, seq: 1 }); expect(ok.ok, JSON.stringify(ok)).toBe(true); expect(ok.data.statement).toMatch(/Nothing was changed in Jira|nothing was changed in Jira/i);
    d = await st(); expect(adm(d).state).toBe('RISK_ACCEPTED'); expect(d.decisions.find((x: any) => x.key === K_ADM)).toMatchObject({ approved: true, canApprove: false });
    expect(await appr(3, { key: K_ADM, seq: 1 })).toMatchObject({ ok: false, code: 'ALREADY_APPROVED' });
    await dec({ key: K_ADM, outcome: 'ACCEPT_RISK' });                                                               // a NEW decision supersedes: unapproved again, the old approval does not carry over
    expect(adm(await st()).state).toBe('DUE'); expect(await appr(2, { key: K_ADM, seq: 1 })).toMatchObject({ ok: false, code: 'DECISION_SUPERSEDED' });
    expect((await appr(2, { key: K_ADM, seq: 2 })).ok).toBe(true); expect(adm(await st()).state).toBe('RISK_ACCEPTED');
  });
  it('NEGATIVE: a forged or transplanted approval (wrong decision hash, tampered time, approver equal to the decider) is not an approval and is counted invalid; the entitlement stays DUE', async () => {
    const w = journeyWorld(); const call = w.call(1) as any; await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS()));
    await opsRecertSourceModule.resolvers.ft_recertDecide_v1({ payload: { key: K_ADM, outcome: 'ACCEPT_RISK' } }, call); expect((await w.invoke('ft_recertApproveRisk_v1', { key: K_ADM, seq: 1 }, 2)).ok).toBe(true);
    const k = [...w.kv.data.keys()].find((x) => x.includes(':rca:'))!; const good = JSON.parse(JSON.stringify(w.kv.data.get(k)));
    const status = async () => (await w.invoke('ft_recertStatus_v1', {}, 1)).data;
    for (const forged of [{ ...good, decisionHash: 'f'.repeat(64) }, { ...good, approvedAtUtc: '2026-12-09T10:00:00.000Z' }, { ...good, approvedBy: (w.call(1) as any).attribution.storedActor }]) {
      w.kv.data.set(k, forged); const d = await status(); expect(d.rows.find((r: any) => r.key === K_ADM).state, JSON.stringify(forged).slice(0, 40)).toBe('DUE'); expect(d.invalidRecords).toBeGreaterThan(0);
    }
    w.kv.data.set(k, good); expect((await status()).rows.find((r: any) => r.key === K_ADM).state).toBe('RISK_ACCEPTED');
  });
  it('a tampered observation (claims COMPLETE while truncated) is not trusted; keys and classification are registered', async () => {
    const w = journeyWorld(); await collectObservation(w.kv, T0, sourceOf('run-1', GRANTS())); const k = [...w.kv.data.keys()].find((x) => x.includes(':rco:'))!; w.kv.data.set(k, { ...(w.kv.data.get(k) as any), truncated: true }); const l = await loadObservations(w.kv); expect(l.invalid).toBe(1); expect(l.observations).toEqual([]);
    expect(isObservationShape({ ...(buildObservation({ runId: 'r', runContentHash: 'h', observedAtUtc: T0, grantsStatus: 'PARTIAL', projectsFailed: 1, projects: [] })), complete: true })).toBe(false);
    for (const [key, cls] of Object.entries(OPS_RECERT_SOURCE_LAPSE_CLASS)) expect(KEY_LAPSE_CLASS[key], key).toBe(cls); expect(entitlementKeyOf({ projectKey: 'A', permission: 'BROWSE_PROJECTS', holderKind: 'USER_GRANTS_COUNT', holder: null } as never)).toBeNull();
  });
});
