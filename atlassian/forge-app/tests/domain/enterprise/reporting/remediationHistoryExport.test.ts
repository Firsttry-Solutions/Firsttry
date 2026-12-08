/**
 * R75: AUTHORISED remediation history in the evidence pack. Real history chains (R74 reconcileHistory over an in-memory GovernanceStore), the real read adapter, the real pack
 * builder and the real bundled verifier. Hostile: restricted ids never present, authority revoked, tampered subset, subset presented as complete, typed gaps, isolation, attribution, size.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { webcrypto } from 'node:crypto';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { reconcileHistory as reconcileRaw, historyHeadKey } from '../../../../src/domain/enterprise/remediationHistory';
import { ledgerKey, type LinkLedger, type TaskLink } from '../../../../src/domain/enterprise/remediationDiscovery';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { makeDeterministicZip } from '../../../../src/zip/deterministicZip';
import { canonicalJson as packCanon, sha256 } from '../../../../src/export/evidencePack';
import { buildPackV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { exportOpen, exportPage, type ExportSource } from '../../../../src/domain/enterprise/reporting/exportProtocol';
import { assembleExport, type Hasher } from '../../../../src/domain/enterprise/reporting/exportAssembler';
import { GAP_CODES, MAX_ISSUE_READ_CHECKS, assembleHistoryInput, verifyHistorySection, type ExporterAuthority, type KeyedHash } from '../../../../src/domain/enterprise/reporting/remediationHistoryExport';
import { createRemediationHistoryReader } from '../../../../src/infra/enterprise/remediationHistoryReader';
import type { Capability } from '../../../../src/domain/enterprise/sharedContracts';
import { generateTenant } from '../../../support/scale/index.mts';
import { packInput, itemId, A1, T_NOW } from '../../../support/reporting/fixtures.mts';
import { ACTOR_A, T0 } from '../../../__mocks__/decisions-fixtures';

const ITEMS: string[] = [];
vi.mock('../../../../src/infra/enterprise/decisionPorts', async (orig) => ({ ...(await orig<any>()), nextItemIds: async () => ({ ids: [...ITEMS], next: null }) }));

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer) => { ok: boolean; failures: string[]; fields?: any };
let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
beforeAll(async () => { const m: any = await import('../../../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip; });

const tenant = generateTenant('small');
const ID1 = '88877701', ID2 = '88877702', ID3 = '88877703';          // restricted Jira issue ids (distinctive on purpose)
const SECRET_KEY = 'SECRET-4711', SECRET_SUMMARY = 'Payroll breach';  // never stored; asserted absent anyway
const RUN = 'run_lane4_001';
const keyedA: KeyedHash = { hmacSha256Hex: (m) => createHmac('sha256', 'install-A-secret').update(m).digest('hex') };
const keyedB: KeyedHash = { hmacSha256Hex: (m) => createHmac('sha256', 'install-B-secret').update(m).digest('hex') };
const link = (issueId: string, over: Partial<TaskLink> = {}): TaskLink => ({ issueId, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null, ...over } as TaskLink);
const ledger = (id: string, links: TaskLink[], events: LinkLedger['events'] = [], projectId = '10002'): LinkLedger => ({ v: 1, reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, links, observations: [], events });
const histItem = (id: string, projectId = '10002') => ({ subjectId: id, reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
/** R75: a person's pseudonym is bound at anchoring time by an attestor (production: the erasable actor link); here an in-memory one. */
const reconcileHistory = (st: any, it: any, l: any, n: number) => reconcileRaw(st, { subjectId: it.reviewItemId, ...it }, l, n, { attest: { async bind(recordId: string) { return recordId.slice(4, 36); } } });
const LEDGER_MAIN = (id: string) => ledger(id, [
  link(ID1), link(ID2, { source: 'AUTO_STRONG', confidenceAtLink: 'STRONG_AUTHORISED', signals: ['SAME_PROJECT'], linkedAtMs: T0 + 1000 }),
  link(ID3, { source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', confirmedByRef: ACTOR_A.ref as string, idempotencyKey: 'confirm-key-0001', linkedAtMs: T0 + 2000, retired: true, retiredReason: 'REJECTED:reject-key-0001', retiredAtMs: T0 + 2500 }),
], [{ atMs: T0 + 3000, kind: 'RECURRED', issueId: ID2, evidenceHash: 'c'.repeat(64) }]);

const allow = (caps: Capability[], extra: Partial<ExporterAuthority> = {}): ExporterAuthority => ({ authorize: (c) => (caps.includes(c) ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }), ...extra });
const ADMIN: Capability[] = ['EXPORT_EVIDENCE', 'VIEW_EVIDENCE'];
const reader = (s: InMemoryGovernanceStore) => createRemediationHistoryReader({ governance: s, campaigns: {} as any, nowMs: () => Date.parse(T_NOW) });
async function seed(id = itemId(2)) { const s = new InMemoryGovernanceStore(); ITEMS.length = 0; ITEMS.push(id); await reconcileHistory(s, histItem(id), LEDGER_MAIN(id), T0 + 9000); return s; }

const hist = async (s: InMemoryGovernanceStore, a: ExporterAuthority, keyed: KeyedHash | null = keyedA, runId = RUN) => assembleHistoryInput({ port: reader(s), authority: a, keyed, runId });
function packWith(h: Awaited<ReturnType<typeof assembleHistoryInput>>) {
  const s = packInput(tenant); const r = buildPackV5({ ...s.input, enterprise: { ...s.input.enterprise, remediationHistory: h } }, s.run.reader);
  if (!r.ok) throw new Error(r.errors.join()); return r.value;
}
const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: Buffer.from(files[path] as any) }))));
function reseal(files: Record<string, Buffer>, edit: (ent: any) => void): Buffer {
  const ent = JSON.parse(files['enterprise.json'].toString()); edit(ent);
  const next = { ...files, 'enterprise.json': Buffer.from(JSON.stringify(ent, null, 2) + '\n') };
  const m = JSON.parse(files['manifest.json'].toString()); const old: string = m.enterpriseCanonicalSha256; m.enterpriseCanonicalSha256 = sha256(packCanon(ent));
  let pdf = next['report.pdf'].toString('latin1'); pdf = pdf.split(old.slice(0, 32)).join(m.enterpriseCanonicalSha256.slice(0, 32)).split(old.slice(32)).join(m.enterpriseCanonicalSha256.slice(32)); next['report.pdf'] = Buffer.from(pdf, 'latin1');
  m.files = m.files.map((f: any) => (next[f.path] ? { ...f, bytes: next[f.path].length, sha256: sha256(next[f.path]) } : f));
  return rezip({ ...next, 'manifest.json': Buffer.from(JSON.stringify(m, null, 2) + '\n') });
}
const codes = (z: Buffer) => verify(z).failures.map(f => f.split(':')[0]);

