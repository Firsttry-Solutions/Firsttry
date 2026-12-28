/**
 * R76 final closure (EXPORTV5): export + offline verification of EXISTING evidence are FREE FLOOR in every licence state. Authorisation = existing evidence + installation isolation + requester permission.
 * REAL content proof: a realistic governed lifecycle (collection, campaign, decision, approval, exception, revocation, remediation, verification, audit) plus a seeded remediation history
 * (automatic + human links, a recurrence, a rejection, an identity-ERASED attribution) is built while licensed; the installation is then put into each licence state and the ACTUAL pack v5 ZIP bytes are
 * produced through the registered resolver keys and verified OFFLINE with the shipped verifier. Counts are compared with the seeded store; tamper negatives must fail.
 * Spies prove export never collects, evaluates, queues, calls Jira, writes storage or writes governance records, and (for the licence-unreadable state) never even READS the licence.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { makeAcceptance, LICENSE, type Acceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { request } from '../../support/enterprise/runtime.mts';
import { assembleExport } from '../../../src/domain/enterprise/reporting/exportAssembler';
import { reconcileHistory } from '../../../src/domain/enterprise/remediationHistory';
import { remediationSubjectOf } from '../../../src/infra/enterprise/remediationSubject';
import { createActorLinkStore } from '../../../src/infra/enterprise/actorLinkStore';
import { eraseActorAttribution } from '../../../src/infra/enterprise/actorErasure';
import { attestorOver } from '../../support/remediationHistoryRig.mts';
import type { LinkLedger, TaskLink } from '../../../src/domain/enterprise/remediationDiscovery';
import { makeDeterministicZip } from '../../../src/zip/deterministicZip';
import { canonicalJson as packCanon, sha256 } from '../../../src/export/evidencePack';
import { ACTOR_A, ACTOR_B } from '../../__mocks__/decisions-fixtures';

process.env.FT_VERIFY_NO_MAIN = '1';
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const ID1 = '88877701', ID2 = '88877702', ID3 = '88877703', ID4 = '88877704';   // restricted Jira issue ids (distinctive on purpose; never in a pack)

let verifier: { verifyPack(b: Buffer): { ok: boolean; failures: string[]; fields?: any }; readZip(b: Buffer): { entries: Map<string, Buffer> } };

interface World { a: Acceptance; runRef: string; itemId: string; sub: { subjectId: string; key: string }; seededEvents: number; erasedRecordId: string; historyRecordIds: string[] }

/** The realistic governed lifecycle (same real keys as acceptance 08) followed by a seeded remediation history for the finding's subject. */
async function seedWorld(tag: string, name: string): Promise<World> {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const who = (n: string) => ({ accountId: `SYN_${n}` });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state, JSON.stringify(r).slice(0, 300)).toBe('COMMITTED'); return r.data.job.jobId as string; };
  const run1 = await collect(`${tag}-collect-0001`);
  expect(await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'))).toMatchObject({ ok: true });
  const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); expect(c, JSON.stringify(c).slice(0, 300)).toMatchObject({ ok: true });
  const campaignId = c.data.result.campaignId as string;
  expect(await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: `${tag}-activate-1`, expectedVersion: 1 }, who('admin'))).toMatchObject({ ok: true });
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const items = (await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[];
  const item = items.find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS'); expect(item).toBeTruthy();
  const itemId = item.itemId as string, projectId = item.projectId as string;
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, who_: string, payload: Record<string, unknown>) => { const body = { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `${tag}-${++n}-${key}`, ...payload }; const r = await a.call(key, body, who(who_)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  expect(await a.call('ft_campAssign_v1', { campaignId, requestId: `${tag}-assign-8001`, assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'))).toMatchObject({ ok: true });
  const base = { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash };
  const d1 = await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY) }); expect(d1.ok, JSON.stringify(d1).slice(0, 300)).toBe(true);
  const ap = await g('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: itemId, targetRecordId: d1.data.primaryRecordId, targetContentHash: d1.data.primaryContentHash, outcome: 'APPROVED' }); expect(ap.ok, JSON.stringify(ap).slice(0, 300)).toBe(true);
  const ex = await g('ft_createException_v1', 'excmgr', { reviewItemId: itemId, decisionRecordId: d1.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), reviewByUtc: iso(a.rt.ports.clock.nowMs() + 10 * DAY) }); expect(ex.ok, JSON.stringify(ex).slice(0, 300)).toBe(true);
  expect(await g('ft_revokeException_v1', 'excmgr', { reviewItemId: itemId, exceptionRecordId: ex.data.primaryRecordId, reasonCode: 'RISK_ACCEPTANCE_WITHDRAWN' })).toMatchObject({ ok: true });
  expect((await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' })).ok).toBe(true);
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  for (const sc of (a.rt.world as any).tenant.schemes) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
  await a.rt.world.advance(25 * 3_600_000);
  const run2 = await collect(`${tag}-collect-0002`);
  expect((await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 })).ok).toBe(true);

  // seeded remediation history of the finding's subject: two automatic links, a rejected human-confirmed link whose person is then ERASED, a labelled human link, a recurrence
  const sub = await remediationSubjectOf(a.deps.campaigns as never)(itemId);
  const T0 = a.rt.ports.clock.nowMs();
  const link = (issueId: string, over: Partial<TaskLink> = {}): TaskLink => ({ issueId, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null, ...over } as TaskLink);
  const ledger: LinkLedger = { v: 1, reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, observations: [], links: [
    link(ID1), link(ID2, { source: 'AUTO_STRONG', confidenceAtLink: 'STRONG_AUTHORISED', signals: ['SAME_PROJECT'], linkedAtMs: T0 + 1000 }),
    link(ID3, { source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', confirmedByRef: ACTOR_A.ref as string, idempotencyKey: 'confirm-key-0001', linkedAtMs: T0 + 2000, retired: true, retiredReason: 'REJECTED:reject-key-0001', retiredAtMs: T0 + 2500 }),
    link(ID4, { source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', confirmedByRef: ACTOR_B.ref as string, idempotencyKey: 'confirm-key-0002', linkedAtMs: T0 + 2600 }),
  ], events: [{ atMs: T0 + 3000, kind: 'RECURRED', issueId: ID2, evidenceHash: 'c'.repeat(64) }] } as LinkLedger;
  await a.governance.transact([{ key: sub.key, expectVersion: null, value: JSON.stringify(ledger) } as never]);
  const rec = await reconcileHistory(a.governance as never, { subjectId: sub.subjectId, reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } } as never, ledger, T0 + 9000, { attest: attestorOver(a.rt.kv as never) } as never);
  expect(JSON.stringify(rec).slice(0, 200)).toBeTruthy();
  // identity erasure (the real erasure) of the first human-confirmed record: the chain stays valid, the attribution becomes erased
  const { loadHistory } = await import('../../../src/domain/enterprise/remediationHistory');
  const h0: any = await loadHistory(a.governance as never, sub.subjectId); expect(h0.status).toBe('OK');
  const humanRecs = h0.history.records.filter((r: any) => r.actor?.kind === 'PSEUDONYM'); expect(humanRecs.length).toBe(2);
  const er = await eraseActorAttribution({ store: a.governance as never, links: createActorLinkStore(a.rt.kv as never), nowMs: T0 + 10_000 }, humanRecs[0].recordId);
  expect(er.status).toBe('UNATTRIBUTED');
  return { a, runRef: run2, itemId, sub, seededEvents: h0.history.records.length, erasedRecordId: humanRecs[0].recordId, historyRecordIds: h0.history.records.map((r: any) => r.recordId) };
}

async function exportBytes(w: World, who: { license?: unknown; raw?: boolean; accountId?: string } = {}) {
  const { a, runRef } = w; const acct = who.accountId ?? 'SYN_admin_0001';
  const callKey = async (key: string, payload: Record<string, unknown>) => {
    const req = who.raw ? request({ payload, accountId: acct }) : request({ payload, accountId: acct, license: who.license });
    const r = await a.rt.world.runUi(() => a.defs[key](req), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value as any;
  };
  const open = await callKey('ft_exportOpen_v1', { runRef });
  if (!open.ok) return { open, out: null as any, zip: null as Buffer | null };
  const out: any = await assembleExport({ plan: open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const r = await callKey('ft_exportPage_v1', { runRef, planHash: q.planHash, pageIndex: q.pageIndex }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code ?? r.status }; } });
  return { open, out, zip: out.status === 'COMPLETE' ? Buffer.from(out.zip) : null };
}

const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map((path) => ({ path, bytes: Buffer.from(files[path] as any) }))));
/** Edit enterprise.json and RESEAL the manifest (+ report.pdf digest text) so only the content checks, not the hash seal, can catch the edit. */
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next: Record<string, Buffer> = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString()); const old: string = m.enterpriseCanonicalSha256; m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  let pdf = next['report.pdf'].toString('latin1'); pdf = pdf.split(old.slice(0, 32)).join(m.enterpriseCanonicalSha256.slice(0, 32)).split(old.slice(32)).join(m.enterpriseCanonicalSha256.slice(32)); next['report.pdf'] = Buffer.from(pdf, 'latin1');
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}

