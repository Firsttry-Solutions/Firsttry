/**
 * R77 operational execution, capability (b): governed bulk administration, narrowest slice (unused / duplicate custom-field clean-up), executed per chunk through the existing C3 engine with a synthetic in-memory port.
 * Pins: recommendation is deterministic and changes nothing; dependency/impact exclusions carry reasons; every chunk needs its own approval and its own explicit confirmation; stop on first non-completed chunk;
 * partial failure, post-write failure, kill switch (before and between chunks), idempotent replay; the summary never claims atomicity or automated rollback.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOT_INSPECTED, approveBulkCleanup, executeBulkCleanup, proposeBulkCleanup, recommendFieldCleanup, summariseBulkCleanup, type BulkProposal, type FieldDependencyPort, type ChunkConfirmation, type FieldInventoryEntry } from '../../../../src/domain/enterprise/writes/bulkCleanup';
import { EFFECTS_HASH } from '../../../../src/domain/enterprise/writes/trashField';
import { ctxOf, makeTrashDeps } from '../../../support/r77/writeFakes.mts';

const EMPTY = { contextIds: [], projectIds: [], screenIds: [] }; const USED = { contextIds: ['10001'], projectIds: ['10000'], screenIds: ['10010'] }; const UNK = { contextIds: null, projectIds: ['1'], screenIds: [] };
const id = (n: number) => `customfield_${n}`;
const entry = (n: number, name: string, assoc: FieldInventoryEntry['associations'], over: Partial<FieldInventoryEntry> = {}): FieldInventoryEntry => ({ fieldId: id(n), name, fieldType: 'text', state: 'ACTIVE', associations: assoc, ...over });
const unusedOnes = [1, 2, 3, 4, 5, 6, 7].map((n) => entry(10000 + n, `Unused ${n}`, EMPTY));
const INVENTORY: FieldInventoryEntry[] = [...unusedOnes, entry(10008, 'In use', USED), entry(10009, 'Unknown assoc', UNK), entry(10010, 'Old', EMPTY, { state: 'TRASHED' }), { ...entry(1, 'bad', EMPTY), fieldId: 'summary' },
  entry(10011, 'Cost centre', EMPTY, { fieldType: 'select' }), entry(10012, 'cost centre', USED, { fieldType: 'select' }), entry(10013, 'Region', EMPTY, { fieldType: 'select' }), entry(10014, 'Region', EMPTY, { fieldType: 'select' }), entry(10015, 'Truncated', EMPTY, { associationsTruncated: true })];
/** scriptable saved-filter dependency read: complete by default (no filters reference anything) */
class FakeFilterDeps implements FieldDependencyPort {
  refs = new Map<string, string[]>(); outcome: 'OK' | 'ERROR' | 'THROW' = 'OK'; asked: string[] = [];
  async readFilterReferences(fieldId: string) { this.asked.push(fieldId); if (this.outcome === 'THROW') throw new Error('boom'); if (this.outcome === 'ERROR') return { status: 'ERROR' as const, transient: false }; return { status: 'OK' as const, value: { referencingFilterIds: this.refs.get(fieldId) ?? [], scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' as const } }; }
}
const propose = (d: Parameters<typeof proposeBulkCleanup>[0], c: Parameters<typeof proposeBulkCleanup>[1], r: Parameters<typeof proposeBulkCleanup>[2], ...dep: [FieldDependencyPort | undefined] | []) => proposeBulkCleanup(d, c, r, dep.length === 0 ? new FakeFilterDeps() : dep[0]);
const A = 1, B = 2;
const reasonOf = (r: ReturnType<typeof recommendFieldCleanup>, f: string) => r.excluded.find((e) => e.fieldId === f)?.reason;

function world() {
  const ids = INVENTORY.filter((e) => e.state === 'ACTIVE' && /^customfield_/.test(e.fieldId)).map((e) => e.fieldId); const h = makeTrashDeps({ ids });
  for (const e of INVENTORY) if (ids.includes(e.fieldId)) h.port.assoc.set(e.fieldId, { contextIds: e.associations.contextIds, projectIds: e.associations.projectIds, screenIds: e.associations.screenIds });
  return h;
}
const confs = (p: BulkProposal): Record<string, ChunkConfirmation> => Object.fromEntries(p.chunks.filter((c) => c.view).map((c) => [c.changeId as string, { effectsHash: EFFECTS_HASH, planHash: c.planHash as string, actions: ['TRASH_FIELD'], itemCount: c.fieldIds.length, fieldIds: c.fieldIds }]));
async function ready() { const h = world(); const rec = recommendFieldCleanup(INVENTORY); const prop = await propose(h.deps, ctxOf(A), rec); const appr = await approveBulkCleanup(h.deps, ctxOf(B), prop); return { h, rec, prop, appr }; }

describe('DISCOVER / ANALYSE / RECOMMEND: a recommendation changes nothing and explains every exclusion', () => {
  const rec = recommendFieldCleanup(INVENTORY);
  it('candidates are unused fields and a duplicate whose sibling is in use; every other field is excluded WITH A REASON', () => {
    expect(rec.candidates.map((c) => c.fieldId)).toEqual([...unusedOnes.map((e) => e.fieldId), id(10011)]);
    expect(rec.candidates.find((c) => c.fieldId === id(10011))!.reason).toBe('DUPLICATE_NAME_AND_TYPE_UNUSED_SIBLING_IN_USE');
    expect(reasonOf(rec, id(10008))).toBe('IN_USE'); expect(reasonOf(rec, id(10009))).toBe('ASSOCIATIONS_UNKNOWN'); expect(reasonOf(rec, id(10010))).toBe('ALREADY_TRASHED'); expect(reasonOf(rec, 'summary')).toBe('NOT_A_CUSTOM_FIELD_ID');
    expect(reasonOf(rec, id(10012))).toBe('IN_USE'); expect(reasonOf(rec, id(10013))).toBe('DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY'); expect(reasonOf(rec, id(10014))).toBe('DUPLICATE_GROUP_ALL_UNUSED_REVIEW_ONLY'); expect(reasonOf(rec, id(10015))).toBe('ASSOCIATIONS_TRUNCATED');
    expect(rec.candidates.length + rec.excluded.length).toBe(INVENTORY.length);
  });
  it('it is a recommendation only: execution NONE, never atomic, UNKNOWN effects stated, chunks respect the per-execution cap, hash is deterministic and order independent', () => {
    expect(rec.execution).toBe('NONE'); expect(rec.atomic).toBe(false); expect(rec.unknownEffects).toContain('VALUES_STORED_ON_ISSUES_ARE_NOT_READ'); expect(rec.chunks.map((c) => c.fieldIds.length)).toEqual([5, 3]); expect(rec.chunks.every((c) => c.fieldIds.length <= rec.caps.perChunk)).toBe(true);
    expect(recommendFieldCleanup([...INVENTORY].reverse()).recommendationHash).toBe(rec.recommendationHash); expect(recommendFieldCleanup(INVENTORY.slice(1)).recommendationHash).not.toBe(rec.recommendationHash);
  });
  it('a recommendation larger than the daily cap is scheduled over several days', () => {
    const many = Array.from({ length: 25 }, (_, i) => entry(20000 + i, `U${i}`, EMPTY)); const r = recommendFieldCleanup(many);
    expect(r.chunks.map((c) => c.dayOffset)).toEqual([0, 0, 0, 0, 1]);
  });
  it('a name that carries person data is excluded, never proposed', () => { expect(reasonOf(recommendFieldCleanup([entry(30001, 'jane.doe@example.com', EMPTY)]), id(30001))).toBe('PERSON_DATA_IN_NAME'); });
});

describe('APPROVE > EXECUTE > VERIFY > PROVE per chunk', () => {
  it('each chunk is its own plan with its own independent approval and explicit confirmation; both verified by read-back; summary is ALL_VERIFIED but NOT atomic and has no automated rollback', async () => {
    const { h, prop, appr } = await ready(); expect(prop.chunks.map((c) => c.status)).toEqual(['PROPOSED', 'PROPOSED']); expect(new Set(prop.chunks.map((c) => c.changeId)).size).toBe(2); expect(appr.chunks.map((c) => c.status)).toEqual(['APPROVED', 'APPROVED']);
    expect(h.port.trashCalls).toHaveLength(0);
    const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); const s = summariseBulkCleanup(run);
    expect(s).toMatchObject({ verdict: 'ALL_VERIFIED', atomic: false, rollback: 'NOT_AUTOMATED_PER_ITEM_INVERSE_DESCRIBED_IN_CHUNK_VIEWS', itemsVerified: 8, itemsNotVerified: 0, stoppedBecause: null });
    expect(h.port.trashCalls).toHaveLength(8); expect(new Set(h.port.trashCalls.map((c) => c.key)).size).toBe(8); expect([...h.port.fields.entries()].filter(([, f]) => f.state === 'TRASHED').map(([k]) => k).sort()).toEqual(appr.chunks.flatMap((c) => c.fieldIds).sort());
    expect(run.chunks.every((c) => c.view!.rollback.automated === false && c.view!.rollback.steps.length === c.fieldIds.length)).toBe(true); expect(s.evidence.every((e) => e.changeId && e.planHash && e.state === 'COMPLETED')).toBe(true);
  });
  it('NEGATIVE CONTROLS: the proposer cannot approve; nothing runs without an approval, without a confirmation, or by anyone but the approver', async () => {
    const h = world(); const prop = await propose(h.deps, ctxOf(A), recommendFieldCleanup(INVENTORY));
    const self = await approveBulkCleanup(h.deps, ctxOf(A), prop); expect(self.chunks.map((c) => c.code)).toEqual(['SELF_APPROVAL_PROHIBITED', 'SELF_APPROVAL_PROHIBITED']);
    const unapproved = await executeBulkCleanup(h.deps, ctxOf(B), prop, confs(prop)); expect(h.port.trashCalls).toHaveLength(0); expect(unapproved.chunks.every((c) => c.status !== 'COMPLETED')).toBe(true);
    const appr = await approveBulkCleanup(h.deps, ctxOf(B), prop); const nobody = await executeBulkCleanup(h.deps, ctxOf(B), appr, {}); expect(nobody.stoppedBecause).toBe('CONFIRMATION_MISSING'); expect(h.port.trashCalls).toHaveLength(0);
    const wrong = await executeBulkCleanup(h.deps, ctxOf(3), appr, confs(appr)); expect(wrong.chunks[0]).toMatchObject({ status: 'REFUSED', code: 'EXECUTOR_NOT_APPROVER' }); expect(h.port.trashCalls).toHaveLength(0);
    const bad = confs(appr); const k = appr.chunks[0].changeId as string; bad[k] = { ...bad[k], planHash: 'f'.repeat(64) }; const rb = await executeBulkCleanup(h.deps, ctxOf(B), appr, bad); expect(rb.chunks[0].status).toBe('REFUSED'); expect(h.port.trashCalls).toHaveLength(0);
  });
  it('a confirmation missing for the SECOND chunk: chunk 1 runs, chunk 2 is NOT_ATTEMPTED, verdict INCOMPLETE (never ALL_VERIFIED)', async () => {
    const { h, appr } = await ready(); const c = confs(appr); delete c[appr.chunks[1].changeId as string]; const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, c); const s = summariseBulkCleanup(run);
    expect(run.chunks.map((x) => x.status)).toEqual(['COMPLETED', 'NOT_ATTEMPTED']); expect(s).toMatchObject({ verdict: 'INCOMPLETE', itemsVerified: 5, itemsNotVerified: 3, stoppedBecause: 'CONFIRMATION_MISSING' }); expect(h.port.trashCalls).toHaveLength(5);
  });
  it('PARTIAL FAILURE: the platform refuses one item of chunk 1: that chunk is PARTIAL, the run STOPS, chunk 2 is not attempted, the summary counts only read-back verified items', async () => {
    const { h, appr } = await ready(); const target = appr.chunks[0].fieldIds[2]; h.port.script = (op, fid) => (op === 'trash' && fid === target ? { status: 'FORBIDDEN' } : undefined);
    const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); const s = summariseBulkCleanup(run);
    expect(run.chunks.map((x) => x.status)).toEqual(['PARTIAL', 'NOT_ATTEMPTED']); expect(run.stoppedBecause).toBe('CHUNK_NOT_COMPLETED'); expect(s.verdict).toBe('INCOMPLETE'); expect(s.itemsVerified).toBe(2); expect(s.itemsVerified + s.itemsNotVerified).toBe(8);
    const trashed = [...h.port.fields.values()].filter((f) => f.state === 'TRASHED').length; expect(trashed).toBe(s.itemsVerified); expect(run.chunks[0].view!.rollback.steps).toHaveLength(2);
  });
  it('POST-WRITE FAILURE: the platform applies an item and then answers an error: reconciled by read, not re-sent, chunk and run complete', async () => {
    const { h, appr } = await ready(); const target = appr.chunks[0].fieldIds[1];
    h.port.script = (op, fid, _n, port) => { if (op === 'trash' && fid === target) { const f = port.fields.get(fid)!; port.fields.set(fid, { ...f, state: 'TRASHED' }); return { status: 'ERROR', transient: true }; } return undefined; };
    const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); expect(summariseBulkCleanup(run).verdict).toBe('ALL_VERIFIED'); expect(h.port.trashCalls.filter((c) => c.id === target)).toHaveLength(1); expect(h.port.trashCalls).toHaveLength(8);
  });
  it('POST-WRITE FAILURE: a 2xx answer that changed nothing is not verified: the chunk is not COMPLETED and the run stops', async () => {
    const { h, appr } = await ready(); const target = appr.chunks[0].fieldIds[0]; h.port.script = (op, fid) => (op === 'trash' && fid === target ? { status: 'OK', value: null } : undefined);
    const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); expect(run.chunks[0].status).not.toBe('COMPLETED'); expect(run.chunks[1].status).toBe('NOT_ATTEMPTED'); expect(h.port.fields.get(target)!.state).toBe('ACTIVE'); expect(summariseBulkCleanup(run).verdict).not.toBe('ALL_VERIFIED');
  });
  it('IDEMPOTENT REPLAY: executing the same approved bulk again returns the recorded outcomes and sends no write', async () => {
    const { h, appr } = await ready(); const c = confs(appr); await executeBulkCleanup(h.deps, ctxOf(B), appr, c); const n = h.port.calls.length;
    const again = await executeBulkCleanup(h.deps, ctxOf(B), appr, c); expect(h.port.calls).toHaveLength(n); expect(summariseBulkCleanup(again).verdict).toBe('ALL_VERIFIED');
    const reprop = await propose(h.deps, ctxOf(A), recommendFieldCleanup(INVENTORY)); expect(reprop.chunks.every((c) => c.status === 'PROPOSE_REFUSED' && c.code === 'ALREADY_TRASHED')).toBe(true); expect(h.port.calls.filter((c) => c.op === 'trash')).toHaveLength(8);   // a second proposal of the same clean-up is refused by the live state, nothing is written
  });
});