describe('what the pack now contains', () => {
  it('carries linkage, rejection, recurrence, evidence refs and references to the pack decisions / verified corrections; verifies; says it is a subset', async () => {
    const h = await hist(await seed(), allow(ADMIN)); const p = packWith(h);
    const r = verify(p.zip); expect(r).toMatchObject({ ok: true, failures: [] });
    const sec = JSON.parse(p.files['enterprise.json'].toString()).remediationHistory;
    expect(sec).toMatchObject({ completeness: 'REDACTED_SUBSET', claimsComplete: false, totals: { items: 1, events: 5 }, authority: { decision: 'ALLOW', audience: 'ADMINISTRATOR', issueIdsDisclosed: false } });
    expect(sec.events.map((e: any) => e.type)).toEqual(['LINKED', 'LINKED', 'LINKED', 'LINK_REJECTED', 'RECURRED']);
    expect(sec.events.every((e: any) => e.evidence.snapshotId === '100' && e.evidence.contentHash === 'a'.repeat(64))).toBe(true);
    expect(sec.items[0].packRecordRefs.map((x: any) => x.list).sort()).toEqual(['decisions', 'remediation', 'verificationOutcomes']);
    expect(sec.items[0].sourceHeadRef).toMatch(/^hr1_/); expect(sec.source.setRef).toMatch(/^[0-9a-f]{64}$/);
    expect(r.fields.verified.map((x: any) => x.id)).toContain('REMEDIATION_HISTORY_SUBSET');
    expect(r.fields.notVerified.map((x: any) => x.id)).toContain('REMEDIATION_HISTORY_COMPLETENESS');
    expect(sec.gaps.map((g: any) => g.code)).toEqual([...GAP_CODES]);
    expect(verifyHistorySection(sec)).toEqual([]);
  });
  it('a pack without the section is unchanged and reports no history fields', () => {
    const s = packInput(tenant); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error();
    expect(JSON.parse(r.value.files['enterprise.json'].toString()).remediationHistory).toBeUndefined();
    expect(verify(r.value.zip).fields.verified.map((x: any) => x.id)).not.toContain('REMEDIATION_HISTORY_SUBSET');
  });
});