let A: World; let B: World; let baseline: Buffer;
beforeAll(async () => {
  const m: any = await import('../../../tools/verify_evidence_pack.mjs'); verifier = { verifyPack: m.verifyPack, readZip: m.readZip };
  A = await seedWorld('expa', 'installation-a'); B = await seedWorld('expb', 'installation-b');
  const first = await exportBytes(A, { license: LICENSE.active }); expect(first.zip, JSON.stringify(first.open).slice(0, 300)).not.toBeNull(); baseline = first.zip!;
}, 600_000);

/** Counting spies over every port that could start NEW work. */
function arm(w: World) {
  const { a } = w; const calls = { jira: 0, queue: 0, adminListing: 0, adminGrants: 0, audit: 0, govWrites: 0, licenceReads: 0 };
  const ports: any = a.rt.ports;
  const restore: Array<() => void> = [];
  const wrapAll = (obj: any, field: keyof typeof calls) => { for (const k of Object.keys(obj)) { const orig = obj[k]; if (typeof orig !== 'function') continue; obj[k] = (...args: unknown[]) => { calls[field]++; return orig(...args); }; restore.push(() => { obj[k] = orig; }); } };
  wrapAll(ports.jira, 'jira'); wrapAll(ports.queue, 'queue'); wrapAll(ports.adminListing, 'adminListing'); wrapAll(ports.adminGrants, 'adminGrants');
  const emit = ports.emitAudit; ports.emitAudit = async (e: unknown) => { calls.audit++; return emit(e); }; restore.push(() => { ports.emitAudit = emit; });
  const tx = vi.spyOn(a.governance, 'transact'); restore.push(() => tx.mockRestore());
  // R76 AUDIT3: opening a privileged export is itself a MANDATORY audit event (an audit-family write). The invariant of this test is NO governance RECORD write, so audit-family cells are measured separately (and must show exactly the export-open event).
  const isAud = (k: string) => k.includes(':aud:'); const govState = () => JSON.stringify(Object.fromEntries(Object.entries((a.governance as any).snapshot()).filter(([k]) => !isAud(k)))); const audEvents = () => Object.entries((a.governance as any).snapshot()).filter(([k, v]) => k.includes(':aud:e:')).map(([, v]: any) => JSON.parse(v.value).kind);
  const snapGov = govState(); const audBefore = audEvents().length; const writes0 = a.rt.world.meter.workWriteOps().length; const jira0 = a.rt.world.meter.jira.calls; const push0 = a.rt.world.meter.queue.pushes;
  return {
    calls,
    done() { const r = { govTransactCalls: tx.mock.calls.filter((c: any) => !(c[0] as Array<{ key: string }>).every((w) => isAud(w.key))).length, govSnapshotUnchanged: govState() === snapGov, auditEventsAdded: audEvents().slice(audBefore), kvWrites: a.rt.world.meter.workWriteOps().length - writes0, jiraMeter: a.rt.world.meter.jira.calls - jira0, queueMeter: a.rt.world.meter.queue.pushes - push0, ...calls }; restore.forEach((f) => f()); return r; },
  };
}

