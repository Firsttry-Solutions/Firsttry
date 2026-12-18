/** R77: configurable raw-evidence retention: domain verdicts, the enforced holder and the writers/readers that follow it, the loader's fail-safe, and ft_evidenceRetention_v1 through the real registry. LOCALLY_REACHABLE only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import { evaluateEvidenceOption, historicalCoverage, evidenceCoverage, PLATFORM_JIRA_AUDIT_LOG, validateEvidenceRecord } from '../../src/domain/enterprise/evidenceRetention';
import { evidenceRawDays, withEvidenceRetention } from '../../src/domain/enterprise/evidenceTtl';
import { claimText } from '../../src/domain/enterprise/retentionCoverage';
import { ttlFor, TTL_CLASSES } from '../../src/domain/enterprise/storageKeys';
import { resolveRetentionPolicy } from '../../src/domain/enterprise/retention';
import { isPastRetention } from '../../src/infra/retention';
import { createInMemoryEvidenceRetentionStore, loadEvidenceRetention, runWithEvidenceRetention } from '../../src/infra/enterprise/evidenceRetentionStore';
import { projectEffective } from '../../src/domain/enterprise/auditRetention';

const DAY = 86_400_000;

describe('domain', () => {
  it('options: 90/180/365 enforceable; 366-730 UNSATISFIABLE with the truthful 365; below 90, above 730, fractions and other values INVALID', () => {
    for (const d of [90, 180, 365]) expect(evaluateEvidenceOption(d)).toEqual({ status: 'ENFORCEABLE', days: d });
    expect(evaluateEvidenceOption(730)).toEqual({ status: 'UNSATISFIABLE', requestedDays: 730, truthfulDays: 365, reason: 'PLATFORM_TTL_CEILING_365' }); expect(evaluateEvidenceOption(366).status).toBe('UNSATISFIABLE');
    for (const [v, reason] of [[89, 'BELOW_DEFAULT'], [731, 'ABOVE_REQUEST_MAX'], [1.5, 'NOT_A_WHOLE_NUMBER'], ['180', 'NOT_A_WHOLE_NUMBER'], [null, 'NOT_A_WHOLE_NUMBER'], [120, 'NOT_AN_OFFERED_OPTION']] as const) expect(evaluateEvidenceOption(v)).toEqual({ status: 'INVALID', reason });
    expect(validateEvidenceRecord({ seq: 1, days: 730, changedAtUtc: null }).ok).toBe(false); expect(validateEvidenceRecord({ seq: 1, days: 180, changedAtUtc: null, x: 1 }).ok).toBe(false);
  });
  it('point-in-time coverage: the history index caps daily collection at 100 days; unknown cadence is an upper bound with UNKNOWN certainty; gaps make it PARTIAL; the platform log is documented, never verified', () => {
    expect(historicalCoverage({ configuredDays: 365, cadenceDays: 1, gapDays: 0 })).toMatchObject({ effectiveDays: 100, bindingLimit: 'HISTORY_INDEX_CAP', certainty: 'COMPLETE' });
    expect(historicalCoverage({ configuredDays: 365, cadenceDays: 7, gapDays: 0 })).toMatchObject({ effectiveDays: 365, bindingLimit: 'TTL' });
    expect(historicalCoverage({ configuredDays: 180, cadenceDays: null, gapDays: null })).toMatchObject({ effectiveDays: 180, effectiveIsUpperBound: true, certainty: 'UNKNOWN' });
    expect(historicalCoverage({ configuredDays: 90, cadenceDays: 1, gapDays: 4 }).certainty).toBe('PARTIAL');
    expect(claimText(historicalCoverage({ configuredDays: 365, cadenceDays: 1, gapDays: 0 }))).toMatch(/about 100 days \(configured 365 days; limited by HISTORY_INDEX_CAP\)/);
    expect(claimText(historicalCoverage({ configuredDays: 180, cadenceDays: null, gapDays: null }))).toMatch(/at most 180 days.*Completeness is unknown/);
    expect(PLATFORM_JIRA_AUDIT_LOG).toMatchObject({ kind: 'PLATFORM_AUDIT_LOG', effectiveDays: 180, basis: 'DOCUMENTED_PLATFORM', certainty: 'UNKNOWN' }); expect(claimText(PLATFORM_JIRA_AUDIT_LOG)).toMatch(/kept by Atlassian, not FirstTry/);
    expect(claimText(evidenceCoverage(90))).toBe('Raw evidence: about 90 days.');
  });
  it('an unsatisfiable AUDIT proposal is flagged with the computed value: 365 days with a 1,000 cap at an xl rate keeps about 10 days, not 365', () => {
    expect(projectEffective({ ttlDays: 365, cap: 1000 }, 99.9)).toMatchObject({ effectiveDays: 10, bindingLimit: 'CAP', satisfiesTtl: false, isUpperBound: false });
    expect(projectEffective({ ttlDays: 365, cap: 20000 }, 4.4)).toMatchObject({ effectiveDays: 364, bindingLimit: 'TTL', satisfiesTtl: true });
    expect(projectEffective({ ttlDays: 365, cap: 5000 }, null)).toMatchObject({ isUpperBound: true, satisfiesTtl: null });
  });
});

describe('the invocation-scoped retention: every raw-evidence writer and reader follows it, working data does not', () => {
  it('default 90 is unchanged everywhere; a 180 scope moves chunks, checkpoints, the legacy window and the classifier together; other RAW_90D families stay 90; nothing outlives the scope', () => {
    expect(evidenceRawDays()).toBe(90); expect(ttlFor('DATASET_CHUNK').value).toBe(90); expect(resolveRetentionPolicy().ok && (resolveRetentionPolicy() as any).value.rawDays).toBe(90);
    withEvidenceRetention(180, () => {
      expect(ttlFor('DATASET_CHUNK')).toEqual({ unit: 'DAYS', value: 180 }); expect(ttlFor('RUN_CHECKPOINT').value).toBe(180);
      for (const wd of ['JOB_ENTITY', 'ERASURE_JOB'] as const) expect(ttlFor(wd).value, wd).toBe(90);   // working data and the pseudonym-bearing erasure cell are NOT lengthened (privacy)
      expect(TTL_CLASSES.RAW_90D.value).toBe(90);
      expect((resolveRetentionPolicy() as any).value.rawDays).toBe(180);
      const now = Date.UTC(2026, 11, 1); expect(isPastRetention(now - 100 * DAY, now)).toBe(false); expect(isPastRetention(now - 181 * DAY, now)).toBe(true);
    });
    expect(evidenceRawDays()).toBe(90); expect(ttlFor('DATASET_CHUNK').value).toBe(90);
  });
  it('an invalid value never lengthens anything: 730, 89, NaN and strings are carried as 90', () => {
    for (const bad of [730, 89, NaN, '180', null, 1.5, undefined]) expect(withEvidenceRetention(bad, () => evidenceRawDays())).toBe(90);
  });
  it('the loader returns the stored value; a missing, corrupt or throwing store yields 90 and says unreadable; there is no cache, so a changed setting is read at once', async () => {
    const st = createInMemoryEvidenceRetentionStore({ seq: 1, days: 365, changedAtUtc: null });
    expect(await loadEvidenceRetention(st)).toEqual({ days: 365, readable: true }); expect(evidenceRawDays()).toBe(90);   // loading enforces nothing by itself
    await st.compareAndSet(1, { seq: 2, days: 180, changedAtUtc: null }); expect((await loadEvidenceRetention(st)).days).toBe(180);
    st.corrupt(); expect(await loadEvidenceRetention(st)).toEqual({ days: 90, readable: false });
    expect(await loadEvidenceRetention({ read: async () => { throw new Error('boom'); } })).toEqual({ days: 90, readable: false });
    expect(await loadEvidenceRetention(undefined)).toEqual({ days: 90, readable: true });
  });
  it('runWithEvidenceRetention opens the scope from the stored setting and reuses an enclosing scope (no second read)', async () => {
    let reads = 0; const st = { read: async () => { reads++; return { seq: 1, days: 365 as number, changedAtUtc: null }; } };
    const seen = await runWithEvidenceRetention(st, async () => { const outer = evidenceRawDays(); const inner = await runWithEvidenceRetention(st, async () => evidenceRawDays()); return [outer, inner]; });
    expect(seen).toEqual([365, 365]); expect(reads).toBe(1); expect(evidenceRawDays()).toBe(90);
  });
  it('HOSTILE: two interleaved invocations with different retention settings (180 and 365) and an unscoped third never see each other\'s value, across awaits, timers and nested promises', async () => {
    const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const probe = async (name: string, hold: number) => { const seen: number[] = []; seen.push(evidenceRawDays()); await tick(hold); seen.push(ttlFor('DATASET_CHUNK').value); await Promise.all([tick(1).then(() => seen.push(evidenceRawDays())), (async () => { await tick(hold / 2); seen.push(evidenceRawDays()); })()]); seen.push(ttlFor('RUN_CHECKPOINT').value); return { name, seen }; };
    const a = runWithEvidenceRetention({ read: async () => ({ seq: 1, days: 180, changedAtUtc: null }) }, () => probe('A', 9));
    const b = runWithEvidenceRetention({ read: async () => ({ seq: 1, days: 365, changedAtUtc: null }) }, () => probe('B', 3));
    const c = probe('C-unscoped', 5);
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(new Set(ra.seen)).toEqual(new Set([180])); expect(new Set(rb.seen)).toEqual(new Set([365])); expect(new Set(rc.seen)).toEqual(new Set([90]));
    expect(evidenceRawDays()).toBe(90);
  });
  it('HOSTILE: an unreadable setting in one invocation (default 90) does not disturb a concurrent 365 invocation, and a failing handler leaves no scope behind', async () => {
    const tick = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const bad = runWithEvidenceRetention({ read: async () => { throw new Error('STORED_EVIDENCE_RETENTION_CORRUPT'); } }, async () => { await tick(4); return evidenceRawDays(); });
    const good = runWithEvidenceRetention({ read: async () => ({ seq: 2, days: 365, changedAtUtc: null }) }, async () => { await tick(2); return evidenceRawDays(); });
    expect(await Promise.all([bad, good])).toEqual([90, 365]);
    await expect(runWithEvidenceRetention({ read: async () => ({ seq: 2, days: 365, changedAtUtc: null }) }, async () => { throw new Error('handler failed'); })).rejects.toThrow('handler failed');
    expect(evidenceRawDays()).toBe(90);
  });
});

describe('ft_evidenceRetention_v1 through the real registry', () => {
  const a0 = () => makeAcceptance({ identity: 'ON', evidenceRetention: true });
  const call = (a: ReturnType<typeof a0>, p: Record<string, unknown>, ...lic: unknown[]) => { a.transport.script = 'ADMIN'; return a.call('ft_evidenceRetention_v1', p, { accountId: 'SYN_admin', license: lic.length > 0 ? lic[0] : LICENSE.active } as never); };
  const kinds = async (a: ReturnType<typeof a0>) => { const au = a.deps.audit as NonNullable<typeof a.deps.audit>; const pg: any = await au.page({ tenantId: (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string, limit: 100 }); return pg.records.map((r: any) => r.kind); };
  it('GET: default 90, the offered options, computed coverage texts per cadence and the documented platform log; records nothing', async () => {
    const a = a0(); const r = await call(a, { action: 'GET' });
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { settings: { days: 90 }, seq: 0, enforcedDays: 90, options: { offered: [90, 180, 365], platformCeilingDays: 365 }, coverage: { evidenceText: 'Raw evidence: about 90 days.' } } });
    expect(r.data.coverage.historical.map((h: any) => h.cadence)).toEqual(['DAILY', 'EVERY_2_DAYS', 'WEEKLY', 'MONTHLY']); expect(r.data.coverage.platformAuditLogText).toMatch(/Atlassian, not FirstTry/); expect(await kinds(a)).toEqual([]);
  });
  it('a 730-day request is refused with the truthful computed value, in every licence state, and nothing changes', async () => {
    const a = a0();
    for (const lic of [LICENSE.active, LICENSE.expired, LICENSE.undefined]) for (const action of ['PREVIEW', 'SET']) {
      const r = await call(a, action === 'SET' ? { action, days: 730, expectedSeq: 0 } : { action, days: 730 }, lic);
      expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: false, code: 'RETENTION_UNSATISFIABLE', requestedDays: 730, truthful: { effectiveDays: 365, kind: 'EVIDENCE' } }); expect(r.message).toMatch(/at most 365 days/);
    }
    expect((await call(a, { action: 'GET' })).data.seq).toBe(0); expect(await kinds(a)).toEqual([]);
  });
  it('an INCREASE needs entitlement, then the cost acknowledgement, then the privacy acknowledgement; a REDUCTION needs nothing and works in every licence state; every SET is a mandatory audit event', async () => {
    const a = a0();
    for (const lic of [LICENSE.expired, LICENSE.inactive, LICENSE.undefined, LICENSE.malformed]) expect(await call(a, { action: 'SET', days: 180, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }, lic)).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_ENTITLEMENT', status: 'LICENSE_REQUIRED' });
    expect(await call(a, { action: 'SET', days: 180, expectedSeq: 0 })).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT' });
    expect(await call(a, { action: 'SET', days: 180, expectedSeq: 0, acknowledgeProjectedCost: true })).toMatchObject({ ok: false, code: 'INCREASE_NEEDS_PRIVACY_ACKNOWLEDGEMENT' });
    expect((await call(a, { action: 'GET' })).data.settings.days).toBe(90);
    expect(await call(a, { action: 'SET', days: 365, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }, LICENSE.trial)).toMatchObject({ ok: true, data: { status: 'APPLIED', change: 'INCREASE', settings: { days: 365 }, seq: 1 } });
    for (const lic of [LICENSE.expired, LICENSE.inactive, LICENSE.undefined, LICENSE.malformed]) { const b = a0(); await call(b, { action: 'SET', days: 365, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true }); expect(await call(b, { action: 'SET', days: 180, expectedSeq: 1 }, lic), String(lic)).toMatchObject({ ok: true, data: { status: 'APPLIED', change: 'REDUCTION', settings: { days: 180 } } }); expect(await kinds(b)).toEqual(['EVIDENCE_RETENTION_CHANGED', 'EVIDENCE_RETENTION_CHANGED']); }
  });
  it('PREVIEW states the change class, the privacy consequences and the computed reach per cadence (daily reaches 100 days at 365); stale version, unknown fields, bad options and non-administrators are refused', async () => {
    const a = a0(); const p = await call(a, { action: 'PREVIEW', days: 365 });
    expect(p).toMatchObject({ ok: true, data: { proposal: { change: 'INCREASE', needsPrivacyAcknowledgement: true, needsCostAcknowledgement: true } } }); expect(p.data.proposal.privacy.join(' ')).toMatch(/names/);
    expect(p.data.proposal.historical[0].coverage).toMatchObject({ effectiveDays: 100, bindingLimit: 'HISTORY_INDEX_CAP' }); expect(p.data.proposal.historical[2].coverage).toMatchObject({ effectiveDays: 365 });
    expect(await call(a, { action: 'SET', days: 180, expectedSeq: 5, acknowledgeProjectedCost: true, acknowledgePrivacy: true })).toMatchObject({ ok: false, code: 'STALE_VIEW' });
    expect(await call(a, { action: 'SET', days: 120, expectedSeq: 0 })).toMatchObject({ ok: false, code: 'DAYS_INVALID' });
    expect(await call(a, { action: 'SET', days: 180, expectedSeq: 0, accountId: 'x' })).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    a.transport.script = 'NOT_ADMIN'; expect((await a.call('ft_evidenceRetention_v1', { action: 'SET', days: 180, expectedSeq: 0 }, { accountId: 'SYN_user' } as never)).ok).toBe(false);
  });
  it('without the setting store the default is enforced and a SET is refused', async () => {
    const a = makeAcceptance({ identity: 'ON', evidenceRetention: true }); (a.deps as any).evidenceRetention = undefined;
    expect(await call(a, { action: 'SET', days: 365, expectedSeq: 0, acknowledgeProjectedCost: true, acknowledgePrivacy: true })).toMatchObject({ ok: false, code: 'RETENTION_STORE_UNAVAILABLE' });
  });
});

describe('ft_auditRetention_v1: an unsatisfiable age limit is refused with the truthful computed value', () => {
  it('366-730 days: RETENTION_UNSATISFIABLE with the effective value the cap would really give; PREVIEW of a satisfiable proposal reports `projected`', async () => {
    const a = makeAcceptance({ identity: 'ON', auditRetention: true }); a.transport.script = 'ADMIN';
    const c = (p: Record<string, unknown>) => a.call('ft_auditRetention_v1', p, { accountId: 'SYN_admin', license: LICENSE.active } as never);
    for (const [action, extra] of [['PREVIEW', {}], ['SET', { expectedSeq: 0 }]] as const) {
      const r = await c({ action, ttlDays: 730, cap: 5000, ...extra }); expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: false, code: 'RETENTION_UNSATISFIABLE', requestedTtlDays: 730, truthful: { effectiveDays: 364, isUpperBound: true } }); expect(r.message).toMatch(/at most 365 days/);
    }
    const p = await c({ action: 'PREVIEW', ttlDays: 365, cap: 1000 }); expect(p.data.proposal.projected).toMatchObject({ bindingLimit: 'NONE_OBSERVED', isUpperBound: true });
    expect((await c({ action: 'GET' })).data.seq).toBe(0);
  });
});