describe('hostile: restricted identifiers never leave', () => {
  it('no issue id, key, summary or actor pseudonym appears anywhere in any file of the pack (default: no fresh issue read)', async () => {
    const s = await seed(); const p = packWith(await hist(s, allow(ADMIN)));
    for (const [name, bytes] of Object.entries(p.files)) { const t = bytes.toString('latin1'); for (const x of [ID1, ID2, ID3, SECRET_KEY, SECRET_SUMMARY, ACTOR_A.ref as string, '"issueId"']) expect(t.includes(x), `${name} contains ${x}`).toBe(false); }
    expect(JSON.stringify(s.snapshot())).not.toContain(SECRET_KEY);
  });
  it('record ids and content hashes of the internal chain are not exported (an id-bearing hash is guessable)', async () => {
    const s = await seed(); const sec = JSON.parse(packWith(await hist(s, allow(ADMIN))).files['enterprise.json'].toString()).remediationHistory;
    const chain = JSON.stringify(s.snapshot()); const rid = [...chain.matchAll(/rem_[0-9a-f]{32}/g)].map(m => m[0]);
    expect(rid.length).toBeGreaterThan(0); for (const x of rid) expect(JSON.stringify(sec)).not.toContain(x);
  });
  it('an issue id is disclosed ONLY for an issue the exporter freshly may read; others stay pseudonymous; reads are bounded', async () => {
    const s = await seed(); const asked: string[] = [];
    const h = await hist(s, allow(ADMIN, { canReadIssue: async (id) => { asked.push(id); if (id === ID2) return true; if (id === ID3) throw new Error('jira down'); return false; } }));
    const sec = JSON.parse(packWith(h).files['enterprise.json'].toString()).remediationHistory;
    const disclosed = sec.events.filter((e: any) => 'issueId' in e); expect(disclosed.map((e: any) => e.issueId)).toEqual([ID2, ID2]);
    expect(sec.authority.issueIdsDisclosed).toBe(true); expect(sec.gaps.find((g: any) => g.code === 'ISSUE_ID_WITHHELD')).toMatchObject({ events: 3 });
    expect(asked.sort()).toEqual([ID1, ID2, ID3]);                       // each distinct id asked once
    expect(JSON.stringify(sec)).not.toContain(ID1); expect(JSON.stringify(sec)).not.toContain(ID3);
    expect(verify(packWith(h).zip).ok).toBe(true);
    // bound
    let n = 0; const s2 = new InMemoryGovernanceStore(); const id = itemId(2); ITEMS.length = 0; ITEMS.push(id);
    const many = ledger(id, Array.from({ length: MAX_ISSUE_READ_CHECKS + 20 }, (_, i) => link(String(500000 + i), { linkedAtMs: T0 + i })));
    await reconcileHistory(s2, histItem(id), { ...many, links: many.links.slice(0, 120) }, T0 + 99999);
    await hist(s2, allow(ADMIN, { canReadIssue: async () => { n++; return true; } }));
    expect(n).toBeLessThanOrEqual(MAX_ISSUE_READ_CHECKS);
  });
  it('the same issue has the same reference across its events and a DIFFERENT one in another run or installation; without a secret it is a pack-local ordinal', async () => {
    const s = await seed();
    const a = JSON.parse(packWith(await hist(s, allow(ADMIN), keyedA, 'run_aaaaaaaa')).files['enterprise.json'].toString()).remediationHistory.events;
    const a2 = JSON.parse(packWith(await hist(s, allow(ADMIN), keyedA, 'run_aaaaaaaa')).files['enterprise.json'].toString()).remediationHistory.events;
    const b = JSON.parse(packWith(await hist(s, allow(ADMIN), keyedA, 'run_bbbbbbbb')).files['enterprise.json'].toString()).remediationHistory.events;
    const c = JSON.parse(packWith(await hist(s, allow(ADMIN), keyedB, 'run_aaaaaaaa')).files['enterprise.json'].toString()).remediationHistory.events;
    const refs = (e: any[]) => e.map(x => x.issueRef);
    expect(refs(a)).toEqual(refs(a2)); expect(refs(a)[1]).toBe(refs(a)[4]);          // the recurred issue (ID2) is linkable inside the pack
    expect(refs(b)[1]).not.toBe(refs(a)[1]); expect(refs(c)[1]).not.toBe(refs(a)[1]);
    const o = JSON.parse(packWith(await hist(s, allow(ADMIN), null)).files['enterprise.json'].toString()).remediationHistory;
    expect(o.pseudonyms.mode).toBe('PACK_LOCAL_ORDINAL'); expect(o.events.map((e: any) => e.issueRef)).toEqual(['Issue 1', 'Issue 2', 'Issue 3', 'Issue 3', 'Issue 2']);
    expect(o.items[0].sourceHeadRef).toBeNull();
  });
});