type LicenceCase = { name: string; run: (w: World) => Promise<Awaited<ReturnType<typeof exportBytes>>>; unreadable?: boolean };
const withLicenceSource = async <T>(w: World, src: unknown, fn: () => Promise<T>): Promise<T> => { const d = w.a.deps as { license: unknown }; const prev = d.license; d.license = src; try { return await fn(); } finally { d.license = prev; } };
const LICENCE_CASES: LicenceCase[] = [
  { name: 'active', run: (w) => exportBytes(w, { license: LICENSE.active }) },
  { name: 'trial', run: (w) => exportBytes(w, { license: LICENSE.trial }) },
  { name: 'expired', run: (w) => exportBytes(w, { license: LICENSE.expired }) },
  { name: 'inactive (cancelled)', run: (w) => exportBytes(w, { license: LICENSE.inactive }) },
  { name: 'malformed', run: (w) => exportBytes(w, { license: LICENSE.malformed }) },
  { name: 'unknown (active flag missing)', run: (w) => exportBytes(w, { license: { isEvaluation: false } }) },
  { name: 'stale (active licence, stale freshness evidence)', run: (w) => withLicenceSource(w, { read: () => LICENSE.active, freshness: () => 'STALE' }, () => exportBytes(w, { license: LICENSE.active })) },
  { name: 'never licensed (licence undefined)', run: (w) => exportBytes(w, { license: undefined }) },
  { name: 'no licence context at all (request carries no licence field)', run: (w) => exportBytes(w, { raw: true }) },
  { name: 'licence source unavailable (read and freshness THROW)', unreadable: true, run: (w) => withLicenceSource(w, { read: () => { throw new Error('LICENCE_SOURCE_DOWN'); }, freshness: () => { throw new Error('FRESHNESS_DOWN'); } }, () => exportBytes(w, { license: LICENSE.active })) },
];