describe('emergency kill switch', () => {
  it('off before the run: nothing is written and the run is stopped with the reason; the flag off refuses every proposal', async () => {
    const { h, appr } = await ready(); h.kill.allow = false; const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); expect(run.stoppedBecause).toBe('KILL_SWITCH_OFF'); expect(h.port.trashCalls).toHaveLength(0); expect(run.chunks.every((c) => c.status === 'NOT_ATTEMPTED')).toBe(true);
    const off = world(); off.env.ENTERPRISE_WRITE_TRASH_FIELD = 'false'; const p = await propose(off.deps, ctxOf(A), recommendFieldCleanup(INVENTORY)); expect(p.chunks.every((c) => c.status === 'PROPOSE_REFUSED' && c.code === 'WRITE_DISABLED')).toBe(true);
  });
  it('flipped BETWEEN chunks (after the fifth write): chunk 2 is not attempted with reason KILL_SWITCH_OFF; exactly five writes happened', async () => {
    const { h, appr } = await ready(); h.port.script = (op, _f, n) => { if (op === 'trash' && n === 5) h.kill.allow = false; return undefined; };
    const run = await executeBulkCleanup(h.deps, ctxOf(B), appr, confs(appr)); expect(h.port.trashCalls).toHaveLength(5); expect(run.stoppedBecause).toBe('KILL_SWITCH_OFF'); expect(run.chunks.map((c) => c.status)).toEqual(['COMPLETED', 'NOT_ATTEMPTED']); expect(summariseBulkCleanup(run).verdict).toBe('INCOMPLETE');
  });
  it('an unreadable switch is a closed switch', async () => {
    const { h, appr } = await ready(); const deps = { ...h.deps, killSwitchAllows: async () => { throw new Error('flags store down'); } }; const run = await executeBulkCleanup(deps, ctxOf(B), appr, confs(appr)); expect(run.stoppedBecause).toBe('KILL_SWITCH_OFF'); expect(h.port.trashCalls).toHaveLength(0);
  });
});

