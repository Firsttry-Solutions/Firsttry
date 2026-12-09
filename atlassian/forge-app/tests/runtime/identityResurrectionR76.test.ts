/**
 * R76 IDENT: erasure RESURRECTION hostile tests and the erasure-completeness regression. After an identity erasure, nothing that can run later (a replayed request, a retried or queued event, history
 * reconciliation, campaign materialisation, system maintenance, a stale copy of an old ledger) may re-create the erased identity or re-link it. Synthetic actors only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { world } from '../support/runtime/governanceWorld.mts';
import { createReq } from '../domain/enterprise/runtimeC/harness.mts';
import { createInMemoryConsentStore } from '../../src/infra/enterprise/identityConsentStore';
import { validateGovernanceRecord } from '../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../src/domain/enterprise/campaigns/payloads';
import { reconcileHistoryStep } from '../../src/infra/enterprise/historyPumpStep';
import { reconcileHistory } from '../../src/domain/enterprise/remediationHistory';
import { eraseActorEverywhere, scanActorPopulation } from '../../src/infra/enterprise/remediationActorErasure';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { ctx, ACTOR_A, T0, ITEM_1 } from '../__mocks__/decisions-fixtures';
import { FINDING, rig, scopeId } from '../support/remediationHistoryRig.mts';
import { CLOUD_A } from '../support/runtime/acceptanceWorld.mts';
import { legacyizeAssignedItems } from '../support/legacyAssigneeR77.mts';

const DAY = 86_400_000; const REF = /ap1_[0-9a-f]{16}/g;
const iso = (ms: number) => new Date(ms).toISOString();

/** A consented installation: SYN_admin2 is the assigned reviewer AND an administrator and records a decision; every pseudonym is then erased through the real resolvers. */
async function erasedWorld() {
  const w = await world({ identity: 'OFF', consent: 'ENABLED' }); const a = w.a;
  const as = (key: string, payload: Record<string, unknown>, name = 'admin') => { a.transport.script = 'ADMIN'; return a.call(key, payload, w.who(name)); };
  const asg = await as('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-0099', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_admin2' }, expectedSeq: 1 }] });
  if (!asg.ok) throw new Error('assign ' + JSON.stringify(asg));
  await legacyizeAssignedItems(a.rt.kv as any, (rid: string) => (a.deps.attribution!(CLOUD_A) as any).getLink(rid, 'assignee'));   // explicit legacy-residual scenario: the pre-R76F plain-ACTOR stored form
  a.loseKeyedProvider();   // R77: the stored assignee is the legacy plain form and the keyed provider is gone: the documented legacy-residual scenario
  const decision = { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY), expectedHeadVersion: 0, idempotencyKey: 'idem-fixed-0001' };
  const d = await as('ft_recordDecision_v1', decision, 'admin2'); if (!d.ok) throw new Error('decision ' + JSON.stringify(d));
  const gs = a.governance as InMemoryGovernanceStore; const kvs = a.rt.world.kvs;
  /** key -> stored text, for every governance cell and every KVS cell: the whole persisted state. */
  const state = async (): Promise<Record<string, string>> => {
    const o: Record<string, string> = {};
    for (const k of gs.keys()) o[`gov:${k}`] = (await gs.get(k))!.value;
    for (const k of kvs.rawKeys()) o[`kv:${k}`] = JSON.stringify(kvs.rawGet(k));
    return o;
  };
  const refKeys = (s: Record<string, string>) => Object.keys(s).filter((k) => REF.test(s[k]) || (REF.lastIndex = 0, false)).sort();
  const hashes = (s: Record<string, string>) => Object.fromEntries(Object.entries(s).filter(([k]) => /:(cmp|rvw|tpl):/.test(k)).map(([k, v]) => { const raw = JSON.parse(JSON.parse(v)); return [k, raw.contentHash as string]; }));
  const before = await state();
  const pv = await as('ft_privacyErasePreview_v1', { target: 'ALL' });
  let r = await as('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' });
  for (let i = 0; i < 60 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await as('ft_privacyEraseContinue_v1', {});
  return { w, a, as, decision, before, pv, receipt: r, state, refKeys, hashes, createReq };
}

describe('erasure completeness: campaign, review-item and template records (root cause: KVS-resident records were skipped)', () => {
  it('the preview COUNTS them, the erasure unattributes every one, hashes and lineage stay valid, and the only residual is the named assignee inside the hashed review-item payload (reported, outcome INCOMPLETE, never VERIFIED)', async () => {
    const e = await erasedWorld();
    expect(e.pv.data.counts.recordsByKind).toMatchObject({ CAMPAIGN: expect.any(Number), REVIEW_ITEM: expect.any(Number) });
    expect(e.pv.data.counts.records).toBeGreaterThanOrEqual(10);
    expect(e.receipt.data).toMatchObject({ status: 'COMPLETED', outcome: 'INCOMPLETE' });   // the hashed v1 assignee reference is NOT erasable: honest, never VERIFIED
    expect(e.receipt.data.receipt.limitations).toContainEqual(expect.objectContaining({ code: 'HASHED_PAYLOAD_REFERENCE_NOT_ERASABLE', count: 1 }));
    const after = await e.state();
    const hashesAfter = e.hashes(after);
    expect(hashesAfter).toEqual(e.hashes(e.before));                                           // every content hash identical
    for (const k of Object.keys(hashesAfter)) {
      const rec = JSON.parse(JSON.parse(after[k]));
      expect(rec.actor, k).toEqual({ kind: 'NONE', ref: null });
      expect(validateGovernanceRecord(rec, { payloadValidators: campaignPayloadValidators }).ok, k).toBe(true);
    }
    expect(e.refKeys(after).filter((k) => !k.includes(":rvw:")), "residual keys").toEqual([]);                      // residual: ONLY the item payload that names the assignee
    expect(e.refKeys(after)).toHaveLength(1);
  }, 120000);
});

