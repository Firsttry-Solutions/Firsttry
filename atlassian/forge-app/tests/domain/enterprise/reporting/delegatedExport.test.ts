/**
 * R76: DELEGATED (non-administrator) export of the remediation-history subset, acceptance (hostile) tests; same rig as R75. Real history chains (R74 reconcileHistory over an in-memory GovernanceStore), the real read adapter, the real pack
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
import { EXPORT_DELEGATION_ENABLED } from '../../../../src/domain/enterprise/reporting/exportDelegation';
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

const hist = async (s: InMemoryGovernanceStore, a: ExporterAuthority, o: { keyed?: KeyedHash | null; runId?: string; delegation?: boolean } = {}) =>
  assembleHistoryInput({ port: reader(s), authority: a, keyed: o.keyed === undefined ? keyedA : o.keyed, runId: o.runId ?? RUN, delegation: o.delegation ?? true });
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
const sectionOf = (p: { files: Record<string, Buffer> }) => JSON.parse(p.files['enterprise.json'].toString()).remediationHistory;

/** Role matrix. The delegated viewer holds EXPORT_EVIDENCE (AUDITOR) but not VIEW_EVIDENCE (administrator-only). */
const auditor = (extra: Partial<ExporterAuthority> = {}) => allow(['EXPORT_EVIDENCE'], { projects: { visible: async () => true }, canReadIssue: async () => true, ...extra });
const readsOnly = (ids: string[]) => auditor({ canReadIssue: async (id) => ids.includes(id) });

describe('role matrix', () => {
  it('administrator: unchanged (ADMINISTRATOR audience, typed counted gaps)', async () => {
    const h = await hist(await seed(), allow(ADMIN)); expect(h.authority.audience).toBe('ADMINISTRATOR'); expect(h.gaps.OMITTED_PROJECT_NOT_VISIBLE).toEqual({ items: 0, events: 0 });
  });
  it('auditor (delegated): sees only what it may read; audience PROJECT_SCOPED; pack verifies', async () => {
    const p = packWith(await hist(await seed(), auditor())); const sec = sectionOf(p);
    expect(sec.authority).toMatchObject({ decision: 'ALLOW', audience: 'PROJECT_SCOPED', issueIdsDisclosed: true }); expect(sec.totals).toEqual({ items: 1, events: 5 });
    expect(verify(p.zip)).toMatchObject({ ok: true, failures: [] }); expect(verifyHistorySection(sec)).toEqual([]);
  });
  it('viewer without the export capability / no role / VIEW_EVIDENCE only: DENIED, nothing read', async () => {
    const s = await seed(); const port = reader(s); const load = vi.fn(port.load.bind(port));
    for (const caps of [[], ['VIEW_EVIDENCE'] as Capability[]]) {
      const h = await assembleHistoryInput({ port: { load }, authority: allow(caps, { projects: { visible: async () => true }, canReadIssue: async () => true }), keyed: keyedA, runId: RUN, delegation: true });
      expect(h.authority).toMatchObject({ decision: 'DENIED', audience: 'NONE' }); expect(h.items).toEqual([]);
    }
    expect(load).not.toHaveBeenCalled();
  });
  it('delegation switched OFF (the production default): an auditor is DENIED even though the central decision allowed EXPORT_EVIDENCE', async () => {
    expect(EXPORT_DELEGATION_ENABLED).toBe(false);
    const h = await assembleHistoryInput({ port: reader(await seed()), authority: auditor(), keyed: keyedA, runId: RUN });
    expect(h.authority).toMatchObject({ decision: 'DENIED', audience: 'NONE' }); expect(h.items).toEqual([]);
  });
  it('revoked mid-export: authority re-decided on every call (open, then a page after the role is revoked) -> denied, no data', async () => {
    const s = await seed(); let role = true;
    const a: ExporterAuthority = { authorize: (c) => (role && c === 'EXPORT_EVIDENCE' ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }), projects: { visible: async () => true }, canReadIssue: async () => true };
    expect((await hist(s, a)).items.length).toBe(1); role = false;
    const after = await hist(s, a); expect(after.items).toEqual([]); expect(after.authority.decision).toBe('DENIED');
  });
  it('project visibility revoked between pages, or the visibility check fails: the item disappears, nothing is counted', async () => {
    const s = await seed(); let vis = true;
    const a = auditor({ projects: { visible: async () => { if (!vis) throw new Error('down'); return vis; } } });
    expect((await hist(s, a)).items.length).toBe(1); vis = false;
    const h = await hist(s, a); expect(h.items).toEqual([]); expect(JSON.stringify(h.gaps)).not.toMatch(/[1-9]/);
  });
});

