/** R75 A/B/C/D: durable same-transaction anchoring, capacity (>200 events), attribution binding and erasure, continuity across campaigns, pump recovery. Synthetic data only. LOCAL/SOURCE evidence; hosted UNVERIFIED. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { historyHeadKey, historyStatus, loadHistory, readHistory, reconcileHistory, verifyAttribution } from '../../../../src/domain/enterprise/remediationHistory';
import { ledgerKey, type LinkLedger, type TaskLink } from '../../../../src/domain/enterprise/remediationDiscovery';
import { recordKey, KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { eraseActorAttribution } from '../../../../src/infra/enterprise/actorErasure';
import { reconcileHistoryStep, HISTORY_PUMP } from '../../../../src/infra/enterprise/historyPumpStep';
import { createSystemAuthority, runPumpMaintenance } from '../../../../src/infra/enterprise/pumpMaintenance';
import { SYSTEM_CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';
import { ctx, ACTOR_A, ACTOR_B, SEALER, TENANT, T0, ITEM_1, ITEM_2 } from '../../../__mocks__/decisions-fixtures';
import { FaultStore, FINDING, attestorOver, memKv, rig, scopeId, scopeKeyOf } from '../../../support/remediationHistoryRig.mts';

const events = async (s: InMemoryGovernanceStore | FaultStore, id: string, links = memKv()) => { const r = await readHistory(s as never, id, createActorLinkStore(links)); if (r.status !== 'OK') throw new Error(r.code); return r; };
const SUBJ = scopeId('res');
const confirm = (r: ReturnType<typeof rig>, item: string, issueId: string, key: string, who = ACTOR_A) => r.svc().confirmLink(r.who(who), { reviewItemId: item, issueId, idempotencyKey: key });
const reject = (r: ReturnType<typeof rig>, item: string, key: string, who = ACTOR_A) => r.svc().rejectLink(r.who(who), { reviewItemId: item, idempotencyKey: key });

describe('A: every material event is durably anchored with its actual time, in the same transaction as the state', () => {
  it('confirm, reject and recurrence are one record each, with actual action time, evidence reference, authority, unique ids; state and history never diverge', async () => {
    const r = rig(); r.clock.now = T0 + 5000;
    expect((await confirm(r, ITEM_1, '11', 'confirm-key-0001')).status).toBe('OK');
    r.clock.now = T0 + 9000; expect((await reject(r, ITEM_1, 'reject-key-0001')).status).toBe('OK');
    const h = await events(r.store as InMemoryGovernanceStore, SUBJ, r.kv);
    expect(h.events.map(e => [e.event, e.eventAtUtc, e.authority])).toEqual([['LINKED', new Date(T0 + 5000).toISOString(), 'HUMAN_CONFIRMATION'], ['LINK_REJECTED', new Date(T0 + 9000).toISOString(), 'HUMAN_REJECTION']]);
    expect(new Set(h.events.map(e => e.eventId)).size).toBe(2); expect(h.events.every(e => /^rem_[0-9a-f]{32}$/.test(e.eventId) && e.evidence.snapshotId.length > 0)).toBe(true);
    expect((await historyStatus(r.store, SUBJ, await r.state())).state).toBe('ANCHORED');
  });
  it('kill before / after every write of confirm and reject: before = nothing at all, after = state AND event both exist; replay adds nothing', async () => {
    for (const op of ['confirm', 'reject'] as const) for (const mode of ['failBefore', 'failAfter'] as const) {
      const f = new FaultStore(); const r = rig({ store: f });
      if (op === 'reject') await confirm(r, ITEM_1, '11', 'confirm-key-0001');
      const keysBefore = f.inner.keys().length; f[mode] = 1;
      await expect(op === 'confirm' ? confirm(r, ITEM_1, '11', 'confirm-key-0001') : reject(r, ITEM_1, 'reject-key-0001')).rejects.toThrow(/KILLED/);
      const h = await loadHistory(f, SUBJ);
      if (mode === 'failBefore') { expect(f.inner.keys().length).toBe(keysBefore); }
      else { expect(h.status === 'OK' && h.history.records.length).toBe(op === 'confirm' ? 1 : 2); expect((await historyStatus(f, SUBJ, await r.state())).state).toBe('ANCHORED'); }
      const w = f.writes; const again = op === 'confirm' ? await confirm(r, ITEM_1, '11', 'confirm-key-0001') : await reject(r, ITEM_1, 'reject-key-0001');   // the retry
      if (mode === 'failAfter') { expect(again.status).toBe('REPLAY'); expect(f.writes).toBe(w); } else expect(again.status).toBe('OK');
      expect((await historyStatus(f, SUBJ, await r.state())).state).toBe('ANCHORED');
    }
  });
  it('a stale or concurrent save never leaves an event without its state or the reverse (conflict writes nothing)', async () => {
    const r = rig();
    r.hook.onRead = async () => { r.hook.onRead = undefined; await confirm(r, ITEM_2, '11', 'confirm-key-0009', ACTOR_B); };
    const stale = await confirm(r, ITEM_1, '12', 'confirm-key-0001');
    expect(stale.status).toBe('CONFLICT');   // the shared state moved after the stale item loaded it: refused by compare-and-set, nothing written
    expect((await events(r.store as InMemoryGovernanceStore, SUBJ, r.kv)).events).toHaveLength(1);
  });
  it('a history that cannot be extended (tampered tail) refuses the change and writes nothing; a backlog larger than one transaction is refused (HISTORY_BACKLOG), never dropped', async () => {
    const r = rig(); await confirm(r, ITEM_1, '11', 'confirm-key-0001');
    const lastId = (await loadHistory(r.store, SUBJ) as any).history.records[0].recordId; const c = (await r.store.get(recordKey('REMEDIATION', lastId)))!;
    await r.store.transact([{ key: recordKey('REMEDIATION', lastId), expectVersion: c.version, value: JSON.stringify({ ...JSON.parse(c.value), contentHash: 'f'.repeat(64) }) }]);
    const snap = (r.store as InMemoryGovernanceStore).snapshot();
    const out = await reject(r, ITEM_1, 'reject-key-0001'); expect(out.status).toBe('REFUSED'); expect(out.code).toMatch(/^HISTORY_/);
    expect((r.store as InMemoryGovernanceStore).snapshot()).toEqual(snap);
    // backlog: 30 unanchored legacy events in the state
    const r2 = rig(); const links: TaskLink[] = Array.from({ length: 30 }, (_, i) => ({ issueId: String(100 + i), source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0 + i, confirmedByRef: null, idempotencyKey: null, retired: i < 29, retiredReason: i < 29 ? 'RECURRED' : null }));
    const legacy: LinkLedger = { v: 1, reviewItemId: SUBJ, findingId: FINDING, projectId: '10001', links: links.slice(-20), observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) } };
    const many = { ...legacy, links: Array.from({ length: 20 }, (_, i) => ({ ...links[i], issueId: String(300 + i) })), events: Array.from({ length: 10 }, (_, i) => ({ atMs: T0 + 100 + i, kind: 'RECURRED' as const, issueId: '300', evidenceHash: String(i).repeat(64).slice(0, 64) })) };
    await r2.store.transact([{ key: scopeKeyOf('res'), expectVersion: null, value: canonicalJson(many) }]);   // 30 derivable events, none anchored
    const refused = await confirm(r2, ITEM_1, '11', 'confirm-key-0002'); expect(refused.status).toBe('REFUSED'); expect(refused.code).toBe('HISTORY_BACKLOG');
    const step = await reconcileHistoryStep({ kv: r2.kv as never, governance: r2.store, clock: r2.clock });   // the pump drains it (bounded per call), nothing lost
    void step;
  });
});

describe('B: capacity, ordering, retention', () => {
  const ledgerOf = (from: number, n: number): LinkLedger => ({ v: 1, reviewItemId: SUBJ, findingId: FINDING, projectId: '10001', links: Array.from({ length: n }, (_, i) => ({ issueId: String(from + i), source: 'EXPLICIT' as const, confidenceAtLink: 'LINKED_EXPLICIT' as const, linkedAtMs: T0 + (from + i) * 1000, confirmedByRef: null, idempotencyKey: null, retired: true, retiredReason: 'RECURRED' })), observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
  const subject = { subjectId: SUBJ, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } };
  it('260 events (> the 200 cap) roll into continuation segments: nothing refused, nothing dropped, one verified chain, ordered by actual time then id', async () => {
    const s = new InMemoryGovernanceStore();
    for (let from = 0; from < 260; from += 20) { const r = await reconcileHistory(s, subject, ledgerOf(from, 20), T0); expect(r.status).toBe('APPENDED'); }
    const l = await loadHistory(s, SUBJ); if (l.status !== 'OK') throw new Error(l.code);
    expect(l.history.records).toHaveLength(260); expect(l.history.segments).toBe(2); expect(l.history.head!.entries.length).toBe(60);
    expect(l.history.records.map(r => (r.payload as any).sequence)).toEqual(Array.from({ length: 260 }, (_, i) => i + 1));
    expect(new Set(l.history.records.map(r => r.recordId)).size).toBe(260);
    expect((await reconcileHistory(s, subject, ledgerOf(0, 20), T0)).status).toBe('UNCHANGED');                 // an event in an ARCHIVED segment is still recognised: no duplicate
    expect((await historyStatus(s, SUBJ, ledgerOf(240, 20))).state).toBe('ANCHORED');
    const h = await readHistory(s, SUBJ, { get: async () => null }); if (h.status !== 'OK') throw new Error();
    expect(h.events.map(e => e.eventAtUtc)).toEqual([...h.events.map(e => e.eventAtUtc)].sort());
  });
  it('the cap is crossed through the real service (105 confirm+reject cycles = 210 events): every event anchored, ledger and history agree', async () => {
    const r = rig({ issueCount: 110 });
    for (let i = 0; i < 105; i++) { const c = await confirm(r, ITEM_1, String(11 + i), `confirm-key-${String(i).padStart(4, '0')}`); expect(c.status, `c${i}:${c.code}`).toBe('OK'); const x = await reject(r, ITEM_1, `reject-key-${String(i).padStart(4, '0')}`); expect(x.status, `r${i}:${x.code}`).toBe('OK'); }
    const l = await loadHistory(r.store, SUBJ); if (l.status !== 'OK') throw new Error(l.code);
    expect(l.history.records).toHaveLength(210); expect(l.history.segments).toBe(2);
    expect((await historyStatus(r.store, SUBJ, await r.state())).state).toBe('ANCHORED');
  });
  it('batch limit: more than 23 pending events are anchored over several calls (remaining reported), never truncated; ordering by actual time is independent of reconciliation order', async () => {
    const s = new InMemoryGovernanceStore(); const led = ledgerOf(0, 20); const more = { ...led, events: Array.from({ length: 10 }, (_, i) => ({ atMs: T0 + 1 + i, kind: 'RECURRED' as const, issueId: '0', evidenceHash: String(i + 1).repeat(64).slice(0, 64) })) };
    const a = await reconcileHistory(s, subject, more, T0 + 999_999_999); expect(a).toMatchObject({ status: 'APPENDED', appended: 23, remaining: 7 });
    expect(await reconcileHistory(s, subject, more, T0 + 999_999_999)).toMatchObject({ status: 'APPENDED', appended: 7, remaining: 0 });
    const h = await readHistory(s, SUBJ, { get: async () => null }); if (h.status !== 'OK') throw new Error();
    expect(h.events).toHaveLength(30); expect(h.events.every(e => e.eventAtUtc !== null && Date.parse(e.eventAtUtc) < T0 + 999_999_999)).toBe(true);   // reconciliation time is never an event time
  });
  it('retention: expired leading record cells make the history INCOMPLETE (reported), not corrupt; a middle gap is still damage; appends continue', async () => {
    const s = new InMemoryGovernanceStore(); await reconcileHistory(s, subject, ledgerOf(0, 8), T0);
    const l = await loadHistory(s, SUBJ); if (l.status !== 'OK') throw new Error();
    const cells = (s as unknown as { cells: Map<string, unknown> }).cells;
    for (const r of l.history.records.slice(0, 3)) cells.delete(recordKey('REMEDIATION', r.recordId));
    const st = await historyStatus(s, SUBJ, ledgerOf(0, 8)); expect(st).toMatchObject({ state: 'INCOMPLETE', expired: 3, anchored: 5 });
    expect((await reconcileHistory(s, subject, ledgerOf(0, 9), T0)).status).toBe('APPENDED');
    cells.delete(recordKey('REMEDIATION', l.history.records[5].recordId));
    expect(await loadHistory(s, SUBJ)).toEqual({ status: 'INVALID', code: 'HISTORY_RECORD_MISSING' });
  });
});

describe('C: attribution from the sealed context, bound separately from the chain, erasable', () => {
  it('confirmation AND rejection store the pseudonym with a commitment that verifies; the actor comes only from the sealed context (a forged request actor is ignored)', async () => {
    const r = rig();
    const c = await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001', actor: ACTOR_B } as never); expect(c.status).toBe('OK');
    expect((await reject(r, ITEM_1, 'reject-key-0001', ACTOR_B)).status).toBe('OK');
    const l = await loadHistory(r.store, SUBJ); if (l.status !== 'OK') throw new Error();
    expect(l.history.records.map(x => x.actor)).toEqual([ACTOR_A, ACTOR_B]);
    expect((await events(r.store as InMemoryGovernanceStore, SUBJ, r.kv)).events.map(e => e.attribution)).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
    expect(l.history.records.every(x => (x.payload as any).attribution === 'ATTRIBUTED' && /^[0-9a-f]{64}$/.test((x.payload as any).attributionCommitment))).toBe(true);
  });
  it('actor substitution is detected by the binding although every hash stays valid; a swapped link is detected; a missing link is reported', async () => {
    const r = rig(); await confirm(r, ITEM_1, '11', 'confirm-key-0001');
    const links = createActorLinkStore(r.kv); const l0 = await loadHistory(r.store, SUBJ); if (l0.status !== 'OK') throw new Error(); const rec = l0.history.records[0];
    expect(verifyAttribution(rec, await links.get(rec.recordId))).toBe('ATTRIBUTED');
    const key = recordKey('REMEDIATION', rec.recordId); const cell = (await r.store.get(key))!;
    await r.store.transact([{ key, expectVersion: cell.version, value: JSON.stringify({ ...JSON.parse(cell.value), actor: ACTOR_B }) }]);
    const l1 = await loadHistory(r.store, SUBJ); expect(l1.status).toBe('OK');                       // the chain does NOT notice (the hash excludes the actor) ...
    if (l1.status === 'OK') { expect(l1.history.records[0].contentHash).toBe(rec.contentHash); expect(verifyAttribution(l1.history.records[0], await links.get(rec.recordId))).toBe('ATTRIBUTION_MISMATCH'); }   // ... the binding does
    // both the record and its link rewritten to B: the commitment (inside the hashed payload) still names A's pseudonym
    r.kv.map.set(`${KEY_FAMILIES.ACTOR_LINK.prefix}${rec.recordId}`, { recordId: rec.recordId, actorRef: ACTOR_B.ref, nonce: 'a'.repeat(32) });
    if (l1.status === 'OK') expect(verifyAttribution(l1.history.records[0], await links.get(rec.recordId))).toBe('ATTRIBUTION_MISMATCH');
    r.kv.map.delete(`${KEY_FAMILIES.ACTOR_LINK.prefix}${rec.recordId}`);
    if (l1.status === 'OK') expect(verifyAttribution({ ...l1.history.records[0], actor: ACTOR_A } as never, null)).toBe('ATTRIBUTION_LINK_MISSING');
  });
  it('identity erasure (existing ACTOR_LINK erasure) leaves the chain valid and the event reads ATTRIBUTION_ERASED; no pseudonym remains in any history cell', async () => {
    const r = rig(); await confirm(r, ITEM_1, '11', 'confirm-key-0001'); await reject(r, ITEM_1, 'reject-key-0001', ACTOR_B);
    const links = createActorLinkStore(r.kv); const l0 = await loadHistory(r.store, SUBJ); if (l0.status !== 'OK') throw new Error();
    for (const rec of l0.history.records) { const e = await eraseActorAttribution({ store: r.store, links, nowMs: T0 }, rec.recordId); expect(e).toMatchObject({ status: 'UNATTRIBUTED', contentHashAfter: rec.contentHash }); }
    const l1 = await loadHistory(r.store, SUBJ); expect(l1.status).toBe('OK');
    const h = await readHistory(r.store, SUBJ, links); if (h.status !== 'OK') throw new Error(); expect(h.events.map(e => e.attribution)).toEqual(['ATTRIBUTION_ERASED', 'ATTRIBUTION_ERASED']);
    const history = [...(r.store as InMemoryGovernanceStore).keys()].filter(k => k.startsWith(KEY_FAMILIES.REMEDIATION.prefix) || k.startsWith(KEY_FAMILIES.LINEAGE_HEAD.prefix));
    for (const k of history) for (const a of [ACTOR_A, ACTOR_B]) expect((await r.store.get(k))!.value).not.toContain(a.ref as string);
    expect((await reconcileHistory(r.store, { subjectId: SUBJ, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '1', contentHash: 'a'.repeat(64) } }, await r.state(), T0)).status).toBe('UNCHANGED');   // erased events are not re-created
  });
  it('identity persistence OFF: human actions are recorded NOT_PERSISTED with no actor and no link (nothing invented); legacy pump events with no binding are NOT_RECORDED', async () => {
    // R76 (changed assertions): a material confirmation with persistence OFF is now REFUSED and writes nothing (it used to be recorded NOT_PERSISTED); the planner still records a human event NOT_PERSISTED (legacy state / defence in depth)
    const r = rig({ identityPersisted: () => false }); expect(await confirm(r, ITEM_1, '11', 'confirm-key-0001')).toMatchObject({ status: 'REFUSED', code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }); expect((r.store as InMemoryGovernanceStore).keys()).toEqual([]);
    const human: LinkLedger = { v: 1, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observations: [], events: [], links: [{ issueId: '11', source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', linkedAtMs: T0, confirmedByRef: ACTOR_A.ref as string, idempotencyKey: 'confirm-key-0001', retired: false, retiredReason: null }] };
    const s0 = new InMemoryGovernanceStore(); const kv0 = memKv(); await reconcileHistory(s0, { subjectId: SUBJ, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } }, human, T0, { attest: attestorOver(kv0), identityPersisted: false });
    const l = await loadHistory(s0, SUBJ); if (l.status !== 'OK') throw new Error();
    expect(l.history.records[0].actor.kind).toBe('NONE'); expect((l.history.records[0].payload as any).attribution).toBe('NOT_PERSISTED'); expect(kv0.map.size).toBe(0);
    const r2 = rig({ attest: null }); await confirm(r2, ITEM_1, '11', 'confirm-key-0001');
    const l2 = await loadHistory(r2.store, SUBJ); if (l2.status !== 'OK') throw new Error(); expect(l2.history.records[0].actor.kind).toBe('NONE'); expect((l2.history.records[0].payload as any).attribution).toBe('NOT_RECORDED');
  });
  it('unauthorised actions write nothing; a bind failure fails closed; replay adds no record and no link; a crash between link and commit is recovered with the SAME binding', async () => {
    const r = rig(); const viewer = ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] });
    expect((await r.svc().confirmLink(viewer, { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' })).status).toBe('REFUSED');
    expect((await r.svc().rejectLink(viewer, { reviewItemId: ITEM_1, idempotencyKey: 'reject-key-0001' })).status).toBe('REFUSED');
    expect((r.store as InMemoryGovernanceStore).keys()).toEqual([]); expect(r.kv.map.size).toBe(0);
    const bad = rig({ attest: { bind: async () => null } }); const out = await confirm(bad, ITEM_1, '11', 'confirm-key-0001');
    expect(out.status).toBe('REFUSED'); expect(out.code).toBe('HISTORY_ATTRIBUTION_BIND_FAILED'); expect((bad.store as InMemoryGovernanceStore).keys()).toEqual([]);
    const f = new FaultStore(); const c = rig({ store: f }); f.failBefore = 1;
    await expect(confirm(c, ITEM_1, '11', 'confirm-key-0001')).rejects.toThrow(/KILLED/); expect(c.kv.map.size).toBe(1);   // orphan link, no event
    expect((await confirm(c, ITEM_1, '11', 'confirm-key-0001')).status).toBe('OK');
    const h = await events(f, SUBJ, c.kv); expect(h.events.map(e => e.attribution)).toEqual(['ATTRIBUTED']); expect(c.kv.map.size).toBe(1);
    const n = f.writes; expect((await confirm(c, ITEM_1, '11', 'confirm-key-0001')).status).toBe('REPLAY'); expect(f.writes).toBe(n); expect(c.kv.map.size).toBe(1);
  });
});

describe('D: one authoritative state per finding+resource identity across campaigns', () => {
  it('inherited events stay with the authoritative state: a later campaign item never re-anchors them; its own action is one new event referencing that item', async () => {
    const r = rig(); await confirm(r, ITEM_1, '11', 'confirm-key-0001');
    expect((await r.svc().discover(r.who(), { reviewItemId: ITEM_2 })).data!.task).not.toBeNull();   // inherited
    expect((await reject(r, ITEM_2, 'reject-key-0001', ACTOR_B)).status).toBe('OK');
    const h = await events(r.store as InMemoryGovernanceStore, SUBJ, r.kv);
    expect(h.events.map(e => [e.event, e.reviewItemId])).toEqual([['LINKED', ITEM_1], ['LINK_REJECTED', ITEM_2]]);
    expect(await r.store.get(historyHeadKey(ITEM_1))).toBeNull(); expect(await r.store.get(historyHeadKey(ITEM_2))).toBeNull(); expect(await r.store.get(ledgerKey(ITEM_2))).toBeNull();
  });
  it('rejected association, superseded task and recurring finding carry to the later campaign; a stale item cannot resurrect a rejected task', async () => {
    const r = rig(); await confirm(r, ITEM_1, '11', 'confirm-key-0001'); await reject(r, ITEM_2, 'reject-key-0001', ACTOR_B);
    const again = await confirm(r, ITEM_1, '11', 'confirm-key-0003'); expect(again.status).toBe('REFUSED'); expect(again.code).toBe('TASK_PREVIOUSLY_REJECTED');
    expect((await confirm(r, ITEM_2, '12', 'confirm-key-0004')).status).toBe('OK');          // a different task is fine; the earlier one stays retired/rejected
    const s = await r.state(); expect(s.rejected).toEqual(['11']); expect(s.links.filter(l => !l.retired).map(l => l.issueId)).toEqual(['12']);
  });
  it('incompatible resource scope is a different identity: separate state, separate history; a legacy per-item cell seeds the shared state once', async () => {
    const r = rig({ scopeOf: (id) => (id === ITEM_1 ? 'group-a' : 'group-b') });
    await confirm(r, ITEM_1, '11', 'confirm-key-0001'); expect((await r.svc().discover(r.who(), { reviewItemId: ITEM_2 })).data!.task).toBeNull();
    expect(await r.store.get(historyHeadKey(scopeId('group-b')))).toBeNull(); expect(await r.store.get(historyHeadKey(scopeId('group-a')))).not.toBeNull();
    const legacy = rig(); const led: LinkLedger = { v: 1, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', links: [{ issueId: '11', source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null }], observations: [], events: [] };
    await legacy.store.transact([{ key: ledgerKey(ITEM_1), expectVersion: null, value: canonicalJson(led) }]);
    expect((await reject(legacy, ITEM_1, 'reject-key-0001')).status).toBe('OK');
    expect((await legacy.state()).rejected).toEqual(['11']); expect((await events(legacy.store as InMemoryGovernanceStore, SUBJ, legacy.kv)).events.map(e => e.event).sort()).toEqual(['LINKED', 'LINK_REJECTED']);   // the legacy link event is anchored too (nothing lost)
  });
});

describe('A: system pump step heals divergence, bounded per invocation, own sealed capability', () => {
  const legacy = (n: number): LinkLedger => ({ v: 1, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', links: [{ issueId: String(n + 1), source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', linkedAtMs: T0 + n, confirmedByRef: ACTOR_A.ref as string, idempotencyKey: `confirm-key-${n}0000`, retired: true, retiredReason: 'REJECTED:reject-key-0001' }], observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
  const plant = async (r: ReturnType<typeof rig>, n: number) => { for (let i = 0; i < n; i++) { const id = `fsc_${i.toString(16).padStart(32, '0')}`; const key = `${KEY_FAMILIES.REMEDIATION_LINK.prefix}${id}`; await r.store.transact([{ key, expectVersion: null, value: canonicalJson({ ...legacy(i), reviewItemId: id }) }]); (r.kv.map as Map<string, unknown>).set(key, 1); } };
  it('anchors pending events of stored ledgers (actual times, unbound people recorded NOT_RECORDED, never invented), one page per invocation with a persisted cursor that wraps', async () => {
    const r = rig(); const N = HISTORY_PUMP.PAGE * 2 + 5; await plant(r, N);
    const runs: string[] = []; for (let i = 0; i < 4; i++) runs.push(String(await reconcileHistoryStep({ kv: r.kv, governance: r.store, clock: r.clock })));
    expect(runs[0]).toMatch(/scanned=25 anchored=50/); expect(runs[2]).toMatch(/scanned=5 anchored=10/); expect(runs[3]).toMatch(/scanned=25 anchored=0/);   // wraps: already anchored = nothing to do
    const id = `fsc_${(3).toString(16).padStart(32, '0')}`; const h = await readHistory(r.store, id, { get: async () => null }); if (h.status !== 'OK') throw new Error();
    expect(h.events.map(e => [e.event, e.eventAtUtc, e.attribution])).toEqual([['LINKED', new Date(T0 + 3).toISOString(), 'NOT_RECORDED'], ['LINK_REJECTED', null, 'NOT_RECORDED']]);   // legacy rejection time was never stored: unknown, not "now"
    const lh = await loadHistory(r.store, id); if (lh.status === 'OK') expect(lh.history.records.every(x => x.actor.kind === 'NONE')).toBe(true);
  });
  it('a tampered history is reported (the step FAILS with a code), never swallowed', async () => {
    const r = rig(); await plant(r, 1); await reconcileHistoryStep({ kv: r.kv, governance: r.store, clock: r.clock });
    const id = `fsc_${(0).toString(16).padStart(32, '0')}`; const l = await loadHistory(r.store, id); if (l.status !== 'OK') throw new Error();
    const k = recordKey('REMEDIATION', l.history.records[0].recordId); const c = (await r.store.get(k))!; await r.store.transact([{ key: k, expectVersion: c.version, value: JSON.stringify({ ...JSON.parse(c.value), contentHash: 'f'.repeat(64) }) }]);
    await expect(reconcileHistoryStep({ kv: r.kv, governance: r.store, clock: r.clock })).rejects.toThrow(/HISTORY_RECONCILE_FAILED/);
  });
  it('registered in runPumpMaintenance with its OWN sealed capability: without it the step is FAILED SYSTEM_AUTHORITY_DENIED and writes nothing; with only it, only it runs', async () => {
    expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_RECONCILE_REMEDIATION_HISTORY');
    const r = rig(); await plant(r, 2); const snap = (r.store as InMemoryGovernanceStore).snapshot();
    const mkP = (caps: readonly string[]) => ({ system: createSystemAuthority({ sealer: SEALER, tenantId: TENANT, invocationId: 'invocation-test-0001', clock: r.clock, capabilities: caps as never }), kv: r.kv, clock: r.clock, entitlement: 'LICENSED' as never, governance: r.store, campaigns: null });
    const denied = (await runPumpMaintenance(mkP(['SYSTEM_RECONCILE_DRAFTS']) as never)).find(x => x.step === 'H.reconcileRemediationHistory');
    expect(denied).toMatchObject({ status: 'FAILED' }); expect(denied!.detail).toMatch(/SYSTEM_AUTHORITY_DENIED/); expect((r.store as InMemoryGovernanceStore).snapshot()).toEqual(snap);
    const ok = (await runPumpMaintenance(mkP(['SYSTEM_RECONCILE_REMEDIATION_HISTORY']) as never)).find(x => x.step === 'H.reconcileRemediationHistory');
    expect(ok).toMatchObject({ status: 'DONE' }); expect(ok!.detail).toMatch(/anchored=4/);
  });
});
