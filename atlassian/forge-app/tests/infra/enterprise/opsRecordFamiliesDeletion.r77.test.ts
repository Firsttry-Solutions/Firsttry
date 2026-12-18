/**
 * R77 privacy/deletion proof for the ops-journey record families (governed change plans, recommendations, inbox decisions, bulk chunks, inventory snapshots and drafts, monitor output).
 * Runs the REAL journeys over an in-memory kv with the REAL change store, then proves: every written key is compliant (namespace, length, charset), registered, mapped to a family whose disposition is
 * DELETED_BY_COMPLETE_DELETION, carries a retention ttl, holds no raw account id; and the shipped delete-all step leaves nothing. Negative controls: an unregistered key is flagged, and a leftover key is reported.
 */
import { describe, it, expect } from 'vitest';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { KVS_KEY_MAX_LENGTH, familyForKey } from '../../../src/domain/enterprise/storageKeys';
import { STORAGE_REGISTRY, unregisteredKeys, registryRowsOfKey } from '../../../src/domain/enterprise/deletionCoverage';
import { installationKeys, deleteEnterpriseStep } from '../../../src/infra/enterprise/deletionWiring';
import { detectDriftRecommendationsStep } from '../../../src/infra/enterprise/opintelDriftStep';
import { collectObservation } from '../../../src/infra/enterprise/opintelRecert';
import { journeyWorld } from '../../support/r77/journeyWorld.mts';

async function exercise() {
  const w = journeyWorld({ realStore: true });
  const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10001', acknowledgeEffects: EFFECTS_HASH }, 1); expect(p.ok, JSON.stringify(p)).toBe(true);
  const ap = await w.invoke('ft_opsJourneyApprove_v1', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: p.data.recommendation.recId }, 2); expect(ap.ok, JSON.stringify(ap)).toBe(true);
  const q = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: 'customfield_10003', acknowledgeEffects: EFFECTS_HASH }, 1); expect(q.ok).toBe(true);
  const c = await w.invoke('ft_opsInboxCancel_v1', { recId: q.data.recommendation.recId, changeId: q.data.view.changeId }, 2); expect(c.ok, JSON.stringify(c)).toBe(true);
  const b = await w.invoke('ft_opsBulkPropose_v1', { fieldIds: ['customfield_10005', 'customfield_10006'], acknowledgeEffects: EFFECTS_HASH }, 1);
  w.jira.fields.get('customfield_10002')!.name = 'Team renamed'; await w.collect('del-inv-0002');
  await detectDriftRecommendationsStep({ kv: w.kv, clock: { nowMs: () => w.clock.t } as never });
  const l = await w.invoke('ft_opsInboxList_v1', {}, 1); const drift = l.data.items.find((i: any) => i.kind.startsWith('DRIFT_')); if (drift) await w.invoke('ft_opsInboxApprove_v1', { recId: drift.recId }, 2);
  const grants = { status: 'EVALUATED', projectsFailed: 0, projects: [{ key: 'AAA', name: 'A', style: 'classic', schemeId: '1', schemeName: 'S', browse: { anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [{ name: 'g', via: 'direct' }], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] }, administer: { anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [] } }] };
  await collectObservation(w.kv, new Date(w.clock.t).toISOString(), async () => ({ status: 'OK', run: { runId: 'r-del', contentHash: 'h'.repeat(64), grants: grants as never } }));   // recertification observation + decision ledger
  const rd = await w.invoke('ft_recertDecide_v1', { key: 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:g', outcome: 'REVOKE_REQUESTED' }, 1); expect(rd.ok, JSON.stringify(rd)).toBe(true);
  return { w, b };
}

describe('ops-journey record families: enumeration and delete-all', () => {
  it('every key the journeys write is compliant, registered, deletion-covered, retention-bounded, and free of raw account ids', async () => {
    const { w } = await exercise(); const keys = [...w.kv.data.keys()];
    expect(keys.length).toBeGreaterThan(8); expect(keys.some((k) => k.includes(':rcd:')) && keys.some((k) => k.includes(':rco:')), 'recertification ledger and observation keys are written').toBe(true);
    expect(unregisteredKeys(keys)).toEqual([]);
    for (const k of keys) {
      expect(k.length, k).toBeLessThanOrEqual(KVS_KEY_MAX_LENGTH); expect(k, k).toMatch(/^[A-Za-z0-9:._-]+$/); expect(familyForKey(k.slice(k.indexOf('ft:gov:v1:')) ) ?? registryRowsOfKey(k)[0], k).toBeTruthy();
      const rows = registryRowsOfKey(k).map((id) => STORAGE_REGISTRY.find((r) => r.id === id)!); expect(rows.length, k).toBeGreaterThan(0); expect(rows.every((r) => r.disposition === 'DELETED_BY_COMPLETE_DELETION'), k).toBe(true);
      const t = w.kv.ttls.get(k) as { unit: string; value: number } | undefined; expect(t?.unit, `ttl for ${k}`).toBe("DAYS"); expect(t!.value, k).toBeGreaterThan(0); expect(t!.value, k).toBeLessThanOrEqual(365);
    }
    const blob = JSON.stringify([...w.kv.data.values()]); expect(blob).not.toMatch(/accountId|"account-\d|712020:|557058:/);   // actor refs are pseudonyms (HMAC), not raw account ids
    const families = new Set(keys.map((k) => familyForKey(k.slice(k.indexOf('ft:gov:v1:'))))); expect(families.has('WRITE_CHANGE')).toBe(true); expect(families.has('EXCEPTION_LEDGER')).toBe(true);
  });
  it('the shipped delete-all step removes every one of those records (recommendations, plans, bulk chunks, inbox decisions, snapshots)', async () => {
    const { w } = await exercise(); expect((await installationKeys(w.kv as never, false)).length).toBeGreaterThan(8);
    let r: any; for (let i = 0; i < 40; i++) { r = await deleteEnterpriseStep({ kv: w.kv as never, entityListing: false } as never, { runIds: [], mode: 'FULL', fingerprint: 'f', entityListing: false, moreRuns: false } as never, {}); if (r.done) break; }
    expect(r.done, JSON.stringify(r.remaining)).toBe(true); expect(await installationKeys(w.kv as never, false)).toEqual([]);
    const left = [...w.kv.data.keys()].filter((k) => registryRowsOfKey(k).length > 0); expect(left).toEqual([]);
  });
  it('NEGATIVE: a planted key outside every registered family is flagged and is not claimed deleted', async () => {
    const { w } = await exercise(); w.kv.data.set('ft:gov:v1:zz_unregistered:tenant:x', { approvedBy: 'someone' });
    expect(unregisteredKeys([...w.kv.data.keys()])).toEqual(['ft:gov:v1:zz_unregistered:tenant:x']);
    for (let i = 0; i < 40; i++) { const r: any = await deleteEnterpriseStep({ kv: w.kv as never, entityListing: false } as never, { runIds: [], mode: 'FULL', fingerprint: 'f', entityListing: false, moreRuns: false } as never, {}); if (r.done) break; }
    expect(w.kv.data.has('ft:gov:v1:zz_unregistered:tenant:x')).toBe(true);   // never enumerated, so never reported as proven
  });
});