describe('issue-level security: project visibility alone is insufficient', () => {
  it('events of issues the viewer cannot read are ABSENT (not pseudonymised); readable ones carry id; fresh read per issue, each asked once, app authority never used', async () => {
    const s = await seed(); const asked: string[] = [];
    const h = await hist(s, auditor({ canReadIssue: async (id) => { asked.push(id); return id === ID2; } }));
    expect(h.items[0].events.map(e => e.issueId)).toEqual([ID2, ID2]); expect(asked.sort()).toEqual([ID1, ID2, ID3]);
    const txt = JSON.stringify(sectionOf(packWith(h))); expect(txt).not.toContain(ID1); expect(txt).not.toContain(ID3);
  });
  it('NO leakage of restricted existence: sequences are renumbered contiguously, ordinals have no holes, counts are the shown events only', async () => {
    const s = await seed();
    const sec = sectionOf(packWith(await hist(s, readsOnly([ID2]), { keyed: null })));
    expect(sec.events.map((e: any) => e.sequence)).toEqual([1, 2]); expect(sec.events.map((e: any) => e.issueRef)).toEqual(['Issue 1', 'Issue 1']);
    expect(sec.items[0].eventCount).toBe(2); expect(sec.totals).toEqual({ items: 1, events: 2 });
    expect(verify(packWith(await hist(s, readsOnly([ID2]), { keyed: null })).zip).ok).toBe(true);
  });
  it('an item whose issues are all unreadable is absent entirely (item count, project and finding id do not leak)', async () => {
    const h = await hist(await seed(), readsOnly([])); expect(h.items).toEqual([]); expect(h.authority).toMatchObject({ audience: 'PROJECT_SCOPED', issueIdsDisclosed: false });
    const sec = sectionOf(packWith(h)); expect(sec.totals).toEqual({ items: 0, events: 0 }); expect(JSON.stringify(sec)).not.toContain('PUBLIC_PROJECT_ACCESS');
  });
  it('fail closed: a throwing or false issue read, a missing canReadIssue port, and the read budget all hide the event', async () => {
    const s = await seed();
    expect((await hist(s, auditor({ canReadIssue: async () => { throw new Error('jira down'); } }))).items).toEqual([]);
    expect((await hist(s, auditor({ canReadIssue: undefined }))).items).toEqual([]);
    const s2 = new InMemoryGovernanceStore(); const id = itemId(2); ITEMS.length = 0; ITEMS.push(id); let n = 0;
    const many = ledger(id, Array.from({ length: 120 }, (_, i) => link(String(500000 + i), { linkedAtMs: T0 + i })));
    await reconcileHistory(s2, histItem(id), many, T0 + 99999);
    const h = await hist(s2, auditor({ canReadIssue: async () => { n++; return true; } }));
    expect(n).toBeLessThanOrEqual(MAX_ISSUE_READ_CHECKS); expect(h.items[0].events.length).toBeLessThanOrEqual(MAX_ISSUE_READ_CHECKS);
  });
  it('a project the viewer cannot see is absent even when its issues are readable', async () => {
    const h = await hist(await seed(), auditor({ projects: { visible: async (p) => p !== '10002' } })); expect(h.items).toEqual([]);
  });
});

describe('restricted counts do not leak', () => {
  const GAPS_NEUTRAL = GAP_CODES.map(c => ({ code: c, items: null, events: null }));
  it('every gap of a delegated subset is UNKNOWN (null) and identical whatever the viewer may or may not read', async () => {
    const s = await seed();
    const shapes = [] as unknown[];
    for (const a of [auditor(), readsOnly([ID2]), readsOnly([]), auditor({ projects: { visible: async () => false } })]) { const sec = sectionOf(packWith(await hist(s, a))); shapes.push(sec.gaps); expect(sec.source).toEqual({ sourceItemCount: null, setRef: null }); }
    for (const g of shapes) expect(g).toEqual(GAPS_NEUTRAL);
  });
  it('no source head reference, no observation hash, no count of omitted items in the delegated pack', async () => {
    const sec = sectionOf(packWith(await hist(await seed(), readsOnly([ID1])))); expect(sec.items.every((i: any) => i.sourceHeadRef === null)).toBe(true);
    expect(sec.events.every((e: any) => e.observationHash === null)).toBe(true); expect(JSON.stringify(sec)).not.toContain('hr1_');
  });
  it('load failure and pending/expired/size gaps do not become countable for a delegated viewer', async () => {
    const down = await assembleHistoryInput({ port: { load: async () => ({ status: 'UNAVAILABLE' as const }) }, authority: auditor(), keyed: keyedA, runId: RUN, delegation: true });
    expect(down.gaps.UNAVAILABLE).toEqual({ items: null, events: null }); expect(Object.values(down.gaps).every(g => g.items === null && g.events === null)).toBe(true);
  });
  it('no restricted identifier in any error or file: ids of unreadable issues, keys, summaries never appear', async () => {
    const p = packWith(await hist(await seed(), readsOnly([ID2])));
    for (const [name, bytes] of Object.entries(p.files)) { const t = bytes.toString('latin1'); for (const x of [ID1, ID3, SECRET_KEY, SECRET_SUMMARY, ACTOR_A.ref as string]) expect(t.includes(x), `${name} leaks ${x}`).toBe(false); }
  });
});

