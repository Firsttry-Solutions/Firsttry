/**
 * TRUSTED RECOVERY, COMPOSED (R77): capture -> sign (SYNTHETIC test seed) -> verify provenance/completeness -> drift -> identify the supported recovery operation -> governed plan -> independent approval -> dry run -> explicit confirm
 * -> execute -> read back -> verify, through the REAL composeOpsWiring (backup + restore over ONE KV and ONE synthetic Jira). Trust is ONE source for both halves: FT_SNAPSHOT_POLICY_JSON (the signer is the only test seam).
 * Negative controls: wrong installation, wrong environment, unknown/revoked key, incomplete snapshot, modified payload, stale configuration, changed access policy, unsupported operation. LOCAL_PROVEN on synthetic material only:
 * no real key, no hosted claim, no production signing.
 */
import { describe, it, expect } from 'vitest';
import { composeOpsWiring } from '../../../variants/ops-composed/compose';
import { opsBackupModule } from '../../../src/resolvers/enterprise/modules/opsBackup';
import { opsRestoreModule } from '../../../src/resolvers/enterprise/modules/opsRestore';
import { configRestoreEngine } from '../../../src/domain/enterprise/writes/configRestore';
import { memoryKv } from '../../support/r77/journeyWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';
import { AuditSink, actorOf } from '../../support/r77/writeFakes.mts';
import { sourcePortOf } from '../../support/r77/backupWorld.mts';
import { C9_POLICY, C9_SEED, C9_OTHER_SEED, C9_KEY, c9HistoryEntry } from '../../support/r77/governedFixtures.mts';

const EFF = configRestoreEngine.effectsHash;
const ACCESS_OK = JSON.stringify({ version: 'p1', allowedComponents: ['C5_PERMISSION', 'C6_ROLE_ACTOR'], deniedPermissions: [] });
interface Opt { policy?: object | null; signer?: { seedHex: string; generation: number } | null; tenant?: string; accessPolicy?: string | null; signingEnv?: string }

function world(o: Opt = {}) {
  const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE').addScheme('10000').addRole('OPS', '10002').withGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors').withGroupActor('OPS', '10002', 'legacy-actors');
  const sch = jira.schemes.get('10000')!; sch.grants = sch.grants.filter((g: any) => g.holder.type === 'group'); for (const g of ['temp-contractors', 'legacy-actors']) jira.groups.add(g);
  const kv = memoryKv(); const audit = new AuditSink(); const clock = { t: Date.parse('2026-12-14T10:00:00Z') }; const log: string[] = []; const script = { fn: null as any };
  const env: Record<string, string | undefined> = { ENTERPRISE_SNAPSHOT_COLLECTOR: 'true', ENTERPRISE_SIGNING_ENVIRONMENT: o.signingEnv ?? 'staging', ENTERPRISE_WRITE_CONFIG_RESTORE: 'true' };
  if (o.policy !== null) env.FT_SNAPSHOT_POLICY_JSON = JSON.stringify(o.policy ?? { trustedFingerprints: C9_POLICY.trustedFingerprints, keyHistory: C9_POLICY.keyHistory });
  if (o.accessPolicy !== null) env.FT_RESTORE_ACCESS_POLICY_JSON = o.accessPolicy ?? ACCESS_OK;
  const signer = o.signer === null ? undefined : (o.signer ?? { seedHex: C9_SEED, generation: 1 });
  const wired = composeOpsWiring({ kv, env: () => env, transport: jira as never, removalTransport: jira as never, nowMs: () => clock.t, snapshotReadPort: () => sourcePortOf(jira, script, log), snapshotTrust: () => ({ policy: null, ...(signer ? { signer } : {}) }) });
  let tenant = o.tenant ?? 'tenant-A';
  const call = (who: number) => ({ key: 'k', capability: 'APPROVE', auth: { tenantId: tenant }, attribution: { state: 'PERSISTABLE', persistable: true, storedActor: actorOf(who) }, authz: { adminCheck: 'VERIFIED_ADMIN', entitlement: 'LICENSED' }, verifier: null,
    deps: { kv, clock: { nowMs: () => clock.t }, flagEnv: () => env, audit: { append: (i: any) => audit.append(i) }, ...wired } } as any);
  const run = async (m: any, k: string, p: Record<string, unknown>, who: number): Promise<any> => { clock.t += 1000; return m.resolvers[k]({ payload: p }, call(who)); };
  const bk = (k: string, p: Record<string, unknown> = {}, who = 1) => run(opsBackupModule, `ft_opsBackup${k}_v1`, p, who);
  const rs = (k: string, p: Record<string, unknown> = {}, who = 1) => run(opsRestoreModule, `ft_opsRestore${k}_v1`, p, who);
  return { jira, kv, env, log, script, bk, rs, setTenant: (t: string) => { tenant = t; } };
}
type W = ReturnType<typeof world>;
const snap = async (w: W) => {
  const en = await w.rs('Enable', {}, 1); expect(en.ok, JSON.stringify(en)).toBe(true);   // the composed restore switch (own flag + own switch)
  const r = await w.bk('Run', { clientRequestId: 'req-00000001' }); expect(r.ok, JSON.stringify(r)).toBe(true); return r.data as { snapshotId: string; digest: string; status: string; provenance: string }; };