describe('authority is the exporter\'s CURRENT authority', () => {
  it('revoked: EXPORT_EVIDENCE denied now -> nothing is read, no event, gap is UNKNOWN (null), the pack still verifies and says it is a subset', async () => {
    const s = await seed(); const spy = vi.spyOn(reader(s), 'load'); const port = reader(s); const load = vi.fn(port.load.bind(port));
    const h = await assembleHistoryInput({ port: { load }, authority: allow(['VIEW_EVIDENCE']), keyed: keyedA, runId: RUN });
    expect(load).not.toHaveBeenCalled(); spy.mockRestore();
    const p = packWith(h); const sec = JSON.parse(p.files['enterprise.json'].toString()).remediationHistory;
    expect(sec).toMatchObject({ authority: { decision: 'DENIED', audience: 'NONE' }, totals: { items: 0, events: 0 } });
    expect(sec.gaps.find((g: any) => g.code === 'OMITTED_NOT_AUTHORISED')).toMatchObject({ items: null, events: null });
    expect(verify(p.zip).ok).toBe(true);
  });
  it('re-decided on every call: authority granted at "generation" and revoked before the page is served yields a different (redacted) result; a throwing decision is a denial', async () => {
    const s = await seed(); let granted = true;
    const a: ExporterAuthority = { authorize: (c) => (granted ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }) };
    const first = await hist(s, a); granted = false; const second = await hist(s, a);
    expect(first.items.length).toBe(1); expect(second.items.length).toBe(0); expect(second.authority.decision).toBe('DENIED');
    const boom = await hist(s, { authorize: () => { throw new Error('x'); } }); expect(boom.authority.decision).toBe('DENIED');
  });
  it('a non-administrator exporter sees only projects it may see now; the rest is counted as omitted (no project id, no item)', async () => {
    const s = await seed();
    const none = await hist(s, allow(['EXPORT_EVIDENCE'], { projects: { visible: async () => false } }));
    expect(none.items).toEqual([]); expect(none.gaps.OMITTED_PROJECT_NOT_VISIBLE).toEqual({ items: 1, events: 5 });
    const noPorts = await hist(s, allow(['EXPORT_EVIDENCE'])); expect(noPorts.items).toEqual([]);
    const some = await hist(s, allow(['EXPORT_EVIDENCE'], { projects: { visible: async (p) => p === '10002' } })); expect(some.items.length).toBe(1); expect(some.authority.audience).toBe('PROJECT_SCOPED');
    expect(JSON.stringify(packWith(none).files['enterprise.json'].toString())).not.toContain('10002"');
  });
});

