/** R68: reachability evidence. (a) every key of the collection and inventory modules is either used by the gadget or on a short documented API-only list; (b) the scheduled path is reachable hop by hop through registered keys only: flag -> pump -> admission -> queue -> consumer -> evaluation -> record -> monitor view. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';

const ROOT = join(__dirname, '../../../src/gadget-ui/src');
const uiSource = (): string => { const out: string[] = [readFileSync(join(ROOT, 'main.ts'), 'utf8')]; for (const f of readdirSync(join(ROOT, 'components'))) if (f.endsWith('.ts')) out.push(readFileSync(join(ROOT, 'components', f), 'utf8')); return out.join('\n'); };
/** Keys that are deliberately API-only today, each with the reason. Adding a key to the collection or inventory module without a UI use and without an entry here fails this test. */
const API_ONLY: Readonly<Record<string, string>> = {
  ft_getCollectionJobStatus_v1: 'the start call already returns the job status and guidance; kept for clients that resume by job id',
  ft_setCollectionFlags_v1: 'kill switches and the opt-in schedule are switched by an administrator through the API; no settings screen exists yet',
  ft_listInventorySnapshots_v1: 'the view picker and before/after report cover listing; kept for integrations',
  ft_diffInventory_v1: 'the before/after report and the snapshot view cover diffs; kept for integrations and arbitrary version pairs',
  ft_verifyInventoryDocument_v1: 'the comparison verifies the file first; the stand-alone check has no button yet',
  ft_getProjectReview_v1: 'needs a project key; the gadget has no project picker yet, so it is reachable by the resolver API only (stated limitation)',
  ft_getInventorySnapshot_v1: 'used through the reviews list (listed by key in main.ts)',
};
describe('(a) UI reachability of the collection and inventory modules', () => {
  it('every key is used by the gadget or documented API-only', () => {
    const ui = uiSource();
    const keys = ENTERPRISE_MODULES.filter((m) => m.name === 'collection' || m.name === 'inventory').flatMap((m) => Object.keys(m.resolvers));
    expect(keys.length).toBeGreaterThanOrEqual(23);
    const missing = keys.filter((k) => !ui.includes(`'${k}'`) && !(k in API_ONLY));
    expect(missing, `keys with neither a UI use nor an API-only reason: ${missing.join(', ')}`).toEqual([]);
    for (const k of Object.keys(API_ONLY)) expect(keys, k).toContain(k);   // the allow list cannot go stale
    const apiOnlyReallyUnused = Object.keys(API_ONLY).filter((k) => !ui.includes(`'${k}'`));
    expect(apiOnlyReallyUnused.sort()).toEqual(['ft_diffInventory_v1', 'ft_getCollectionJobStatus_v1', 'ft_getProjectReview_v1', 'ft_listInventorySnapshots_v1', 'ft_setCollectionFlags_v1', 'ft_verifyInventoryDocument_v1']);
  });
});

describe('(b) scheduled evaluation reachability, hop by hop', () => {
  it('the opt-in flag admits a scheduled job through the pump; the consumer (app identity only) drives it; the evaluation writes POLICY_EVAL records under the selected authored policy; the monitor lists the drift; nothing in the path is reachable without the flag', async () => {
    const who = { accountId: 'SYN_admin' }; const a = makeAcceptance({ identity: 'ON' });
    const RULES = [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: {} }];
    // hop 0: nothing runs without the opt-in flag
    await a.rt.pump(); await a.rt.drain(); expect(a.rt.jobKeys().length).toBe(0); expect(a.rt.world.kvs.rawKeys('ft:gov:v1:pev:')).toEqual([]);
    // hop 1: authored policy selected for the scheduled evaluation (E06)
    expect((await a.call('ft_createPolicyVersion_v1', { policyId: 'sched-policy', expectedVersion: 0, rules: RULES }, who)).ok).toBe(true);
    expect((await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 0 }, who)).data.status).toBe('APPLIED');
    // hop 2: opt-in flag (licence-gated key)
    expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who)).ok).toBe(true);
    // hop 3: pump admits a SCHEDULED_APP job and wakes the consumer; hop 4: the consumer drives it to a terminal state
    await a.rt.pump(); await a.rt.drain(); expect(a.rt.jobKeys().length).toBeGreaterThanOrEqual(1);
    const job = (await a.rt.store.getJob(a.rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length)))!; expect(job.contextKind).toBe('SCHEDULED_APP'); expect(['COMMITTED', 'PARTIAL']).toContain(job.state);
    // hop 5: evaluation record under the authored policy; hop 6: a second scheduled day records drift
    const pev = () => a.rt.world.kvs.rawKeys('ft:gov:v1:pev:').map((k) => (a.rt.world.kvs.rawGet(k) as any).payload);
    expect(pev().find((p) => p.event === 'POLICY_EVALUATION')).toMatchObject({ policyId: 'sched-policy', policySource: 'AUTHORED' });
    await a.rt.world.advance(25 * 3_600_000); await a.rt.pump(); await a.rt.drain();
    expect(pev().filter((p) => p.event === 'DRIFT').length).toBeGreaterThanOrEqual(1);
    // hop 7: the monitor shows it through the registered key; the no-asUser static guarantee for the scheduled entries is pinned by adminAndStatic.test
    const d = (await a.call('ft_getDriftMonitor_v1', {}, who)).data; expect(d.scheduled.total).toBeGreaterThanOrEqual(1); expect(d.scheduled.note).toMatch(/app identity only/);
    // hop 8: switching the flag off stops new jobs
    const before = a.rt.jobKeys().length; expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, scheduleEnabled: false }, who)).ok).toBe(true);
    await a.rt.world.advance(25 * 3_600_000); await a.rt.pump(); await a.rt.drain(); expect(a.rt.jobKeys().length).toBe(before);
  }, 300000);
});
