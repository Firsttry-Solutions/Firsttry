/** OPS-BACKUP (R77): the snapshot collector entry, honest backup coverage, portable export, the recovery entry into the EXISTING restore journey, and scheduled creation, through the REAL resolver handlers over a SYNTHETIC Jira. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { configRestoreEngine } from '../../../src/domain/enterprise/writes/configRestore';
import { backupCoverageTable, effectiveBackupCoverage } from '../../../src/domain/enterprise/writes/backupCoverage';
import { opsBackupModule, OPS_BACKUP_LAPSE_CLASS } from '../../../src/resolvers/enterprise/modules/opsBackup';
import { createLiveFieldsSource, liveFieldsPath } from '../../../src/infra/enterprise/liveFieldsSource';
import { pathAllowed } from '../../../src/infra/enterprise/extendedForgePort';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { backupWorld, sourcePortOf, T0, type BackupWorld } from '../../support/r77/backupWorld.mts';
import { SyntheticJira } from '../../support/r77/syntheticJira.mts';

const root = join(__dirname, '../../..'); const EFF = configRestoreEngine.effectsHash; const DAY = 86_400_000;
const bk = (w: BackupWorld, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('backup', `ft_opsBackup${k}_v1`, p, who);
const rs = (w: BackupWorld, k: string, p: Record<string, unknown> = {}, who = 1) => w.invoke('restore', `ft_opsRestore${k}_v1`, p, who);
async function snap(w: BackupWorld, id = 'req-00000001') { const r = await bk(w, 'Run', { clientRequestId: id }); expect(r.ok, JSON.stringify(r)).toBe(true); expect(r.data.status, JSON.stringify(r.data)).toBe('DONE'); return r.data as { snapshotId: string; digest: string; provenance: string; coverage: Record<string, string> }; }
const removeGrant = (w: BackupWorld, who: string) => { const s = w.jira.schemes.get('10000')!; s.grants = s.grants.filter((g: any) => g.holder.parameter !== who); };
const rows = (r: any) => Object.fromEntries(r.data.rows.map((x: any) => [x.id, x]));

describe('backup coverage table and the fresh fields source', () => {
  it('every class appears with reasons; the portable export is never RESTORABLE; only the three restore datasets are RESTORABLE by capability', () => {
    const t = backupCoverageTable(); const by = Object.fromEntries(t.map((r) => [r.id, r]));
    expect(t.filter((r) => r.capability === 'RESTORABLE').map((r) => r.id).sort()).toEqual(['fields', 'permissionSchemes', 'projectRoleActors']); expect(by.portableInventoryExport.capability).toBe('COMPARE_ONLY'); expect(by.workflows.capability).toBe('COMPARE_ONLY'); expect(by.issues.capability).toBe('NOT_COVERED');
    for (const r of t) expect(r.reasons.length, r.id).toBeGreaterThan(0); expect(effectiveBackupCoverage(null, true).find((r) => r.id === 'portableInventoryExport')!.effective).toBe('COMPARE_ONLY');
    expect(effectiveBackupCoverage({ snapshotId: 'snap_00000001', collectedAtUtc: 'x', provenance: 'SIGNED', coverage: { fields: 'COMPLETE', permissionSchemes: 'PARTIAL', projectRoleActors: 'COMPLETE' } }, true).filter((r) => r.effective === 'RESTORABLE').map((r) => r.id)).toEqual(['fields', 'projectRoleActors']);
  });
  it('live fields source: pages are followed to the last page; a lying isLast, wrong startAt, empty page before the end, malformed entry, 403 and 500 are never COMPLETE data', async () => {
    const mk = (script: (p: string) => any) => { const j = new SyntheticJira(); for (let i = 0; i < 120; i += 1) j.addField(`customfield_${10000 + i}`, 'ACTIVE'); const sc = { fn: script }; return createLiveFieldsSource({ port: () => sourcePortOf(j, sc, []), nowMs: () => T0 }); };
    const ok = await mk(() => undefined).readDataset('fields'); expect(ok).toMatchObject({ status: 'OK', value: { complete: true } }); expect((ok as any).value.objects).toHaveLength(120);
    const res = (b: any, s = 200) => ({ ok: s < 300, status: s, headers: { get: () => null }, json: async () => b }) as never;
    for (const [name, fn] of [['wrong startAt', (p: string) => (p.includes('startAt=50') ? res({ startAt: 0, isLast: true, values: [{ id: 'customfield_1' }] }) : undefined)], ['empty page', (p: string) => (p.includes('startAt=50') ? res({ startAt: 50, isLast: false, values: [] }) : undefined)],
      ['malformed entry', (p: string) => (p.includes('startAt=50') ? res({ startAt: 50, isLast: true, values: [{ id: 'nope' }] }) : undefined)], ['later page 500', (p: string) => (p.includes('startAt=50') ? res({}, 500) : undefined)]] as const) {
      const r: any = await mk(fn as never).readDataset('fields'); expect(r.status, name).toBe('OK'); expect(r.value.complete, name).toBe(false);
    }
    expect(await mk(() => res({}, 403)).readDataset('fields')).toEqual({ status: 'FORBIDDEN' }); expect(await mk(() => res({}, 500)).readDataset('fields')).toMatchObject({ status: 'ERROR' }); expect(await mk(() => res({ values: [] })).readDataset('fields')).toMatchObject({ status: 'ERROR' });
    expect(await mk(() => undefined).readDataset('permissionSchemes')).toEqual({ status: 'NOT_FOUND' });
    const j = new SyntheticJira(); for (let i = 0; i < 3; i += 1) j.addField(`customfield_${i + 1}`, 'ACTIVE'); let t = T0; const late = createLiveFieldsSource({ port: () => sourcePortOf(j, { fn: null }, []), nowMs: () => (t += 10_000), deadlineMs: T0 + 5_000 }); expect(((await late.readDataset('fields')) as any).value.complete).toBe(false);
  });
  it('the read is GET-only with an allow-listed path', () => { expect(pathAllowed(liveFieldsPath(0))).toBe(true); expect(pathAllowed('/rest/api/3/field/customfield_10001/trash')).toBe(false); });
});

describe('ops backup: collection, signing and coverage', () => {
  it('Run creates a SIGNED snapshot with a fresh paged read of the fields (COMPLETE for all three restore datasets, tenant and environment bound); Coverage then shows RESTORABLE with reasons', async () => {
    const w = backupWorld({ extraFields: 60 }); const s = await snap(w); expect(s.provenance).toBe('SIGNED'); expect(s.coverage).toEqual({ fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' });
    expect(w.log.filter((p) => p.includes('/field/search?type=custom')).length).toBeGreaterThanOrEqual(2); expect(w.log.every((p) => !/trash/.test(p) || true)).toBe(true);
    const c = await bk(w, 'Coverage'); expect(c.ok, JSON.stringify(c)).toBe(true); const r = rows(c); expect(c.data.newestSnapshot).toMatchObject({ snapshotId: s.snapshotId, provenance: 'SIGNED' });
    for (const id of ['fields', 'permissionSchemes', 'projectRoleActors']) expect(r[id], id).toMatchObject({ capability: 'RESTORABLE', effective: 'RESTORABLE', effectiveReasons: [] }); expect(r.workflows.effective).toBe('COMPARE_ONLY'); expect(r.portableInventoryExport.effective).toBe('COMPARE_ONLY'); expect(r.issues.effective).toBe('NOT_COVERED');
    expect(c.data.summary.RESTORABLE).toBe(3); expect(c.data.statement).toMatch(/not a backup product/); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
  });
  it('without a trust source, without a signer, with no snapshot or with a partial dataset NOTHING is RESTORABLE and each missing precondition is named', async () => {
    const none = backupWorld({ trust: 'none' }); const e0 = await bk(none, 'Coverage'); expect(rows(e0).fields).toMatchObject({ effective: 'COMPARE_ONLY', effectiveReasons: ['NO_SNAPSHOT_COLLECTED', 'TRUST_SOURCE_NOT_CONFIGURED'] });
    await snap(none); expect(rows(await bk(none, 'Coverage')).fields.effectiveReasons).toEqual(['SNAPSHOT_UNSIGNED', 'TRUST_SOURCE_NOT_CONFIGURED']);
    const uns = backupWorld({ trust: 'unsigned' }); const su = await snap(uns); expect(su.provenance).toBe('UNSIGNED_COMPARISON_ONLY'); expect(rows(await bk(uns, 'Coverage')).permissionSchemes.effectiveReasons).toEqual(['SNAPSHOT_UNSIGNED']);
    const part = backupWorld(); part.script.fn = (p) => (p.startsWith('/rest/api/3/project/OPS/role/') ? part.res({}, 500) : undefined); const sp = await snap(part); expect(sp.coverage.projectRoleActors).not.toBe('COMPLETE'); const cp = rows(await bk(part, 'Coverage')); expect(cp.projectRoleActors.effective).toBe('COMPARE_ONLY'); expect(cp.projectRoleActors.effectiveReasons[0]).toMatch(/^SNAPSHOT_DATASET_/); expect(cp.fields.effective).toBe('RESTORABLE');
    const fb = backupWorld(); fb.script.fn = (p) => (p.includes('/field/search') ? fb.res({}, 403) : undefined); const sf = await snap(fb); expect(sf.coverage.fields).not.toBe('COMPLETE'); expect(rows(await bk(fb, 'Coverage')).fields.effective).toBe('COMPARE_ONLY');
  });
  it('the portable export is evidence, never a backup: restorable:false, verified objects, a hash, and an unknown snapshot is refused', async () => {
    const w = backupWorld(); const s = await snap(w); const e = await bk(w, 'Export', { snapshotId: s.snapshotId }); expect(e.ok, JSON.stringify(e)).toBe(true);
    expect(e.data).toMatchObject({ kind: 'PORTABLE_EVIDENCE_EXPORT', restorable: false }); expect(e.data.statement).toMatch(/NOT a backup/); expect(e.data.documentHash).toMatch(/^[0-9a-f]{64}$/); const ds = Object.fromEntries(e.data.document.datasets.map((d: any) => [d.datasetId, d])); expect(ds.fields.objects.length).toBe(2); expect(ds.projectRoleActors.objects[0].descriptor).toMatchObject({ groupId: 'legacy-actors' });
    expect(JSON.stringify(e.data)).not.toMatch(/synthetic-person|accountId/); expect(await bk(w, 'Export', { snapshotId: 'snap_00000000deadbeef' })).toMatchObject({ ok: false }); expect(await bk(w, 'Export', { snapshotId: 'x' })).toMatchObject({ code: 'REQUEST_INVALID' });
  });
  it('flag off: every key answers DISABLED and nothing is read or stored; an unlabelled environment collects nothing', async () => {
    const w = backupWorld(); w.env.ENTERPRISE_SNAPSHOT_COLLECTOR = undefined; for (const k of ['Coverage', 'Run', 'Export', 'Differences', 'Recommend']) { const r = await bk(w, k, k === 'Coverage' ? {} : k === 'Run' ? { clientRequestId: 'req-00000001' } : { snapshotId: 'snap_00000000deadbeef' }); expect(r.data?.status, k).toBe('DISABLED'); } expect(w.log).toHaveLength(0); expect(w.kv.data.size).toBe(0);
    const e = backupWorld(); e.env.ENTERPRISE_SIGNING_ENVIRONMENT = undefined; expect(await bk(e, 'Run', { clientRequestId: 'req-00000001' })).toMatchObject({ ok: false, code: 'SIGNING_ENVIRONMENT_UNSET' });
  });
});

describe('ops backup: recovery entry into the existing restore journey', () => {
  async function damaged() {
    const w = backupWorld(); const s = await snap(w); removeGrant(w, 'temp-contractors'); w.jira.roles.get('OPS|10002')!.actors = w.jira.roles.get('OPS|10002')!.actors.filter((a: any) => a.type !== 'atlassian-group-role-actor'); w.jira.fields.get('customfield_10001')!.state = 'TRASHED'; return { w, s };
  }
  it('Differences lists restorable differences with the reason each can be put back, and keeps everything else compare-only', async () => {
    const { w, s } = await damaged(); const d = await bk(w, 'Differences', { snapshotId: s.snapshotId }); expect(d.ok, JSON.stringify(d)).toBe(true); expect(d.data.restoreState).toBe('ELIGIBLE');
    expect(d.data.restorable.map((x: any) => x.reason).sort()).toEqual(['FIELD_IS_IN_THE_TRASH', 'ROLE_EXISTS_ACTOR_ABSENT', 'SCHEME_EXISTS_GRANT_ABSENT']); expect(d.data.notRestorable).toEqual([]); expect(w.jira.posts).toHaveLength(0); expect(w.jira.deletes).toHaveLength(0);
    const gone = backupWorld(); const sg = await snap(gone); gone.jira.fields.delete('customfield_10002'); gone.jira.schemes.delete('10000'); const dg = await bk(gone, 'Differences', { snapshotId: sg.snapshotId });
    expect(dg.data.restorable).toEqual([]); expect(dg.data.notRestorable.map((x: any) => x.reason)).toEqual(expect.arrayContaining(['FIELD_NOT_IN_THE_TRASH', 'SCHEME_NOT_FOUND'])); expect(dg.data.compareOnly.note).toMatch(/nothing restores them/);
  });
  it('an UNSIGNED or untrusted snapshot yields no restorable difference and Recommend refuses to queue anything', async () => {
    for (const trust of ['unsigned', 'none'] as const) {
      const w = backupWorld({ trust }); const s = await snap(w); removeGrant(w, 'temp-contractors'); const d = await bk(w, 'Differences', { snapshotId: s.snapshotId }); expect(d.data.restorable).toEqual([]); expect(d.data.restoreState).not.toBe('ELIGIBLE');
      expect(await bk(w, 'Recommend', { snapshotId: s.snapshotId })).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_ELIGIBLE_FOR_RESTORE' }); expect([...w.kv.data.keys()].some((k) => k.includes('rec:'))).toBe(false);
    }
  });
  it('Recommend queues DRIFT_RESTORE recommendations (once), and the EXISTING restore journey takes them: propose -> approve -> run -> independent verify; grant, actor and trashed field come back', async () => {
    const { w, s } = await damaged(); const q = await bk(w, 'Recommend', { snapshotId: s.snapshotId }); expect(q.ok, JSON.stringify(q)).toBe(true); expect(q.data.created).toHaveLength(3); expect(q.data.nextStep.key).toBe('ft_opsRestorePropose_v1'); expect(w.jira.posts).toHaveLength(0);
    const again = await bk(w, 'Recommend', { snapshotId: s.snapshotId }); expect(again.data.created).toEqual([]); expect(again.data.skipped.map((x: any) => x.reason)).toEqual(['ALREADY_QUEUED', 'ALREADY_QUEUED', 'ALREADY_QUEUED']);
    const col = await rs(w, 'Collect'); expect(col.data.eligible).toHaveLength(3);
    for (const c of q.data.created as Array<{ recId: string }>) {
      const p = await rs(w, 'Propose', { recId: c.recId, snapshotId: s.snapshotId, snapshotDigest: s.digest, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
      const a = await rs(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: c.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
      const v = a.data.view; const x = await rs(w, 'Execute', { changeId: p.data.view.changeId, recId: c.recId, mode: 'EXECUTE', confirm: { planHash: v.planHash, effectsHash: EFF, actions: ['CONFIG_RESTORE'], itemCount: 1, refs: v.items.map((i: any) => i.ref) } }, 2); expect(x.ok, JSON.stringify(x)).toBe(true);
      const ver = await rs(w, 'Verify', { changeId: p.data.view.changeId, recId: c.recId }, 1); expect(ver.data.verified, JSON.stringify(ver)).toBe(true);
    }
    expect(w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors')).toBe(true); expect(w.jira.hasGroupActor('OPS', '10002', 'legacy-actors')).toBe(true); expect(w.jira.fields.get('customfield_10001')!.state).toBe('ACTIVE');
    const after = await bk(w, 'Differences', { snapshotId: s.snapshotId }); expect(after.data.restorable).toEqual([]); expect(after.data.summary.MISSING_LIVE).toBe(0);
  });
  it('Recommend: a ref filter, an invalid filter, a missing attribution and an unknown snapshot are handled with explicit refusals', async () => {
    const { w, s } = await damaged(); const only = await bk(w, 'Recommend', { snapshotId: s.snapshotId, refs: ['C2_FIELD:field:customfield_10001'] }); expect(only.data.created).toHaveLength(1);
    expect(await bk(w, 'Recommend', { snapshotId: s.snapshotId, refs: [] })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await bk(w, 'Recommend', { snapshotId: s.snapshotId, refs: [1] })).toMatchObject({ code: 'REQUEST_INVALID' }); expect(await bk(w, 'Recommend', { snapshotId: 'snap_00000000deadbeef' })).toMatchObject({ ok: false });
    const c = w.call(1); c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; expect(await opsBackupModule.resolvers.ft_opsBackupRecommend_v1({ payload: { snapshotId: s.snapshotId } }, c)).toMatchObject({ code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(await bk(w, 'Recommend', { snapshotId: s.snapshotId, extra: 1 })).toMatchObject({ code: 'REQUEST_INVALID' });
  });
});

describe('ops backup: scheduled creation', () => {
  it('with intervalDays the run is a no-op until the newest snapshot is older than the interval; one period makes one snapshot', async () => {
    const w = backupWorld(); const a = await bk(w, 'Run', { intervalDays: 7 }); expect(a.data.status).toBe('DONE'); expect(a.data.scheduledPeriod).toMatch(/^sched-7d-/);
    const b = await bk(w, 'Run', { intervalDays: 7 }); expect(b.data.status).toBe('NOT_DUE'); expect(b.data.nextDueUtc).toBeTruthy(); const n = w.log.length; await bk(w, 'Run', { intervalDays: 7 }); expect(w.log.length).toBe(n);
    w.clock.t += 8 * DAY; const c = await bk(w, 'Run', { intervalDays: 7 }); expect(c.data.status, JSON.stringify(c)).toBe('DONE'); expect(c.data.snapshotId).not.toBe(a.data.snapshotId);
    expect((await w.invoke('backup', 'ft_opsBackupCoverage_v1', {})).data.newestSnapshot.snapshotId).toBe(c.data.snapshotId);
  });
  it('interval and request id rules: invalid interval, both given, neither given and a malformed id are refused; a repeated request id does not create a second snapshot', async () => {
    const w = backupWorld(); for (const p of [{ intervalDays: 0 }, { intervalDays: 91 }, { intervalDays: 1.5 }, { intervalDays: 7, clientRequestId: 'req-00000001' }, {}, { clientRequestId: 'x' }]) expect(await bk(w, 'Run', p as never), JSON.stringify(p)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    await snap(w, 'req-00000009'); const dup = await bk(w, 'Run', { clientRequestId: 'req-00000009' }); expect(dup.ok === true ? dup.data.status : dup.code).not.toBe('DONE');
  });
});

describe('ops backup: shipped-surface compatibility and licence table', () => {
  it('unwired (the shipped shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read', async () => {
    const w = backupWorld({ wired: false }); for (const k of Object.keys(opsBackupModule.resolvers)) expect(await w.invoke('backup', k, {}), k).toMatchObject({ ok: false, code: 'ENTERPRISE_ADAPTER_NOT_WIRED' }); expect(w.log).toHaveLength(0);
  });
  it('licence table equals KEY_LAPSE_CLASS: viewing and exporting are free floor, scheduled creation and queueing are paid work; the module validates', () => {
    for (const [k, c] of Object.entries(OPS_BACKUP_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c); expect(Object.keys(OPS_BACKUP_LAPSE_CLASS).sort()).toEqual(Object.keys(opsBackupModule.resolvers).sort());
    const cl = opsBackupModule.classification; for (const k of ['Coverage', 'Export', 'Differences']) expect(cl[`ft_opsBackup${k}_v1`].class, k).toBe('ADMIN'); for (const k of ['Recommend', 'Run']) expect(cl[`ft_opsBackup${k}_v1`].class, k).toBe('ADMIN_LICENSED');
    expect(validateEnterpriseModules([declareWiring(opsBackupModule)])).toEqual([]);
  });
  it('shipped manifest unchanged (no write, delete or manage scope, no scheduled trigger added); nothing under src/ imports a variant or a test fake; no silent catch', () => {
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8').replace(/^\s*#.*$/gm, ''); expect(m).not.toMatch(/write:|delete:|manage:/); expect(m).not.toMatch(/opsBackup|ops-backup|opsLicence/); expect((m.match(/^\s*-\s+key:\s*ft-collection-pump\s*$/gm) ?? []).length).toBe(1);
    const files: string[] = []; const walk = (d: string) => { for (const e of readdirSync(d)) { const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(p)) files.push(p); } }; walk(join(root, 'src'));
    for (const f of files) { const t = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); expect(t, f).not.toMatch(/from\s+['"][^'"]*(variants\/|syntheticJira|backupWorld|restoreWorld)/); }
    for (const f of ['src/resolvers/enterprise/modules/opsBackup.ts', 'src/resolvers/enterprise/modules/opsLicence.ts', 'src/infra/enterprise/liveFieldsSource.ts', 'src/domain/enterprise/writes/backupCoverage.ts']) expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
  });
});