describe('dependency / impact check is repeated live before anything is proposed', () => {
  it('a field that became in use, or whose associations can no longer be read, after the recommendation is dropped with a reason and never proposed', async () => {
    const h = world(); const rec = recommendFieldCleanup(INVENTORY); h.port.assoc.set(id(10002), USED); h.port.script = (op, fid) => (op === 'assoc' && fid === id(10003) ? { status: 'ERROR', transient: true } : undefined);
    const p = await propose(h.deps, ctxOf(A), rec); const all = p.chunks.flatMap((c) => c.fieldIds); expect(all).not.toContain(id(10002)); expect(all).not.toContain(id(10003)); expect(all).toHaveLength(6);
    expect(p.recommendation.excluded.filter((e) => e.reason.startsWith('LIVE_RECHECK')).map((e) => `${e.fieldId}:${e.reason}`)).toEqual([`${id(10002)}:LIVE_RECHECK_IN_USE`, `${id(10003)}:LIVE_RECHECK_UNKNOWN`]); expect(p.recommendationHash).not.toBe(rec.recommendationHash);
  });
});

describe('"apparently unused" is never conclusive: dependency evidence is required and the uninspected surface is named', () => {
  it('every candidate is APPARENTLY_UNUSED_NOT_CONCLUSIVE and the recommendation names what is NOT inspected (issue values, automation rules, private filters)', () => {
    const rec = recommendFieldCleanup(INVENTORY); expect(rec.candidates.length).toBeGreaterThan(0); expect(rec.candidates.every((c) => c.assessment === 'APPARENTLY_UNUSED_NOT_CONCLUSIVE')).toBe(true);
    expect(rec.conclusive).toBe(false); expect(rec.executionAuthority).toBe('NONE_RECOMMENDATION_ONLY'); expect(rec.notInspected).toEqual(NOT_INSPECTED);
    for (const k of ['STORED_ISSUE_FIELD_VALUES', 'AUTOMATION_RULES', 'PRIVATE_FILTERS_OF_OTHER_USERS']) expect(rec.notInspected).toContain(k);
  });
  it('a saved filter that references the field drops the candidate at proposal (never proposed)', async () => {
    const h = world(); const dep = new FakeFilterDeps(); dep.refs.set(id(10002), ['10500']); const p = await propose(h.deps, ctxOf(A), recommendFieldCleanup(INVENTORY), dep);
    expect(p.chunks.flatMap((c) => c.fieldIds)).not.toContain(id(10002)); expect(p.recommendation.excluded).toContainEqual({ fieldId: id(10002), reason: 'LIVE_RECHECK_REFERENCED_BY_FILTER' });
  });
  it('NO dependency port, an unreadable one, an incomplete scan, or a throwing one: NOTHING is proposed, every candidate is refused as DEPENDENCY_UNKNOWN', async () => {
    for (const mode of ['none', 'ERROR', 'THROW'] as const) {
      const h = world(); const dep = mode === 'none' ? undefined : Object.assign(new FakeFilterDeps(), { outcome: mode });
      const p = await propose(h.deps, ctxOf(A), recommendFieldCleanup(INVENTORY), dep);
      expect(p.chunks.flatMap((c) => c.fieldIds), mode).toEqual([]); expect(p.recommendation.excluded.filter((e) => e.reason === 'LIVE_RECHECK_DEPENDENCY_UNKNOWN').length, mode).toBeGreaterThan(0);
    }
  });
  it('a DUPLICATE name is never sufficient authority: with the dependency scan unavailable a duplicate-name candidate is refused as well', async () => {
    const dupInv: FieldInventoryEntry[] = [entry(10013, 'Region', EMPTY, { fieldType: 'select' }), entry(10014, 'Region', EMPTY, { fieldType: 'select' }), entry(10016, 'Region', USED, { fieldType: 'select' })];
    const rec = recommendFieldCleanup(dupInv); expect(rec.candidates.map((c) => c.reason)).toContain('DUPLICATE_NAME_AND_TYPE_UNUSED_SIBLING_IN_USE');
    const ids = dupInv.map((e) => e.fieldId); const h = makeTrashDeps({ ids }); for (const e of dupInv) h.port.assoc.set(e.fieldId, e.associations as never);
    const dep = Object.assign(new FakeFilterDeps(), { outcome: 'ERROR' as const }); const p = await propose(h.deps, ctxOf(A), rec, dep); expect(p.chunks.flatMap((c) => c.fieldIds)).toEqual([]);
  });
  it('the signed-off recommendation alone never executes anything: no write is sent by recommend or by a refused proposal', async () => {
    const h = world(); const dep = Object.assign(new FakeFilterDeps(), { outcome: 'ERROR' as const }); recommendFieldCleanup(INVENTORY); await propose(h.deps, ctxOf(A), recommendFieldCleanup(INVENTORY), dep); expect(h.port.trashCalls).toHaveLength(0);
  });
});

describe('source discipline', () => {
  it('the module calls only the governed workflow functions: no direct write method, no platform vocabulary, no clock', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/bulkCleanup.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/\.trashField\(|\.restoreField\(|requestJira|@forge|Date\.now|new Date\(|fetch\(|process\.env|\/rest\/|Jira/);
  });
});