describe('the delegated subset stays independently verifiable (own integrity), and tampering fails', () => {
  let files: Record<string, Buffer>;
  beforeAll(async () => { files = packWith(await hist(await seed(), readsOnly([ID1, ID2]))).files; });
  const tamper = (edit: (h: any) => void) => reseal(files, (ent) => edit(ent.remediationHistory));
  const redigest = (h: any) => { const { contentSha256: _d, ...rest } = h; h.contentSha256 = sha256(packCanon(rest)); };
  it('pristine delegated pack verifies and the verified fields name the subset', () => { const r = verify(rezip(files)); expect(r.ok).toBe(true); expect(r.fields.verified.map((x: any) => x.id)).toContain('REMEDIATION_HISTORY_SUBSET'); });
  it('resealed edit of an event fails the subset digest; one-byte change fails the enterprise hash', () => {
    expect(codes(tamper((h) => { h.events[0].type = 'RECURRED'; }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(rezip({ ...files, 'enterprise.json': Buffer.from(files['enterprise.json'].toString().replace('"LINKED"', '"RECURRED"')) }))).toEqual(expect.arrayContaining(['ENTERPRISE_HASH_MISMATCH']));
  });
  it('even with a repaired digest, a delegated subset that reveals a count, a head reference, an observation hash or lacks the issue id is refused (verifier AND library)', () => {
    const edits: Array<(h: any) => void> = [
      (h) => { h.gaps[0].items = 3; redigest(h); }, (h) => { h.gaps[1].events = 0; redigest(h); },
      (h) => { h.source.sourceItemCount = 4; redigest(h); },
      (h) => { h.items[0].sourceHeadRef = 'hr1_' + 'a'.repeat(32); redigest(h); },
      (h) => { h.events[0].observationHash = 'b'.repeat(64); redigest(h); },
      (h) => { delete h.events[0].issueId; redigest(h); },
    ];
    for (const e of edits) { expect(codes(tamper(e))).toContain('REMEDIATION_HISTORY_INVALID'); const h = JSON.parse(files['enterprise.json'].toString()).remediationHistory; e(h); expect(verifyHistorySection(h).length).toBeGreaterThan(0); }
  });
  it('relabelling the audience to ADMINISTRATOR to hide the checks does not make a doctored pack pass the digest; an undeclared audience is refused', () => {
    expect(codes(tamper((h) => { h.authority.audience = 'EVERYONE'; redigest(h); }))).toContain('REMEDIATION_HISTORY_INVALID');
    expect(codes(tamper((h) => { h.authority.audience = 'ADMINISTRATOR'; }))).toContain('REMEDIATION_HISTORY_INVALID');
  });
  it('the subset still cannot be presented as complete', () => { expect(codes(tamper((h) => { h.claimsComplete = true; redigest(h); }))).toContain('REMEDIATION_HISTORY_INVALID'); });
});

describe('keyed provider wiring and size', () => {
  it('purpose-separated keys: issue refs and head refs come from different subkeys; delegated viewers never receive head refs; ordinals when no key', async () => {
    const s = await seed(); const head: KeyedHash = { hmacSha256Hex: (m) => createHmac('sha256', 'purpose-head').update(m).digest('hex') };
    const admin = await assembleHistoryInput({ port: reader(s), authority: allow(ADMIN), keyed: keyedA, keyedHead: head, runId: RUN });
    const same = await assembleHistoryInput({ port: reader(s), authority: allow(ADMIN), keyed: keyedA, runId: RUN });
    expect(admin.items[0].sourceHeadRef).not.toBe(same.items[0].sourceHeadRef); expect(admin.items[0].events[0].issueRef).toBe(same.items[0].events[0].issueRef);
    const noHead = await assembleHistoryInput({ port: reader(s), authority: allow(ADMIN), keyed: keyedA, keyedHead: null, runId: RUN }); expect(noHead.items[0].sourceHeadRef).toBeNull();
    const ord = await hist(s, auditor(), { keyed: null }); expect(ord.pseudonymMode).toBe('PACK_LOCAL_ORDINAL'); expect(ord.items[0].events.every(e => /^Issue \d+$/.test(e.issueRef))).toBe(true);
  });
  it('a delegated pack with the maximum number of readable events stays within the pack size limits and verifies', async () => {
    const s = new InMemoryGovernanceStore(); const id = itemId(2); ITEMS.length = 0; ITEMS.push(id);
    const many = ledger(id, Array.from({ length: 150 }, (_, i) => link(String(700000 + i), { linkedAtMs: T0 + i })));
    await reconcileHistory(s, histItem(id), many, T0 + 99999);
    const p = packWith(await hist(s, auditor())); expect(p.zip.length).toBeLessThan(5_000_000); expect(verify(p.zip).ok).toBe(true);
  });
});
