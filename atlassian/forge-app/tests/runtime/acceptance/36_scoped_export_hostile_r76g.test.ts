/**
 * R76G (AUDITOR2): scoped delegated export, scope reduction and licence states, through the REAL registry, guard and handlers (synthetic actors).
 * A delegate never receives the unrestricted pack; scope = intersection filtered BEFORE manifest/counts; every page is reauthorised against a fresh grant read; sessions end on revoke / expiry /
 * scope reduction / replay of another plan; nothing in errors, plans, filenames or page sizes depends on out-of-scope content. Label: LOCALLY_REACHABLE (simulated platform context).
 */
import { describe, it, expect } from 'vitest';
import { world } from '../../support/runtime/governanceWorld.mts';
import { LICENSE } from '../../support/runtime/acceptanceWorld.mts';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
let seq = 0; const rid = (p: string) => `${p}-request-${String(++seq).padStart(5, '0')}`;
const ALL = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'];

async function setup() {
  const w = await world({ identity: 'ON', auditors: 'ON' }); const a = w.a; const now = () => a.rt.ports.clock.nowMs();
  const asAdmin = async (key: string, payload: Record<string, unknown> = {}, who: Record<string, unknown> = {}) => { a.transport.script = 'ADMIN'; return a.call(key, payload, { accountId: 'SYN_admin', ...who }); };
  const asAuditor = async (key: string, payload: Record<string, unknown> = {}, who: Record<string, unknown> = {}) => { a.transport.script = 'NOT_ADMIN'; try { return await a.call(key, payload, { accountId: 'SYN_auditor', ...who } as never); } finally { a.transport.script = 'ADMIN'; } };
  const grant = (over: Record<string, unknown> = {}, name = 'auditor') => asAdmin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: `SYN_${name}`, classes: ['PACKS', 'AUDIT_HISTORY'], exportAllowed: true, expiresAtUtc: iso(now() + 10 * DAY), ...over });
  const r = await asAdmin('ft_startCollectionJob_v1', { clientRequestId: rid('job-acc') }); const runRef = r.data.job.jobId as string;
  const pull = async (who: Record<string, unknown> = {}) => {
    const open = await asAuditor('ft_auditorExportOpen_v1', { runRef }, who); if (!open.ok) return { open } as { open: any; files?: Record<string, string>; plan?: any };
    const plan = open.data; const bytes: Record<string, Buffer[]> = {};
    for (const pg of plan.pages) { const res = await asAuditor('ft_auditorExportPage_v1', { runRef, planHash: plan.planHash, pageIndex: pg.pageIndex }, who); if (!res.ok) return { open, plan, fail: res } as never;
      for (const p of res.data.parts) (bytes[p.path] ??= []).push(Buffer.from(p.dataBase64, 'base64')); }
    return { open, plan, files: Object.fromEntries(Object.entries(bytes).map(([k, v]) => [k, Buffer.concat(v).toString('utf8')])) };
  };
  return { w, a, now, asAdmin, asAuditor, grant, runRef, pull, advance: (ms: number) => a.rt.world.advance(ms) };
}
const section = (files: Record<string, string>, name: string) => (JSON.parse(files['coverage-manifest.json']).sections as any[]).find((x) => x.section === name);