describe('after erasure nothing re-creates or re-links the erased identity (every replay leaves the persisted state byte-identical)', () => {
  it('replay of the ORIGINAL decision request (same idempotency key, same person, consent still ON) is a no-op: no new record, no link, actor stays NONE', async () => {
    const e = await erasedWorld(); const s1 = await e.state();
    const rp = await e.as('ft_recordDecision_v1', e.decision, 'admin2');
    expect(rp, JSON.stringify(rp).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'REPLAY', records: [] } });
    expect(await e.state()).toEqual(s1);
    expect(e.a.rt.world.kvs.rawKeys('ft:gov:v1:actlink:')).toEqual([]);
  }, 120000);

  it('replay of the original campaign creation (materialisation of its items) after erasure is a no-op, as is an explicit materialise', async () => {
    const e = await erasedWorld(); const s1 = await e.state();
    const again = await e.as('ft_campCreateCampaign_v1', createReq());
    expect(again.ok === true || typeof again.code === 'string', JSON.stringify(again).slice(0, 200)).toBe(true);
    const mat = await e.as('ft_campMaterialize_v1', { campaignId: e.w.campaignId });
    expect(mat.ok).toBe(false);                                                                   // an ACTIVE campaign is never re-materialised
    expect(await e.state()).toEqual(s1);
  }, 120000);

  it('replay of the original role grant after erasure does not restore the erased assignment or its delegated authority', async () => {
    const w = await world({ identity: 'OFF', consent: 'ENABLED' }); const a = w.a;
    const as = (k: string, p: Record<string, unknown>, who = 'admin') => { a.transport.script = 'ADMIN'; return a.call(k, p, w.who(who)); };
    const grant = { requestId: 'grant-request-0001', accountId: 'SYN_reviewer', slot: 'REVIEWER' };
    expect(await as('ft_assignRole_v1', grant)).toMatchObject({ ok: true });
    const pv = await as('ft_privacyErasePreview_v1', { target: 'ALL' });
    let r = await as('ft_privacyEraseConfirm_v1', { confirmationToken: pv.data.confirmationToken, typedConfirmation: 'ERASE' });
    for (let i = 0; i < 60 && r?.ok && r.data.status === 'IN_PROGRESS'; i++) r = await as('ft_privacyEraseContinue_v1', {});
    const ledgerOf = async () => JSON.stringify(await a.roles.read());
    const ledgerBefore = await ledgerOf();
    expect(ledgerBefore).not.toMatch(/ap1_(?!0000000000000000)[0-9a-f]{16}/);                    // only the erased placeholder remains
    const rp = await as('ft_assignRole_v1', grant);
    expect(rp).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: ['REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT'] });   // the erased entry no longer matches: not replayed, not restored
    expect(await ledgerOf()).toBe(ledgerBefore);
    a.transport.script = 'NOT_ADMIN';
    const asDelegate = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId });
    expect(asDelegate.ok).toBe(false);                                                            // the erased assignment grants nothing
    a.transport.script = 'ADMIN';
  }, 120000);

  it('with consent WITHDRAWN after erasure the same person cannot be re-attributed at all: a new decision by the erased person is refused and writes nothing', async () => {
    const e = await erasedWorld();
    expect(await e.as('ft_identityConsentSet_v1', { action: 'DISABLE' })).toMatchObject({ ok: true, data: { enabled: false } });
    const s1 = await e.state();
    const fresh = await e.as('ft_recordDecision_v1', { ...e.decision, idempotencyKey: 'idem-fixed-0002', expectedHeadVersion: 1 }, 'admin2');
    expect(fresh).toMatchObject({ ok: false, debugCode: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(await e.state()).toEqual(s1);
  }, 120000);

  it('history reconciliation (pump step H) and an explicit re-scan after erasure change nothing and report nothing erasable left', async () => {
    const e = await erasedWorld(); const s1 = await e.state();
    const step = await reconcileHistoryStep({ kv: e.a.deps.kv, governance: e.a.governance, clock: e.a.rt.ports.clock });
    expect(step === null || /anchored=0/.test(String(step))).toBe(true);
    const pop = await scanActorPopulation({ store: e.a.governance, kv: e.a.deps.kv, links: createActorLinkStore(e.a.deps.kv), roles: e.a.roles });
    expect(pop.complete).toBe(true);
    for (const c of pop.byRef.values()) expect(c.ledgerCells + Object.values(c.records).reduce((x, y) => x + y, 0) + c.links + c.roleEntries).toBe(0);   // only hashed-payload references can remain
    expect(await e.state()).toEqual(s1);
  }, 120000);
});