describe('subset integrity: tamper, completeness claims', () => {
  let files: Record<string, Buffer>;
  beforeAll(async () => { files = packWith(await hist(await seed(), allow(ADMIN))).files; });
  const tamper = (edit: (h: any) => void) => reseal(files, (ent) => edit(ent.remediationHistory));
  it('one byte changed in the subset without resealing: the enterprise hash fails', () => {
    const z = rezip({ ...files, 'enterprise.json': Buffer.from(files['enterprise.json'].toString().replace('"RECURRED"', '"LINKED"')) });
    expect(codes(z)).toEqual(expect.arrayContaining(['HASH_MISMATCH', 'ENTERPRISE_HASH_MISMATCH']));
  });
  it('a resealed edit of an event fails the subset\'s OWN digest', () => { expect(codes(tamper((h) => { h.events[0].type = 'RECURRED'; }))).toContain('REMEDIATION_HISTORY_INVALID'); });
  it('the subset cannot be presented as complete: flipping the declaration (even with a fixed digest) is refused', () => {
    const z = tamper((h) => { h.claimsComplete = true; const { contentSha256: _d, ...rest } = h; h.contentSha256 = sha256(packCanon(rest)); });
    expect(codes(z)).toContain('REMEDIATION_HISTORY_INVALID');
    const z2 = tamper((h) => { h.completeness = 'COMPLETE'; });
    expect(codes(z2)).toContain('REMEDIATION_HISTORY_INVALID');
  });
  it('dropping the subset limitation notice, a gap row, an event, or adding an undeclared issue id / restricted field is refused', () => {
    expect(codes(reseal(files, (e) => { e.coverageLimitations = e.coverageLimitations.filter((l: any) => l.id !== 'REMEDIATION_HISTORY_REDACTED_SUBSET'); }))).toContain('COVERAGE_NOTICE_MISSING');
    expect(codes(tamper((h) => { h.gaps.pop(); }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(tamper((h) => { h.events.pop(); }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(tamper((h) => { h.events[0].issueId = ID1; }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(tamper((h) => { h.events[0].summary = SECRET_SUMMARY; }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(tamper((h) => { h.items[0].packRecordRefs[0].contentHash = 'f'.repeat(64); }))).toContain('LEDGER_REF_NOT_IN_PACK');
  });
  it('the pure verifier agrees', () => {
    const sec = JSON.parse(files['enterprise.json'].toString()).remediationHistory;
    expect(verifyHistorySection({ ...sec, claimsComplete: true })).toEqual(expect.arrayContaining(['HISTORY_NOT_DECLARED_SUBSET', 'HISTORY_DIGEST_MISMATCH']));
    expect(verifyHistorySection({ ...sec, events: sec.events.slice(1) })).toContain('HISTORY_DIGEST_MISMATCH');
  });
});

describe('typed, counted gaps', () => {
  it('unavailable (a record of the chain is unreadable), pending (the operational ledger proves what the chain lacks) and size-omitted histories appear as counts, never as silence', async () => {
    const s = new InMemoryGovernanceStore(); ITEMS.length = 0;
    const mk = (n: number) => `rvw_${String(n).repeat(32)}`;
    const [ok, broken, pending] = [mk(1), mk(3), mk(4)]; ITEMS.push(ok, broken, pending);
    await reconcileHistory(s, histItem(ok), ledger(ok, [link(ID1)]), T0);
    await reconcileHistory(s, histItem(broken), ledger(broken, [link(ID1), link(ID2, { linkedAtMs: T0 + 1 })]), T0);
    const head = JSON.parse((await s.get(historyHeadKey(broken)))!.value); (s as any).cells.delete(recordKey('REMEDIATION', head.entries[0].recordId));   // lost within the window: a fault, not an expiry
    await s.transact([{ key: ledgerKey(pending), expectVersion: null, value: JSON.stringify(ledger(pending, [link(ID3)])) }]);   // proven by the ledger, not anchored yet
    const part: any = await reader(s).load(5000); const by = new Map(part.items.map((i: any) => [i.reviewItemId, i]));
    expect(by.get(ok)).toMatchObject({ state: 'OK', pending: 0 }); expect(by.get(broken)).toMatchObject({ state: 'UNAVAILABLE', eventCount: 2 }); expect(by.get(pending)).toMatchObject({ state: 'OK', pending: 1, eventCount: 0 });
    const small: any = await reader(s).load(1); expect(small.items.find((i: any) => i.reviewItemId === broken)).toMatchObject({ state: 'OMITTED_SIZE', eventCount: 2 });
    const big = await reader(s).load(0) as any; expect(big.items.find((i: any) => i.reviewItemId === ok).state).toBe('OMITTED_SIZE');
    const h = await assembleHistoryInput({ port: reader(s), authority: allow(ADMIN), keyed: keyedA, runId: RUN });
    expect(h.gaps.UNAVAILABLE).toEqual({ items: 1, events: 2 }); expect(h.gaps.PENDING_NOT_ANCHORED).toEqual({ items: 1, events: 1 }); expect(h.gaps.DELETED).toEqual({ items: 0, events: 0 });
    expect(verify(packWith(h).zip).ok).toBe(true);
  });
  it('expired: head present, event record missing, newest event older than the 365-day class', async () => {
    const s = new InMemoryGovernanceStore(); const id = itemId(2); ITEMS.length = 0; ITEMS.push(id);
    await reconcileHistory(s, histItem(id), ledger(id, [link(ID1, { linkedAtMs: Date.parse(T_NOW) - 400 * 86_400_000 })]), Date.parse(T_NOW) - 400 * 86_400_000);
    const head = JSON.parse((await s.get(historyHeadKey(id)))!.value);
    (s as any).cells.delete(recordKey('REMEDIATION', head.entries[0].recordId));
    const out: any = await reader(s).load(5000); expect(out.items[0]).toMatchObject({ state: 'EXPIRED', eventCount: 1 });
    const h = await assembleHistoryInput({ port: reader(s), authority: allow(ADMIN), keyed: keyedA, runId: RUN });
    expect(h.gaps.EXPIRED_RETENTION).toEqual({ items: 1, events: 1 });
  });
  it('pending: events the operational ledger proves but the chain does not hold are counted; deleted/size states from the port are typed', async () => {
    const mkItem = (state: any, pend = 0, n: number | null = 2, events: any[] = []) => ({ reviewItemId: itemId(2), findingId: 'F', projectId: '10002', state, eventCount: n, headHash: null, events, pending: pend });
    const run = (items: any[]) => assembleHistoryInput({ port: { load: async () => ({ status: 'OK', items }) }, authority: allow(ADMIN), keyed: null, runId: RUN });
    expect((await run([mkItem('DELETED')])).gaps.DELETED).toEqual({ items: 1, events: 2 });
    expect((await run([mkItem('OMITTED_SIZE', 0, 9)])).gaps.OMITTED_SIZE_LIMIT).toEqual({ items: 1, events: 9 });
    expect((await run([mkItem('UNAVAILABLE', 0, null)])).gaps.UNAVAILABLE).toEqual({ items: 1, events: null });
    const ev = { sequence: 1, atUtc: '2026-12-01T00:00:00.000Z', event: 'LINKED', source: 'EXPLICIT', confidence: 'LINKED_EXPLICIT', humanAction: false, actor: A1, issueId: ID1, evidence: { snapshotId: '1', contentHash: 'a'.repeat(64) }, observationHash: null };
    expect((await run([mkItem('OK', 3, 1, [ev])])).gaps.PENDING_NOT_ANCHORED).toEqual({ items: 1, events: 3 });
    expect((await assembleHistoryInput({ port: { load: async () => ({ status: 'UNAVAILABLE' }) }, authority: allow(ADMIN), keyed: null, runId: RUN })).gaps.UNAVAILABLE).toEqual({ items: null, events: null });
  });
});

describe('attribution, isolation, size', () => {
  it('a person appears only as a pack-local label, an erased/unrecorded human action as a flag, automatic events as SYSTEM; the stored pseudonym never leaves', async () => {
    const s = await seed(); const sec = JSON.parse(packWith(await hist(s, allow(ADMIN))).files['enterprise.json'].toString()).remediationHistory;
    const att = sec.events.map((e: any) => `${e.type}:${e.authorityClass}:${e.attribution.state}`);
    expect(att).toEqual(['LINKED:AUTOMATIC:SYSTEM', 'LINKED:AUTOMATIC:SYSTEM', 'LINKED:HUMAN_ACTION:LABELLED', 'LINK_REJECTED:HUMAN_ACTION:ERASED_OR_UNRECORDED', 'RECURRED:AUTOMATIC:SYSTEM']);
    expect(sec.events[2].attribution.label).toMatch(/^Actor \d+$/); expect(JSON.stringify(sec)).not.toContain('ap1_');
  });
  it('two installations: each export reads only its own store; nothing of the other leaks', async () => {
    const sA = await seed(itemId(2)); const sB = new InMemoryGovernanceStore(); ITEMS.length = 0; ITEMS.push(itemId(2));
    await reconcileHistory(sB, histItem(itemId(2)), ledger(itemId(2), [link('99900001')]), T0);
    const pb = JSON.stringify(await hist(sB, allow(ADMIN), keyedB)); const pa = JSON.stringify(await hist(sA, allow(ADMIN), keyedA));
    expect(pb).not.toContain(ID1); expect(pa).not.toContain('99900001'); expect(JSON.parse(pb).items[0].events.length).toBe(1); expect(JSON.parse(pa).items[0].events.length).toBe(5);
  });
  it('the paged export protocol carries the section: bounded pages, reassembly verifies, and the authority is re-decided on every call', async () => {
    const s = await seed(); const base = packInput(tenant); let granted = true; let loads = 0;
    const a: ExporterAuthority = { authorize: (c) => (granted ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }) };
    const source: ExportSource = {
      load: async () => { loads++; return { ok: true, input: { ...base.input, enterprise: { ...base.input.enterprise, remediationHistory: await assembleHistoryInput({ port: reader(s), authority: a, keyed: keyedA, runId: RUN }) } } }; },
      chunks: { readChunk: async (id, i) => base.run.reader.readChunk(id, i) },
    };
    const deps = { source, clock: { nowMs: () => Date.parse(T_NOW) }, auth: { allow: true, capability: 'EXPORT_EVIDENCE' } as any };
    const hasher: Hasher = { sha256Hex: async (b) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
    const o = await exportOpen(deps, { runRef: RUN }); if (!o.ok) throw new Error(o.code);
    for (const pg of o.data.pages) expect(pg.rawBytes).toBeLessThanOrEqual(3_400_000);
    const out: any = await assembleExport({ plan: o.data, hasher, fetchPage: async (req) => { const r = await exportPage(deps, { runRef: RUN, ...req }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code }; } });
    expect(out.status).toBe('COMPLETE'); expect(verify(Buffer.from(out.zip)).ok).toBe(true);
    granted = false;                                                       // revoked after open: the plan hash changes, the stale plan is refused (never a mixed pack)
    expect(await exportPage(deps, { runRef: RUN, planHash: o.data.planHash, pageIndex: 0 })).toMatchObject({ ok: false, code: 'EXPORT_PLAN_CHANGED' });
    expect(loads).toBeGreaterThan(1);
  });
  it('the adapter is bounded: more than 500 review items is UNAVAILABLE, never a partial count', async () => {
    ITEMS.length = 0; for (let i = 0; i < 501; i++) ITEMS.push(`rvw_${i.toString(16).padStart(32, '0')}`);
    expect(await reader(new InMemoryGovernanceStore()).load(5000)).toEqual({ status: 'UNAVAILABLE' });
  });
});