const drift = (w: W) => { w.jira.schemes.get('10000')!.grants = []; w.jira.fields.get('customfield_10001')!.state = 'TRASHED'; w.jira.roles.get('OPS|10002')!.actors = w.jira.roles.get('OPS|10002')!.actors.filter((a: any) => a.type !== 'atlassian-group-role-actor'); };
const confirmOf = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['CONFIG_RESTORE'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
async function propose(w: W, s: { snapshotId: string; digest: string }, recId: string) { return w.rs('Propose', { recId, snapshotId: s.snapshotId, snapshotDigest: s.digest, acknowledgeEffects: EFF }); }
async function recommend(w: W, s: { snapshotId: string }) { const q = await w.bk('Recommend', { snapshotId: s.snapshotId }); expect(q.ok, JSON.stringify(q)).toBe(true); return q.data.created as Array<{ recId: string }>; }
/** a refusal is either ok:false or an explicit ok:true answer whose data.status is REFUSED/NOT_VERIFIED with a code; in no case is a recommendation queued */
const notQueued = (q: any, code?: string) => { expect(q.ok ? (q.data.created ?? []) : [], JSON.stringify(q)).toEqual([]); if (q.ok) { expect(['REFUSED', 'NOT_VERIFIED']).toContain(q.data.status); if (code) expect(q.data.code).toBe(code); } };
const mutateStoredPayload = (w: W) => { for (const [k, v] of w.kv.data) if (k.startsWith('ft:gov:v1:csnp:') && k.includes(':c:')) { const t = JSON.stringify(v); const m = t.replace('temp-contractors', 'temp-contractorz'); expect(m).not.toBe(t); w.kv.data.set(k, typeof v === 'string' ? m : JSON.parse(m)); return; } throw new Error('no stored chunk found'); };

describe('trusted recovery journey (composed, synthetic signing material)', () => {
  it('capture -> signed -> verified -> drift -> recommended -> planned -> independently approved -> dry run -> confirmed execute -> read back -> verified', async () => {
    const w = world(); const s = await snap(w); expect(s.status).toBe('DONE');
    const cov = await w.bk('Coverage'); expect(cov.data.rows.filter((r: any) => r.effective === 'RESTORABLE').length).toBeGreaterThan(0);
    drift(w); const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restoreState).toBe('ELIGIBLE'); expect(d.data.restorable.map((x: any) => x.reason).sort()).toEqual(['FIELD_IS_IN_THE_TRASH', 'ROLE_EXISTS_ACTOR_ABSENT', 'SCHEME_EXISTS_GRANT_ABSENT']);
    const created = await recommend(w, s); expect(created).toHaveLength(3); expect(w.jira.posts).toHaveLength(0);   // nothing is written by capture, comparison or recommendation
    for (const c of created) {
      const p = await propose(w, s, c.recId); expect(p.ok, JSON.stringify(p)).toBe(true);
      expect(await w.rs('Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: c.recId }, 1)).toMatchObject({ ok: false });   // the proposer cannot approve
      const a = await w.rs('Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: c.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
      const before = w.jira.posts.length; const dry = await w.rs('Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'DRY_RUN' }, 2); expect(dry.ok, JSON.stringify(dry)).toBe(true); expect(w.jira.posts.length).toBe(before);
      expect(await w.rs('Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' });
      const x = await w.rs('Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'EXECUTE', confirm: confirmOf(a.data.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
      const v = await w.rs('Verify', { changeId: p.data.view.changeId, recId: c.recId }, 1); expect(v.data.verified, JSON.stringify(v)).toBe(true);
    }
    expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors')).toBe(true); expect(w.jira.hasGroupActor('OPS', '10002', 'legacy-actors')).toBe(true); expect(w.jira.fields.get('customfield_10001')!.state).toBe('ACTIVE');
    const after = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(after.data.restorable).toEqual([]); expect(after.data.summary.MISSING_LIVE).toBe(0);
  });

  it('trust is ONE source: with no FT_SNAPSHOT_POLICY_JSON the signer alone makes nothing restorable on either side (default-deny, not widened)', async () => {
    const w = world({ policy: null }); const s = await snap(w); drift(w);
    const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(d.data.restoreState).not.toBe('ELIGIBLE');
    expect(await w.bk('Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0);
  });
  it('no signer: the snapshot stays comparison-only even with a trust policy configured', async () => {
    const w = world({ signer: null }); const s = await snap(w); drift(w); const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]);
    expect(await w.bk('Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_ELIGIBLE_FOR_RESTORE' });
  });

  describe('negative controls: each refuses and nothing is written', () => {
    const untouched = (w: W) => { expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0); };
    it('unknown signing key (signed by a key the policy does not trust)', async () => {
      const w = world({ signer: { seedHex: C9_OTHER_SEED, generation: 1 } }); const s = await snap(w); drift(w); const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(d.data.restoreState).not.toBe('ELIGIBLE');
      expect(await w.bk('Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false }); untouched(w);
    });
    it('revoked key: a key revoked in the history no longer verifies', async () => {
      const w = world({ policy: { trustedFingerprints: [C9_KEY.fingerprint], keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: '2026-12-01T00:00:00Z', revocationReason: 'SYNTHETIC_TEST', revocationStrict: true })] } });
      const s = await snap(w); drift(w); const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(await w.bk('Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false }); untouched(w);
    });
    it('wrong environment: a snapshot bound to staging does not verify when the deployment is labelled production', async () => {
      const w = world(); const s = await snap(w); drift(w); w.env.ENTERPRISE_SIGNING_ENVIRONMENT = 'production';
      const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(d.data.restoreState).not.toBe('ELIGIBLE'); notQueued(await w.bk('Recommend', { snapshotId: s.snapshotId }), 'SNAPSHOT_ENVIRONMENT_MISMATCH'); untouched(w);
    });
    it('wrong installation: another tenant cannot see, compare, recommend or plan from this installation\'s snapshot', async () => {
      const w = world(); const s = await snap(w); drift(w); const created = await recommend(w, s); w.setTenant('tenant-B');
      const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data?.restorable ?? []).toEqual([]); expect(await w.bk('Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false });
      expect(await propose(w, s, created[0].recId)).toMatchObject({ ok: false }); untouched(w);
    });
    it('incomplete snapshot: a field read that fails leaves that dataset not restorable and queues nothing for it', async () => {
      const w = world(); w.script.fn = (path: string) => (path.startsWith('/rest/api/3/field/search') ? ({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) } as never) : undefined);
      const r = await w.bk('Run', { clientRequestId: 'req-00000001' }); const sid = r.data?.snapshotId;
      if (r.ok && sid) { drift(w); const d = await w.bk('Differences', { snapshotId: sid }); expect(JSON.stringify(d.data.restorable)).not.toContain('FIELD_IS_IN_THE_TRASH'); const q = await w.bk('Recommend', { snapshotId: sid }); if (q.ok) expect(JSON.stringify(q.data.created)).not.toContain('customfield'); }
      else expect(r.ok === false || r.data.status !== 'DONE').toBe(true);
      untouched(w);
    });
    it('modified payload: a stored snapshot changed after signing fails verification', async () => {
      const w = world(); const s = await snap(w); drift(w); mutateStoredPayload(w);
      const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data?.restorable ?? []).toEqual([]); expect(d.data?.restoreState ?? 'REFUSED').not.toBe('ELIGIBLE'); expect(JSON.stringify(d.data)).toMatch(/SIGNATURE|DIGEST|MISMATCH|TAMPER|NOT_VERIFIED|UNTRUSTED/); notQueued(await w.bk('Recommend', { snapshotId: s.snapshotId })); untouched(w);
    });
    it('stale configuration: the grant is re-added by hand after approval; the run is refused, not applied twice', async () => {
      const w = world(); const s = await snap(w); drift(w); const created = await recommend(w, s);
      const grant = await Promise.all(created.map(async (c) => { const p = await propose(w, s, c.recId); const a = await w.rs('Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: c.recId }, 2); return { c, p, a }; }));
      w.jira.schemes.get('10000')!.grants.push({ id: 999, permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'temp-contractors' } } as never); w.jira.fields.get('customfield_10001')!.state = 'ACTIVE'; w.jira.withGroupActor('OPS', '10002', 'legacy-actors');
      const posts = w.jira.posts.length; for (const { c, p, a } of grant) { const x = await w.rs('Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'EXECUTE', confirm: confirmOf(a.data.view) }, 2); expect(x.ok, JSON.stringify(x)).toBe(false); }
      expect(w.jira.posts.length).toBe(posts);
    });
    it('changed access policy: the policy narrows after approval (default-deny) and the run is refused', async () => {
      const w = world(); const s = await snap(w); drift(w); const created = await recommend(w, s); const grantRec = created[0];
      const rows: Array<{ c: { recId: string }; p: any; a: any }> = []; for (const c of created) { const p = await propose(w, s, c.recId); const a = await w.rs('Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: c.recId }, 2); rows.push({ c, p, a }); }
      delete w.env.FT_RESTORE_ACCESS_POLICY_JSON;   // access objects are no longer allowed to be re-created
      let refusedAccess = 0; for (const { c, p, a } of rows) { const x = await w.rs('Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'EXECUTE', confirm: confirmOf(a.data.view) }, 2); if (!x.ok) refusedAccess += 1; }
      expect(refusedAccess).toBeGreaterThanOrEqual(2); expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors')).toBe(false); expect(w.jira.hasGroupActor('OPS', '10002', 'legacy-actors')).toBe(false); expect(grantRec).toBeDefined();
    });
    it('unsupported recovery operations: a deleted scheme or an untrashed-and-gone field is compare-only; nothing is recommended for it', async () => {
      const w = world(); const s = await snap(w); w.jira.schemes.delete('10000'); w.jira.fields.delete('customfield_10001');
      const d = await w.bk('Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(d.data.notRestorable.map((x: any) => x.reason)).toEqual(expect.arrayContaining(['FIELD_NOT_IN_THE_TRASH', 'SCHEME_NOT_FOUND']));
      const q = await w.bk('Recommend', { snapshotId: s.snapshotId }); expect(q.ok ? q.data.created : []).toEqual([]); untouched(w);
    });
  });
});

describe('restoring a permission grant binds the affected projects (shared live reader)', () => {
  const grantRec = async (w: W) => { const s = await snap(w); w.jira.schemes.get('10000')!.grants = []; const d = await w.bk('Differences', { snapshotId: s.snapshotId }); const q = await w.bk('Recommend', { snapshotId: s.snapshotId, refs: d.data.restorable.filter((x: any) => x.ref.startsWith('C5_')).map((x: any) => x.ref) }); expect(q.ok, JSON.stringify(q)).toBe(true); return { s, rec: q.data.created[0] as { recId: string } }; };
  it('the plan records the projects that use the scheme; a project added after approval refuses the run (CONTEXT_CHANGED), nothing written', async () => {
    const w = world(); w.jira.addProject('AAA', '10000'); const { s, rec } = await grantRec(w); const p = await propose(w, s, rec.recId); expect(p.ok, JSON.stringify(p)).toBe(true); expect(JSON.stringify(p.data.view.context)).toContain('AAA');
    const a = await w.rs('Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); expect(a.ok).toBe(true); w.jira.addProject('NEW', '10000');
    expect(await w.rs('Execute', { changeId: p.data.view.changeId, recId: rec.recId, mode: 'EXECUTE', confirm: confirmOf(a.data.view) }, 2)).toMatchObject({ ok: false, code: 'CONTEXT_CHANGED' }); expect(w.jira.posts).toHaveLength(0);
  });
  it('an unreadable or incomplete project list refuses the proposal: unknown impact is not zero impact', async () => {
    const w = world(); w.jira.addProject('AAA', '10000'); const { s, rec } = await grantRec(w); w.jira.script = (c: any) => (c.path.startsWith('/rest/api/3/project/search') ? { status: 500 } : undefined);
    const p = await propose(w, s, rec.recId); expect(p.ok).toBe(false); expect(JSON.stringify(p)).toContain('AFFECTED_PROJECTS_UNKNOWN'); expect(w.jira.posts).toHaveLength(0);
  });
});