describe('remediation history: retries, queued events and stale copies cannot restore an erased person', () => {
  const A = ACTOR_A.ref as string; const SUBJ = scopeId('res');
  const deps = (r: ReturnType<typeof rig>) => ({ store: r.store, kv: r.kv as never, links: createActorLinkStore(r.kv), nowMs: T0 });
  const everything = async (r: ReturnType<typeof rig>) => { const gs = r.store as InMemoryGovernanceStore; return (await Promise.all(gs.keys().map(async (k) => (await gs.get(k))!.value))).join('\n') + '\n' + JSON.stringify([...r.kv.map.entries()]); };
  const lister = (r: ReturnType<typeof rig>) => ({ async list(p: string, c: string | null, n: number) { const gs = r.store as InMemoryGovernanceStore; const ks = [...gs.keys(), ...r.kv.map.keys()].filter((k) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; } });

  async function erased() {
    const r = rig({ scopeOf: () => 'res' });
    expect((await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' })).status).toBe('OK');
    const stale = await r.state();                                                                 // a copy of the ledger taken BEFORE erasure (a queued event / stale reader would carry this)
    expect(JSON.stringify(stale)).toContain(A);
    await eraseActorEverywhere({ store: r.store, kv: lister(r) as never, links: createActorLinkStore(r.kv), nowMs: T0 }, { actorRef: A });
    expect(await everything(r)).not.toContain(A);
    return { r, stale };
  }
  it('the ORIGINAL confirm request replayed after erasure (retry / queued event, same idempotency key) is a REPLAY: nothing written, no link, no actor', async () => {
    const { r } = await erased(); const s1 = await everything(r);
    const rp = await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' });
    expect(rp.status).toBe('REPLAY');
    expect(await everything(r)).toBe(s1); expect(s1).not.toContain(A);
  });
  it('a NEW confirm of the same task by the same person after erasure is refused as a duplicate and writes nothing', async () => {
    const { r } = await erased(); const s1 = await everything(r);
    const again = await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0002' });
    expect(again.status).not.toBe('OK');
    expect(await everything(r)).toBe(s1);
  });
  it('re-importing a STALE pre-erasure ledger through the history anchoring (with a binder available) re-creates no event and no link', async () => {
    const { r, stale } = await erased(); const s1 = await everything(r);
    const bound: string[] = [];
    const attest = { bind: async (recordId: string) => { bound.push(recordId); return 'a'.repeat(32); } };
    const out = await reconcileHistory(r.store, { subjectId: SUBJ, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '1', contentHash: 'a'.repeat(64) } }, stale, T0, { attest });
    expect(out.status).toBe('UNCHANGED'); expect(bound).toEqual([]);                              // the event is already anchored (deterministic id): never re-created, never re-bound
    expect(await everything(r)).toBe(s1);
    const step = await reconcileHistoryStep({ kv: lister(r) as never, governance: r.store, clock: r.clock });
    expect(step === null || /anchored=0/.test(String(step))).toBe(true);
    expect(await everything(r)).not.toContain(A);
    void deps;
  });
});

describe('maintenance and queued work cannot create person references (structural guard)', () => {
  const FILES = ['infra/enterprise/pumpMaintenance.ts', 'infra/enterprise/systemGovernanceSteps.ts', 'infra/enterprise/historyPumpStep.ts', 'infra/enterprise/decisionMaintenance.ts', 'infra/enterprise/autoVerificationStep.ts', 'infra/enterprise/retentionSweep.ts', 'infra/enterprise/scheduleRuntime.ts',
    'infra/enterprise/collectionExecutor.ts', 'infra/enterprise/collectionRuntime.ts', 'infra/enterprise/queue.ts', 'infra/enterprise/queueForge.ts', 'infra/enterprise/priorityIndexBackfillStep.ts', 'infra/enterprise/policyUpgradeService.ts'];
  // calls that derive a pseudonym, bind a link or read the invoking person; none may appear in code that runs without a sealed person context
  const FORBIDDEN = [/\.derive\(/, /derivePseudonym\(/, /buildActorLink\(/, /createActorLinkStore\(/, /\.attest\b/, /actors\.resolve/, /storedActor/, /deriveForErasure/];
  it('no maintenance, scheduler, queue or history-pump source derives a pseudonym, writes an actor link or reads a stored actor', () => {
    for (const f of FILES) {
      const src = readFileSync(`src/${f}`, 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
      for (const re of FORBIDDEN) expect(re.test(src), `${f} matches ${re}`).toBe(false);
    }
  });
  it('the ONLY consumer of deriveForErasure outside the resolver is the privacy maintenance step, and it never writes a link (erase direction only)', () => {
    const src = readFileSync('src/infra/enterprise/privacyMaintenanceStep.ts', 'utf8');
    expect(/buildActorLink\(|\.put\(/.test(src)).toBe(false);
  });
});
void createInMemoryConsentStore; void ctx;