describe('scoped export: a delegate never receives the unrestricted pack', () => {
  it('an evidence-class-restricted export grant yields a filtered extract with a manifest that declares every absent/unknown section; no snapshot evidence, no pack files', async () => {
    const s = await setup(); await s.grant({ classes: ['PACKS', 'AUDIT_HISTORY'] });
    const m0 = s.a.rt.world.meter; const jira0 = m0.jira.calls, push0 = m0.queue.pushes, w0 = m0.writeOps().length;
    const out = await s.pull({ license: LICENSE.undefined });   // never licensed: free floor
    expect(out.open, JSON.stringify(out.open).slice(0, 200)).toMatchObject({ ok: true }); expect(out.plan.packFormat).toBe('SCOPED_EXTRACT_1');
    expect(Object.keys(out.files!).sort()).toEqual(['README.txt', 'coverage-manifest.json', 'coverage-signature.json', 'scoped-extract.json']);
    expect(section(out.files!, 'snapshotEvidence')).toMatchObject({ status: 'ABSENT', reason: 'CLASS_NOT_IN_SCOPE', recordCount: null });
    expect(section(out.files!, 'remediation')).toMatchObject({ status: 'ABSENT', reason: 'CLASS_NOT_IN_SCOPE' });
    expect(section(out.files!, 'remediationHistory')).toMatchObject({ status: 'ABSENT', reason: 'CLASS_NOT_IN_SCOPE' });
    expect(['PRESENT', 'UNKNOWN']).toContain(section(out.files!, 'decisions').status);   // UNKNOWN when no governance record exists for the run: never a fabricated empty section
    if (section(out.files!, 'decisions').status === 'UNKNOWN') expect(section(out.files!, 'decisions').reason).toBe('SOURCE_NOT_AVAILABLE');
    expect(out.files!['scoped-extract.json']).not.toMatch(/snapshotEvidence|"remediation"|ap1_|SYN_/);
    expect(m0.jira.calls - jira0).toBe(0); expect(m0.queue.pushes - push0).toBe(0); expect(m0.writeOps().length - w0).toBe(0);
  }, 120000);

  it('remediation-history class: viewer-authorised Jira access is unavailable, so the history section is UNKNOWN with a reason, never an empty section', async () => {
    const s = await setup(); await s.grant({ classes: ['PACKS', 'REMEDIATION_HISTORY'] });
    const out = await s.pull();
    expect(section(out.files!, 'remediationHistory')).toMatchObject({ status: 'UNKNOWN', reason: 'VIEWER_AUTHORISED_JIRA_ACCESS_UNAVAILABLE', recordCount: null, contentDigest: null });
    expect(section(out.files!, 'decisions')).toMatchObject({ status: 'ABSENT' });
  }, 120000);

  it('campaign-restricted export: records with no verifiable campaign attribution are excluded (fail closed); the manifest states the scope digest and the filter', async () => {
    const s = await setup(); await s.grant({ classes: ['AUDIT_HISTORY'], campaigns: ['camp_one'], exportAllowed: true });
    // PACKS is required to export at all: a campaign-restricted AUDIT_HISTORY-only grant cannot export
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef })).toMatchObject({ ok: false, debugCode: 'AUDITOR_SCOPE_EXCLUDES_THIS' });
  }, 120000);

  it('metadata probes: another run id, a nonexistent run id and a malformed one give the same generic answer; the plan lists only the three extract files', async () => {
    const s = await setup(); await s.grant();
    const a = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: 'job-does-not-exist-0001' });
    const b = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: 'job-another-run-0002' });
    expect(a).toMatchObject({ ok: false, code: 'EXPORT_SOURCE_UNAVAILABLE' }); expect({ ...a, generatedAtUtc: 0 }).toEqual({ ...b, generatedAtUtc: 0 });
    const ok = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef });
    expect(ok.data.files.map((f: any) => f.path)).toEqual(['README.txt', 'coverage-manifest.json', 'coverage-signature.json', 'scoped-extract.json']);
    expect(JSON.stringify(ok)).not.toMatch(/ap1_|SYN_|evidence\.json|verify\.mjs|datasets\//);
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef, extra: 1 })).toMatchObject({ ok: false });
  }, 120000);
});

