/**
 * R76f queue / continuation policy through the REAL runtime (harness world + real pump, job store, consumer entry): the pump mints the durable original authorisation only from FRESH active evidence; the
 * consumer (whose context may carry no licence: UNVERIFIED) continues a job only under that authorisation and refuses everything else with a visible reason, no Jira call and no write.
 * Evidence states are SIMULATED (the harness injects LicenceEvidence); no hosted API response and no production evidence is claimed.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';
import { createScheduledHandler } from '../../../../src/enterprise/scheduled';
import { createConsumerEntry } from '../../../../src/enterprise/consumer';
import { buildCollectionRuntime, handleWakeDelivery, type CollectionPorts } from '../../../../src/infra/enterprise/collectionRuntime';
import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';
import { authorisationBinding } from '../../../../src/domain/enterprise/collection/queuedAuthorisation';
import { requestCollection } from '../../../../src/domain/enterprise/collection/admission';
import type { LicenceEvidence } from '../../../../src/domain/enterprise/licenceFreshness';

const ACTIVE = { active: true, isEvaluation: false }; const TRIAL = { active: true, isEvaluation: true };
const ev = (raw: unknown, status: LicenceEvidence['status'] = 'FRESH', source: LicenceEvidence['source'] = 'PLATFORM_CONTEXT'): LicenceEvidence => ({ raw, status, source, observedAtMs: null, anomalies: [] });
const E = {
  ACTIVE: ev(ACTIVE), TRIAL: ev(TRIAL), OBSERVED: ev(ACTIVE, 'FRESH', 'INSTALLATION_OBSERVATION'), STALE: ev(ACTIVE, 'STALE', 'INSTALLATION_OBSERVATION'),
  MISSING: { raw: undefined, status: 'MISSING', source: 'NONE', observedAtMs: null, anomalies: ['x'] } as LicenceEvidence, UNAVAILABLE: { raw: undefined, status: 'UNAVAILABLE', source: 'NONE', observedAtMs: null, anomalies: ['x'] } as LicenceEvidence,
  INACTIVE: ev({ active: false }), EXPIRED: ev({ active: false, subscriptionEndDate: '2020-01-01T00:00:00Z' }), MALFORMED: ev({ active: 'yes' }), NEVER: ev(undefined),
};
const optIn = (rt: Runtime) => rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
const withEvidence = (rt: Runtime, e: LicenceEvidence, over: Partial<CollectionPorts> = {}): CollectionPorts => ({ ...rt.ports, licenseRaw: e.raw, licenceEvidence: e, ...over });
async function pumpWith(rt: Runtime, e: LicenceEvidence) { const h = createScheduledHandler(() => withEvidence(rt, e)); const out: any = await rt.world.runAsync(() => h({}, { cloudId: 'x' }), { limitMs: 55_000 }); expect(out.status).toBe('COMPLETED'); return out.value as { outcome: string; admission: string | null }; }
const activeJob = async (rt: Runtime) => { const j = await rt.store.listActiveJobs(10); expect(j.length).toBe(1); return j[0]; };
async function admitted(e: LicenceEvidence = E.ACTIVE) { const rt = makeRuntime(); await optIn(rt); const r = await pumpWith(rt, e); expect(r).toMatchObject({ outcome: 'RAN', admission: 'ACCEPTED' }); return { rt, job: await activeJob(rt) }; }
const deliver = async (rt: Runtime, e: LicenceEvidence, job: { jobId: string; seq: number }, over: Partial<CollectionPorts> = {}) => {
  const rtm = buildCollectionRuntime(withEvidence(rt, e, over), { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' });
  const out: any = await rt.world.runAsync(() => handleWakeDelivery(rtm, wakeFor(job as never)), { limitMs: 55_000 }); expect(out.status, out.error?.message).toBe('COMPLETED'); return out.value as { report: unknown; dropped: string | null };
};
const tamper = async (rt: Runtime, job: any, patch: Record<string, unknown>, drop: string[] = []) => { const next: any = { ...job, ...patch, seq: job.seq + 1 }; for (const k of drop) delete next[k]; const r = await rt.store.casJob(job.seq, next); expect(r.ok, JSON.stringify(r)).toBe(true); return next; };

describe('PUMP: NEW_PREMIUM admission mints the original authorisation only from FRESH active evidence', () => {
  it.each([['platform context', E.ACTIVE, 'PLATFORM_CONTEXT'], ['trial', E.TRIAL, 'PLATFORM_CONTEXT'], ['installation observation', E.OBSERVED, 'INSTALLATION_OBSERVATION']] as const)('%s: the stored job carries a scoped, bound authorisation with its provenance', async (_n, e, src) => {
    const { job } = await admitted(e); const a = (job as any).authorisation;
    expect(a).toMatchObject({ v: 1, class: 'NEW_PREMIUM', operation: 'SCHEDULED_COLLECTION', collectionKind: job.collectionKind, evidenceSource: src });
    expect(a.binding).toBe(authorisationBinding({ tenantSlot: job.tenantSlot, slotStartUtc: (job.trigger as any).slotStartUtc, collectionKind: job.collectionKind, authorisedAtMs: a.authorisedAtMs, continuationLimit: a.continuationLimit }));
  });
  it.each([['STALE', E.STALE, 'RAN'], ['MISSING', E.MISSING, 'UNLICENSED'], ['UNAVAILABLE', E.UNAVAILABLE, 'UNLICENSED'], ['INACTIVE', E.INACTIVE, 'UNLICENSED'], ['EXPIRED', E.EXPIRED, 'UNLICENSED'], ['MALFORMED', E.MALFORMED, 'UNLICENSED'], ['NEVER', E.NEVER, 'UNLICENSED']] as const)('%s: no job, no Jira call, no queue push', async (_n, e, outcome) => {
    const rt = makeRuntime(); await optIn(rt); const r = await pumpWith(rt, e);
    expect(r.outcome).toBe(outcome); expect(r.admission).toBeNull(); expect(rt.jobKeys()).toEqual([]); expect(rt.world.meter.jira.calls).toBe(0); expect(rt.world.meter.queue.pushes).toBe(0);
  });
  it('hostile admission: a SCHEDULED request without an authorisation is refused even with a LICENSED entitlement value', async () => {
    const rt = makeRuntime(); await optIn(rt); const b = buildCollectionRuntime(rt.ports, { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    const res: any = await rt.world.runAsync(() => requestCollection(b.admission('SCHEDULED_APP'), { source: 'SCHEDULED', scheduleKey: 'collect-v1', slotStartUtc: '2026-12-08T03:00:00Z', collectionKind: 'SHALLOW', entitlement: 'LICENSED', authorisation: null }), { limitMs: 25_000 });
    expect(res.value).toMatchObject({ status: 'REFUSED_UNLICENSED' }); expect(rt.jobKeys()).toEqual([]);
  });
});

describe('CONSUMER: decision per evidence state for an authorised job (a queue context may carry no licence)', () => {
  it.each([['ACTIVE', E.ACTIVE], ['TRIAL', E.TRIAL], ['installation observation', E.OBSERVED], ['STALE', E.STALE], ['MISSING (absent context)', E.MISSING], ['UNAVAILABLE', E.UNAVAILABLE]] as const)('%s: bounded continuation proceeds', async (_n, e) => {
    const { rt, job } = await admitted(); const out = await deliver(rt, e, job); expect(out.dropped).toBeNull(); expect(out.report).not.toBeNull();
  });
  it.each([['INACTIVE (revoked)', E.INACTIVE, 'REFUSED_LICENCE_INACTIVE'], ['EXPIRED', E.EXPIRED, 'REFUSED_LICENCE_EXPIRED'], ['MALFORMED', E.MALFORMED, 'REFUSED_LICENCE_MALFORMED'], ['never licensed', E.NEVER, 'REFUSED_LICENCE_UNDEFINED']] as const)('%s: refused with a visible reason, no Jira call, the durable job untouched', async (_n, e, code) => {
    const { rt, job } = await admitted(); const calls = rt.world.meter.jira.calls; const out = await deliver(rt, e, job);
    expect(out).toMatchObject({ report: null, dropped: code }); expect(rt.world.meter.jira.calls).toBe(calls); expect((await rt.store.getJob(job.jobId))!.seq).toBe(job.seq);
  });
});

describe('CONSUMER: hostile jobs (replay, scope expansion, cross-installation, indefinite continuation, no authorisation)', () => {
  it('NEW_PREMIUM can never start in the consumer: a scheduled job without an original authorisation is refused in EVERY licence state, including ACTIVE', async () => {
    const { rt, job } = await admitted(); await tamper(rt, job, {}, ['authorisation']); const j = (await rt.store.getJob(job.jobId))!;
    for (const e of [E.ACTIVE, E.TRIAL, E.OBSERVED, E.STALE, E.MISSING, E.UNAVAILABLE]) expect(await deliver(rt, e, j), JSON.stringify(e.status)).toMatchObject({ report: null, dropped: 'REFUSED_NO_AUTHORISATION' });
    expect(rt.world.meter.jira.calls).toBe(0);
  });
  it('cross-installation: the same wake delivered in another installation is refused', async () => {
    const { rt, job } = await admitted(); expect(await deliver(rt, E.ACTIVE, job, { tenantSlot: 't_runtime_tenant_b' })).toMatchObject({ report: null, dropped: 'REFUSED_INSTALLATION_MISMATCH' });
  });
  it('a stored authorisation with a raised limit or a moved authorisation time (scope / limit expansion) no longer verifies', async () => {
    const a = await admitted(); await tamper(a.rt, a.job, { authorisation: { ...(a.job as any).authorisation, continuationLimit: 99_999 } });
    expect(await deliver(a.rt, E.ACTIVE, (await a.rt.store.getJob(a.job.jobId))!)).toMatchObject({ dropped: 'REFUSED_BINDING_INVALID' });
    const b = await admitted(); await tamper(b.rt, b.job, { authorisation: { ...(b.job as any).authorisation, authorisedAtMs: 1 } });
    expect(await deliver(b.rt, E.ACTIVE, (await b.rt.store.getJob(b.job.jobId))!)).toMatchObject({ dropped: 'REFUSED_BINDING_INVALID' });
  });
  it('authorisation for another operation scope (an administrator-style kind) does not verify', async () => {
    const a = await admitted(); await tamper(a.rt, a.job, { authorisation: { ...(a.job as any).authorisation, collectionKind: (a.job as any).collectionKind === 'FULL' ? 'SHALLOW' : 'FULL' } });
    expect(await deliver(a.rt, E.ACTIVE, (await a.rt.store.getJob(a.job.jobId))!)).toMatchObject({ dropped: 'REFUSED_SCOPE_MISMATCH' });
  });
  it('indefinite continuation: a job past its chain-push limit is refused; the limit itself is the last allowed', async () => {
    const a = await admitted(); const lim = (a.job as any).authorisation.continuationLimit;
    const j1 = await tamper(a.rt, a.job, { chainPushes: lim }); expect((await deliver(a.rt, E.ACTIVE, j1)).dropped).toBeNull();
    const b = await admitted(); const j2 = await tamper(b.rt, b.job, { chainPushes: lim + 1 }); expect(await deliver(b.rt, E.ACTIVE, j2)).toMatchObject({ dropped: 'REFUSED_CONTINUATION_LIMIT' });
  });
  it('replay: once the job is terminal, a duplicate wake changes nothing and makes no Jira call, whatever the evidence', async () => {
    const { rt, job } = await admitted(); await rt.drain();
    const done = (await rt.store.getJob(job.jobId))!; expect(done.terminalReason, 'the harness drained the job to a terminal state').not.toBeNull();
    const calls = rt.world.meter.jira.calls;
    for (const k of Object.keys(E)) { const out = await deliver(rt, (E as any)[k], { jobId: job.jobId, seq: done.seq - 1 }); if (out.dropped === null) expect(['DROPPED', 'STALE', 'NOT_DUE', 'HANDED_TO_PUMP'], k).toContain((out.report as any).outcome); }
    expect(rt.world.meter.jira.calls).toBe(calls); expect((await rt.store.getJob(job.jobId))!.seq).toBe(done.seq);
  });
  it('an administrator job is still never executable in the queue (unchanged)', async () => {
    const rt = makeRuntime(); await optIn(rt); const m = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'req-valid-0001', collectionKind: 'SHALLOW' }); expect((m as any).ok).toBe(true);
    const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length); const j = (await rt.store.getJob(id))!; expect(j.contextKind).toBe('ADMIN_INITIATED'); expect(await deliver(rt, E.ACTIVE, j)).toMatchObject({ report: null, dropped: 'ADMIN_JOB_NOT_EXECUTABLE_IN_QUEUE' });
  });
});

describe('CONSUMER ENTRY and RETRY path (createConsumerEntry): each delivery is decided again on its own evidence', () => {
  const entry = (rt: Runtime, e: LicenceEvidence) => createConsumerEntry(() => withEvidence(rt, e), { retry: (o: { retryAfterSeconds: number }) => ({ retry: { retryAfterSec: o.retryAfterSeconds } }) } as never);
  const run = async (rt: Runtime, e: LicenceEvidence, job: any, attempt = 1) => { const out: any = await rt.world.runAsync(() => entry(rt, e)({ payload: wakeFor(job), retryContext: { retryCount: attempt - 1 } } as never, { cloudId: 'x' }), { limitMs: 55_000 }); expect(out.status).toBe('COMPLETED'); };
  it.each([['INACTIVE', E.INACTIVE], ['EXPIRED', E.EXPIRED], ['MALFORMED', E.MALFORMED], ['NEVER', E.NEVER]] as const)('revoked between the first delivery and its retry (%s): the retry makes no Jira call and changes nothing', async (_n, bad) => {
    const { rt, job } = await admitted(); await rt.world.advance(20 * 60_000);
    await run(rt, E.ACTIVE, job, 1); const calls = rt.world.meter.jira.calls; const seq = (await rt.store.getJob(job.jobId))!.seq;
    const cur = (await rt.store.getJob(job.jobId))!;
    if (cur.state === 'COMMITTED' || cur.terminalReason !== null) return;   // finished within the first delivery: nothing left to retry
    await run(rt, bad, cur, 2); expect(rt.world.meter.jira.calls).toBe(calls); expect((await rt.store.getJob(job.jobId))!.seq).toBe(seq);
  });
  it('absent context (the platform supplies no licence) and no authorisation: the entry refuses (no Jira call)', async () => {
    const { rt, job } = await admitted(); await tamper(rt, job, {}, ['authorisation']); const j = (await rt.store.getJob(job.jobId))!; const calls = rt.world.meter.jira.calls;
    await run(rt, E.MISSING, j); await run(rt, E.UNAVAILABLE, j, 2); expect(rt.world.meter.jira.calls).toBe(calls); expect((await rt.store.getJob(job.jobId))!.seq).toBe(j.seq);
  });
  it('absent context WITH the original authorisation: the bounded continuation proceeds (the job was authorised under fresh active evidence)', async () => {
    const { rt, job } = await admitted(); await rt.world.advance(20 * 60_000); await run(rt, E.MISSING, job); const after = (await rt.store.getJob(job.jobId))!; expect(after.seq, 'the delivery was executed (the job advanced), not dropped').toBeGreaterThan(job.seq);
  });
});