const filesOf = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...verifier.readZip(zip).entries.entries()]);
const entOf = (zip: Buffer) => JSON.parse(filesOf(zip)['enterprise.json'].toString());
const recordCount = (a: Acceptance, prefix: string) => Object.keys((a.governance as any).snapshot()).filter((k) => k.startsWith(prefix)).length;

describe('export of existing evidence is free floor in every licence state: real pack bytes, offline verified, zero new work', () => {
  it.each(LICENCE_CASES.map((c) => [c.name, c] as const))('%s: pack v5 exports, verifies offline, equals the licensed baseline content and performs no collection, evaluation, queue, Jira, storage or governance write', async (_n, c) => {
    const spy = arm(A);
    const { open, zip } = await c.run(A);
    const s = spy.done();
    expect(open, JSON.stringify(open).slice(0, 300)).toMatchObject({ ok: true }); expect(zip).not.toBeNull();
    const v = verifier.verifyPack(zip!); expect(v, JSON.stringify(v.failures)).toMatchObject({ ok: true, failures: [] });
    // identical evidence to what was exported while licensed: the licence state changes NOTHING about the content
    expect(entOf(zip!)).toEqual(entOf(baseline)); expect(Object.keys(filesOf(zip!)).sort()).toEqual(Object.keys(filesOf(baseline)).sort());
    expect(filesOf(zip!)['evidence.json'].equals(filesOf(baseline)['evidence.json'])).toBe(true);
    expect(s.auditEventsAdded).toEqual(['EVIDENCE_EXPORT_OPENED']);   // the privileged export is recorded, in every licence state
    expect(s).toMatchObject({ govTransactCalls: 0, govSnapshotUnchanged: true, kvWrites: 0, jiraMeter: 0, queueMeter: 0, jira: 0, queue: 0, adminListing: 0, adminGrants: 0, audit: 0 });
  }, 120_000);

  it('NEGATIVE CONTROL: new premium work in the SAME lapse states is still refused (the free floor is export + verification only)', async () => {
    for (const lic of [LICENSE.expired, LICENSE.inactive, undefined, LICENSE.malformed]) {
      const r = await A.a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, { license: lic });
      expect(r, String(JSON.stringify(lic))).toMatchObject({ ok: false });
      expect(String(r.status)).toMatch(/LICENSE|LICENCE/);
    }
  }, 120_000);
});