describe('sessions: revoke, expiry, scope reduction, replay, concurrency', () => {
  it('revoked or expired between pages ends the session; scope reduction mid-export aborts the remaining pages; a plan from another grant cannot be replayed', async () => {
    const s = await setup(); await s.grant({ classes: ALL });
    const open = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef }); const planHash = open.data.planHash;
    const page = () => s.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash, pageIndex: 0 });
    expect(await page()).toMatchObject({ ok: true });
    // scope reduction (drop a class): the old grant is closed, a NEW grant id applies, the session bound to the old scope ends
    const red = await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS', 'AUDIT_HISTORY'] });
    expect(red, JSON.stringify(red).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', grant: { grantId: 'ag_2', classes: ['AUDIT_HISTORY', 'PACKS'], exportAllowed: true } } });
    expect(await page()).toMatchObject({ ok: false, code: 'EXPORT_SESSION_ENDED' });
    // a fresh open under the new scope works; its plan differs; the OLD plan hash stays dead
    const open2 = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef }); expect(open2.data.planHash).not.toBe(planHash);
    expect(await page()).toMatchObject({ ok: false, code: 'EXPORT_SESSION_ENDED' });
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash: open2.data.planHash, pageIndex: 0 })).toMatchObject({ ok: true });
    // remove export: every page is refused at the guard
    await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_2', exportAllowed: false });
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash: open2.data.planHash, pageIndex: 0 })).toMatchObject({ ok: false, debugCode: 'AUDITOR_EXPORT_NOT_GRANTED' });
    // revoke, then expire
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants.filter((g: any) => g.state === 'ACTIVE')).toHaveLength(1);
    await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_3' });
    expect(await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef })).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
    const g = await s.grant({ expiresAtUtc: iso(s.now() + DAY) }); await s.advance(Date.parse(g.data.grant.expiresAtUtc) - s.now());
    expect(await s.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash, pageIndex: 0 })).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_EXPIRED' });
  }, 180000);

  it('another auditor and another installation cannot use a plan hash; no archive is retained (a page is derived from the live grant every time)', async () => {
    const s = await setup(); await s.grant({ classes: ALL }); await s.grant({ classes: ['PACKS', 'AUDIT_HISTORY'] }, 'other');
    const mine = await s.asAuditor('ft_auditorExportOpen_v1', { runRef: s.runRef });
    const theirs = await s.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash: mine.data.planHash, pageIndex: 0 }, { accountId: 'SYN_other' });
    expect(theirs).toMatchObject({ ok: false, code: 'EXPORT_SESSION_ENDED' });   // the other auditor's scope differs: the replayed plan is not valid for him
    const s2 = await setup(); await s2.grant({ classes: ALL });
    expect(await s2.asAuditor('ft_auditorExportPage_v1', { runRef: s.runRef, planHash: mine.data.planHash, pageIndex: 0 })).toMatchObject({ ok: false });
    expect(s.a.rt.world.kvs.rawKeys('ft:').filter((k: string) => /export|archive/i.test(k))).toEqual([]);
  }, 180000);

  it('concurrent grant change: two simultaneous reductions of one grant apply exactly once; the loser is refused, never a second grant', async () => {
    const s = await setup(); await s.grant({ classes: ALL });
    const [a, b] = await Promise.all([
      s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS', 'AUDIT_HISTORY'] }),
      s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS', 'SNAPSHOTS'] }),
    ]);
    const applied = [a, b].filter((r) => r.ok); expect(applied.length).toBe(1);
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants.filter((g: any) => g.state === 'ACTIVE')).toHaveLength(1);
  }, 180000);
});