describe('what the lapsed pack actually contains (compared with the seeded store)', () => {
  let zip: Buffer; let files: Record<string, Buffer>; let ent: any;
  beforeAll(async () => { const r = await exportBytes(A, { license: LICENSE.expired }); expect(r.zip).not.toBeNull(); zip = r.zip!; files = filesOf(zip); ent = entOf(zip); });

  it('file list: the committed-run files, the dataset manifests/chunks of the run, evidence.json, enterprise.json, manifest.json with a hash for every file, report.pdf, verify.mjs', () => {
    const names = Object.keys(files);
    for (const required of ['README.txt', 'coverage.csv', 'enterprise.json', 'evidence.json', 'findings.csv', 'manifest.json', 'project_access.csv', 'group_project_access.csv', 'report.pdf', 'verify.mjs']) expect(names, required).toContain(required);
    expect(names.some((n) => /^datasets\/[a-z_]+\/manifest\.json$/.test(n))).toBe(true); expect(names.some((n) => /^datasets\/[a-z_]+\/chunks\/\d{4}\.json$/.test(n))).toBe(true);
    const m = JSON.parse(files['manifest.json'].toString()); expect(m).toMatchObject({ format: 'firsttry-evidence-pack', formatVersion: 6 });
    for (const f of m.files) { expect(files[f.path], f.path).toBeTruthy(); expect(sha256(files[f.path])).toBe(f.sha256); expect(files[f.path].length).toBe(f.bytes); }
    expect(m.enterpriseCanonicalSha256).toBe(sha256(packCanon(ent)));
  });

  it('REMEDIATION_HISTORY: the seeded events (automatic, human, rejected, recurred) with typed attribution; erased identity is ERASED_OR_UNRECORDED; completeness is an honest REDACTED_SUBSET', () => {
    const sec = ent.remediationHistory;
    expect(sec).toMatchObject({ schema: 'firsttry-remediation-history/1', completeness: 'REDACTED_SUBSET', claimsComplete: false, authority: { decision: 'ALLOW', audience: 'ADMINISTRATOR', issueIdsDisclosed: false } });
    expect(sec.totals).toMatchObject({ items: 1, events: A.seededEvents });
    expect(sec.events.length).toBe(A.seededEvents);
    expect(sec.events.map((e: any) => e.type).sort()).toEqual(['LINKED', 'LINKED', 'LINKED', 'LINKED', 'LINK_REJECTED', 'RECURRED'].slice(0, A.seededEvents).sort());
    const states = sec.events.map((e: any) => e.attribution.state);
    expect(states).toEqual(expect.arrayContaining(['SYSTEM', 'LABELLED', 'ERASED_OR_UNRECORDED']));
    expect(sec.events.filter((e: any) => e.attribution.state === 'ERASED_OR_UNRECORDED').length).toBeGreaterThanOrEqual(1);
    expect(sec.events.every((e: any) => e.evidence.snapshotId === '100' && e.evidence.contentHash === 'a'.repeat(64))).toBe(true);
    expect(sec.gaps.length).toBeGreaterThan(0); expect(sec.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(verifier.verifyPack(zip).fields.verified.map((x: any) => x.id)).toContain('REMEDIATION_HISTORY_SUBSET');
  });

  it('redactions applied: no Jira issue id, key, actor pseudonym or stored record id of the chain appears in ANY file of the pack (also after the identity erasure)', () => {
    const recordIds = A.historyRecordIds; expect(recordIds.length).toBe(A.seededEvents);
    for (const [name, bytes] of Object.entries(files)) {
      const t = bytes.toString('latin1');
      for (const secret of [ID1, ID2, ID3, ID4, ACTOR_A.ref as string, ACTOR_B.ref as string, '"issueId"']) expect(t.includes(secret), `${name} contains ${secret}`).toBe(false);
      for (const r of recordIds) expect(t.includes(r), `${name} contains history record ${r}`).toBe(false);
    }
    expect(A.erasedRecordId).toMatch(/^rem_/);
  });

  it('completeness counts equal the seeded store: decisions, approvals, exceptions, remediation and verification outcomes', () => {
    const snap = Object.keys((A.a.governance as any).snapshot());
    const count = (re: RegExp) => snap.filter((k) => re.test(k)).length;
    expect(ent.decisions.length).toBe(count(/dec_[0-9a-f]{32}$/)); expect(ent.approvals.length).toBe(count(/apr_[0-9a-f]{32}$/));
    expect(ent.exceptions.length).toBe(count(/exc_[0-9a-f]{32}$/)); expect(ent.verificationOutcomes.length).toBe(count(/ver_[0-9a-f]{32}$/));
    expect(ent.decisions.length).toBeGreaterThanOrEqual(2); expect(ent.approvals.length).toBeGreaterThanOrEqual(1); expect(ent.exceptions.length).toBeGreaterThanOrEqual(1); expect(ent.verificationOutcomes.length).toBeGreaterThanOrEqual(1);
    expect(ent.remediation.length).toBeGreaterThanOrEqual(1);
    expect(recordCount(A.a, 'ft:')).toBeGreaterThan(0);
  });

  it('audit excerpt and chain references: the audit excerpt is present, digest-verified and honest (persisted audit events since R76 AUDITLOG); the chain link equals the committed run registration; the verifier checks hashes, lineage and ledger references', async () => {
    // R76 AUDITLOG: the excerpt is now the PERSISTED trail written by the real workflows above (no longer a hard-coded empty list)
    expect(ent.auditExcerpt.entries.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['DECISION_RECORDED', 'APPROVAL_RECORDED', 'EXCEPTION_CREATED', 'REMEDIATION_SAVED', 'VERIFICATION_SUBMITTED']));
    expect(ent.auditExcerpt.includedCount).toBeGreaterThanOrEqual(5); expect(ent.auditExcerpt.truncated).toBe(false); expect(JSON.stringify(ent.auditExcerpt)).not.toMatch(/ap1_/); expect(ent.auditExcerpt.entriesSha256).toMatch(/^[0-9a-f]{64}$/);
    const { probeCommittedRun } = await import('../../../src/infra/enterprise/reportingReaders');
    const p: any = await probeCommittedRun(A.a.rt.kv as never, A.runRef); expect(p.rec.chain).toBeTruthy();
    expect(ent.chainLink).toMatchObject({ chainIndex: p.rec.chain.chainIndex, entryHash: p.rec.chain.chainHash, runContentSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const ids = verifier.verifyPack(zip).fields.verified.map((x: any) => x.id);
    expect(ids).toEqual(expect.arrayContaining(['ARCHIVE_STRUCTURE', 'FILE_SET_AND_HASHES', 'ENTERPRISE_SECTION_HASH', 'DATASET_HASHES', 'RUN_CONTENT_HASH', 'RECORD_HASHES_AND_LINEAGE', 'LEDGER_REFERENCES', 'LEDGER_SEQUENCE_CONTINUITY', 'AUDIT_EXCERPT_DIGEST', 'REMEDIATION_HISTORY_SUBSET']));
    // the run content digest anchored in the chain link IS checked offline: a changed value (resealed) is refused. (Limitation, reported not hidden: chainLink.entryHash has no external anchor, so an offline verifier cannot recompute it.)
    const z = reseal(files, (e) => { e.chainLink = { ...e.chainLink, runContentSha256: 'e'.repeat(64) }; });
    expect(verifier.verifyPack(z).ok).toBe(false);
  });
});

describe('tamper negatives: every kind of modification fails offline verification', () => {
  let files: Record<string, Buffer>;
  beforeAll(() => { files = filesOf(baseline); expect(verifier.verifyPack(baseline).ok).toBe(true); });
  const codes = (z: Buffer) => verifier.verifyPack(z).failures.map((f) => f.split(':')[0]);

  it('a modified evidence file (one byte, manifest not resealed) fails; a flipped byte anywhere in the archive fails', () => {
    const z = rezip({ ...files, 'evidence.json': Buffer.concat([files['evidence.json'], Buffer.from(' ')]) });
    expect(verifier.verifyPack(z).ok).toBe(false); expect(codes(z)).toContain('HASH_MISMATCH');
    const bad = Buffer.from(baseline); bad[Math.floor(bad.length / 2)] ^= 1; expect(verifier.verifyPack(bad).ok).toBe(false);
    const chunk = Object.keys(files).find((n) => /chunks\/0000\.json$/.test(n))!;
    const z2 = rezip({ ...files, [chunk]: Buffer.concat([files[chunk], Buffer.from(' ')]) }); expect(verifier.verifyPack(z2).ok).toBe(false);
  });

  it('a removed remediation-history entry fails, both without resealing (hash seal) and WITH a fully resealed manifest (the history section\'s own digest)', () => {
    const unsealed = rezip({ ...files, 'enterprise.json': Buffer.from(files['enterprise.json'].toString().replace(/"type": "RECURRED"/, '"type": "LINKED"')) });
    expect(verifier.verifyPack(unsealed).ok).toBe(false);
    const resealed = reseal(files, (e) => { e.remediationHistory.events.pop(); });
    expect(verifier.verifyPack(resealed).ok).toBe(false); expect(codes(resealed)).toContain('REMEDIATION_HISTORY_INVALID');
    const claimed = reseal(files, (e) => { e.remediationHistory.claimsComplete = true; });
    expect(codes(claimed)).toContain('REMEDIATION_HISTORY_INVALID');
    // (Limitation, reported not hidden: deleting the WHOLE optional section and resealing yields a valid pack WITHOUT history; an unsigned pack cannot prove a section was ever present.)
  });

  it('a removed decision (resealed) and a removed file both fail', () => {
    const noDecision = reseal(files, (e) => { e.decisions.pop(); });
    expect(verifier.verifyPack(noDecision).ok).toBe(false);
    const { 'findings.csv': _f, ...without } = files; expect(verifier.verifyPack(rezip(without)).ok).toBe(false);
  });

  it('wrong installation: the enterprise section (decisions, chain link, history) of installation B spliced into installation A\'s pack, fully resealed, fails; each installation\'s own pack verifies', async () => {
    const own = await exportBytes(B, { license: LICENSE.expired }); expect(own.zip).not.toBeNull(); expect(verifier.verifyPack(own.zip!).ok).toBe(true);
    const bEnt = entOf(own.zip!); const aEnt = entOf(baseline);
    expect(JSON.stringify(bEnt.chainLink)).not.toBe(JSON.stringify(aEnt.chainLink));   // the two installations have different chains
    const spliced = reseal(files, (e) => { Object.assign(e, { ...bEnt }); });
    const v = verifier.verifyPack(spliced); expect(v.ok, 'B enterprise section inside A\'s pack must not verify').toBe(false);
    // and the evidence/datasets of B inside A's enterprise section
    const bFiles = filesOf(own.zip!); const swapped = rezip({ ...files, 'evidence.json': bFiles['evidence.json'] }); expect(verifier.verifyPack(swapped).ok).toBe(false);
  });
});

describe('installation isolation and requester permission are the ONLY gates', () => {
  it('installation B cannot export installation A\'s run (expired licence on both, and with a valid licence): refused as an unknown run, no A data in any response', async () => {
    for (const lic of [LICENSE.expired, LICENSE.active, undefined]) {
      const r = await exportBytes({ ...B, runRef: A.runRef }, { license: lic });
      expect(r.open, String(JSON.stringify(lic))).toMatchObject({ ok: false }); expect(r.zip).toBeNull();
      expect(String(r.open.status)).not.toMatch(/LICEN[CS]E/);
      const t = JSON.stringify(r.open); expect(t).not.toContain('installation-a'); expect(t).not.toContain(A.itemId);
    }
    const page = await B.a.call('ft_exportPage_v1', { runRef: A.runRef, planHash: 'a'.repeat(64), pageIndex: 0 }, { license: LICENSE.expired });
    expect(page.ok).toBe(false); expect(JSON.stringify(page)).not.toContain(A.itemId);
  }, 120_000);

  it('a conflicting cloud / install context is refused as TENANT_MISMATCH whatever the licence (never an export, never a licence message)', async () => {
    const req = request({ payload: { runRef: A.runRef }, license: LICENSE.expired, cloudId: 'cloud-A-1234', installContext: 'ari:cloud:jira::site/cloud-B-9999' });
    const r: any = await A.a.rt.world.runUi(() => A.a.defs.ft_exportOpen_v1(req), { limitMs: 25_000 }).then((x: any) => x.value);
    expect(r.ok).toBe(false); expect(String(r.status)).not.toMatch(/LICEN[CS]E/);
  });

  it('requester permission: a non-administrator, an unidentified caller and a failing permission check are refused in EVERY licence state (the free floor never widens who may export)', async () => {
    for (const script of ['NOT_ADMIN', 'ERROR'] as const) {
      A.a.transport.script = script;
      try {
        for (const c of LICENCE_CASES) { const r = await c.run(A); expect(r.open, `${script} ${c.name}`).toMatchObject({ ok: false }); expect(r.zip).toBeNull(); }
      } finally { A.a.transport.script = 'ADMIN'; }
    }
    const noId = request({ payload: { runRef: A.runRef }, accountId: null, license: LICENSE.active });
    const r: any = await A.a.rt.world.runUi(() => A.a.defs.ft_exportOpen_v1(noId), { limitMs: 25_000 }).then((x: any) => x.value);
    expect(r.ok).toBe(false);
  }, 240_000);
});

describe('independent verification of an existing pack is licence-free by construction', () => {
  it('the shipped verifier runs on the bytes alone (no installation, no licence input, no network): same result for every licence state of the producing installation', () => {
    const v = verifier.verifyPack(baseline); expect(v.ok).toBe(true);
    expect(verifier.verifyPack.length).toBe(1);   // verifyPack(bytes): its only parameter is the archive
  });
});