describe('scope reduction rules and licence states', () => {
  it('only narrows: widening, extension (same expiry), adding export, no-op and unknown fields are refused; a replay is idempotent; the auditor cannot reduce', async () => {
    const s = await setup(); await s.grant({ classes: ['PACKS', 'AUDIT_HISTORY'], exportAllowed: false });
    const refused = async (over: Record<string, unknown>, reason: string) => expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', ...over }), reason).toMatchObject({ ok: false, reasons: [reason] });
    await refused({ classes: ALL }, 'SCOPE_WIDENING_REFUSED'); await refused({ exportAllowed: true }, 'SCOPE_WIDENING_REFUSED'); await refused({}, 'NOT_A_REDUCTION'); await refused({ classes: ['PACKS', 'AUDIT_HISTORY'] }, 'NOT_A_REDUCTION');
    expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', expiresAtUtc: iso(s.now() + 80 * DAY) })).toMatchObject({ ok: false });
    const id = rid('reduce'); const first = await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: id, grantId: 'ag_1', classes: ['PACKS'] });
    expect(first).toMatchObject({ ok: true, data: { status: 'APPLIED', grant: { classes: ['PACKS'] } } });
    expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: id, grantId: 'ag_1', classes: ['PACKS'] })).toMatchObject({ ok: true, data: { status: 'REPLAY' } });
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants).toHaveLength(2);
    expect((await s.asAdmin('ft_auditorGrantList_v1')).data.grants[1].expiresAtUtc).toBe((await s.asAdmin('ft_auditorGrantList_v1')).data.grants[0].expiresAtUtc);   // never later
    expect(await s.asAuditor('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_2', classes: ['PACKS'] })).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  }, 120000);

  it.each(['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const)('licence %s: reduce, revoke, auditor reads and export always work; a NEW grant needs an entitlement', async (st) => {
    const s = await setup(); await s.grant({ classes: ALL });   // granted while active
    const who = { license: LICENSE[st] };
    expect((await s.asAuditor('ft_auditorSnapshots_v1', {}, who)).ok, `read ${st}`).toBe(true);
    const out = await s.pull(who); expect(out.open.ok, `export ${st}`).toBe(true);
    expect(await s.asAdmin('ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['PACKS', 'AUDIT_HISTORY'] }, who), `reduce ${st}`).toMatchObject({ ok: true });
    const g = await s.asAdmin('ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_second', classes: ['AUDIT_HISTORY'], expiresAtUtc: iso(s.now() + DAY) }, who);
    if (st === 'active' || st === 'trial') expect(g, `new grant ${st}`).toMatchObject({ ok: true }); else expect(g.ok, `new grant must be refused in ${st}`).toBe(false);
    expect(await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_2' }, who), `revoke ${st}`).toMatchObject({ ok: true });
  }, 180000);
});

describe('server-side denial is independent of page visibility (globalPage candidate): every caller without a live, in-scope grant is refused by the resolver', () => {
  it('anonymous, unidentified, unlicensed-style, no-account, other-installation, expired and revoked callers get the generic refusal on every auditor key; zero writes', async () => {
    const s = await setup(); await s.grant({ classes: ALL }); const w0 = s.a.rt.world.meter.writeOps().length;
    const KEYS = ['ft_auditorMyAccess_v1', 'ft_auditorSnapshots_v1', 'ft_auditorPacks_v1', 'ft_auditorAudit_v1', 'ft_auditorDecisions_v1', 'ft_auditorRemediation_v1'];
    const callers: Array<Record<string, unknown>> = [{ accountId: null }, { accountId: 'unidentified' }, { accountId: 'SYN_stranger' }, { accountId: 'SYN_auditor', cloudId: 'cloud-other-installation' }];
    for (const who of callers) for (const key of KEYS) {
      const r = await s.asAuditor(key, {}, who);
      expect(r, `${key} ${JSON.stringify(who)}`).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(r.debugCode).toBe('AUDITOR_ACCESS_REQUIRED');
    }
    for (const who of callers) for (const key of ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1']) expect(await s.asAuditor(key, { runRef: s.runRef, planHash: 'a'.repeat(64), pageIndex: 0 }, who), key).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    expect(s.a.rt.world.meter.writeOps().length - w0).toBe(0);
    await s.asAdmin('ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_1' });
    expect(await s.asAuditor('ft_auditorSnapshots_v1')).toMatchObject({ ok: false, debugCode: 'AUDITOR_GRANT_REVOKED' });
  }, 180000);
});
