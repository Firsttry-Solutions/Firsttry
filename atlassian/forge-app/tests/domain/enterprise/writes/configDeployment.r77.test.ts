/**
 * R77 operational execution, capability (c): sandbox-to-production configuration deployment. READ-ONLY PLAN; EXECUTION IS BLOCKED and recorded as blocked (docs/enterprise/OPEXEC_R77.md section 5).
 * Pins: the source snapshot is verified with the full restore checks against the SOURCE site's policy; the target is only READ (zero POSTs, zero write-port calls); the plan is never executable; and the same source snapshot
 * cannot authorise a write on the target through the real C9 restore. Synthetic fixtures only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJiraConfigRestoreAdapter } from '../../../../variants/write-config-restore/jiraConfigRestorePort';
import { SyntheticJira } from '../../../support/r77/syntheticJira.mts';
import { DEPLOYMENT_BLOCKERS, planConfigDeployment } from '../../../../src/domain/enterprise/writes/configDeployment';
import { configRestoreEngine, type ConfigRestoreWritePort } from '../../../../src/domain/enterprise/writes/configRestore';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { AuditSink, MemoryWriteStore, ctxOf } from '../../../support/r77/writeFakes.mts';
import { C9_POLICY, FakeSnapshotStore, buildC9Parts, contextOfSnapshot } from '../../../support/r77/governedFixtures.mts';

const NOW = Date.parse('2026-12-10T10:00:00Z'); const SANDBOX = 'sandbox-site';
const ITEMS = [{ component: 'C2_FIELD', item: { fieldId: 'customfield_10001' } }, { component: 'C5_PERMISSION', item: { op: 'ADD_GRANT', schemeId: '10000', permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } } }, { component: 'C6_ROLE_ACTOR', item: { op: 'ADD_GROUP_ACTOR', projectKey: 'OPS', roleId: '10002', groupId: 'restored-actors' } }];

function setup(over: Parameters<typeof buildC9Parts>[0] = {}) {
  const target = new SyntheticJira().addField('customfield_10001', 'TRASHED').addScheme('10000').addRole('OPS', '10002');
  const a = createJiraConfigRestoreAdapter({ transport: target, nowMs: () => NOW, allowWrites: async () => true });
  const sourceStore = new FakeSnapshotStore(); const parts = buildC9Parts({ tenantId: SANDBOX, ...over }); sourceStore.putParts(scopeDigestOf(SANDBOX), parts);
  const targetPort: ConfigRestoreWritePort = { fields: a.fields, permissions: a.permissions, roles: a.roles, snapshots: new FakeSnapshotStore(), snapshotPolicy: C9_POLICY };
  const source = { tenantId: SANDBOX, snapshotId: parts.record.snapshotId, snapshotDigest: parts.record.digest, store: sourceStore, policy: C9_POLICY };
  return { target, targetPort, source, parts, sourceStore };
}

describe('deployment plan (read-only comparison, separate from execution)', () => {
  it('a verified source snapshot yields a plan: per-object target status from READS only; executable false, execution BLOCKED, blockers recorded; zero writes', async () => {
    const s = setup(); const r = await planConfigDeployment({ items: ITEMS, source: s.source, target: s.targetPort, nowMs: NOW });
    expect(r.ok).toBe(true); if (!r.ok) return; const p = r.plan;
    expect(p.executable).toBe(false); expect(p.execution).toBe('BLOCKED'); expect(p.blockers).toEqual(DEPLOYMENT_BLOCKERS); expect(p.blockers.some((b) => /NO_DOCUMENTED_PUBLIC_REST/.test(b))).toBe(true); expect(p.notice).toMatch(/PLAN ONLY.*not a rollback/s);
    expect(p.lines.map((l) => l.status)).toEqual(['ABSENT_ON_TARGET', 'ABSENT_ON_TARGET', 'ABSENT_ON_TARGET']); expect(p.summary.ABSENT_ON_TARGET).toBe(3); expect(p.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(s.target.posts).toHaveLength(0); expect(s.target.calls.every((c) => c.method === 'GET')).toBe(true); expect(JSON.stringify(p)).not.toMatch(/synthetic-person|[a-z]@[a-z]+\./);
    const again = await planConfigDeployment({ items: ITEMS, source: s.source, target: s.targetPort, nowMs: NOW }); expect(again.ok && again.plan.planHash).toBe(p.planHash);
  });
  it('already present, missing target object and unreadable target are stated as such (never guessed)', async () => {
    const s = setup(); s.target.schemes.get('10000')!.grants.push({ id: 99, permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'restored-group' } }); s.target.roles.delete('OPS|10002');
    const r = await planConfigDeployment({ items: ITEMS, source: s.source, target: s.targetPort, nowMs: NOW }); expect(r.ok && r.plan.lines.map((l) => l.status)).toEqual(['ABSENT_ON_TARGET', 'ALREADY_PRESENT_ON_TARGET', 'PRECONDITION_FAILED']); expect(r.ok && r.plan.lines[2].detail).toBe('TARGET_OBJECT_MISSING');
    const u = setup(); u.target.script = (c) => (c.path.includes('/permissionscheme/') ? { status: 403 } : undefined); const ru = await planConfigDeployment({ items: ITEMS, source: u.source, target: u.targetPort, nowMs: NOW }); expect(ru.ok && ru.plan.lines[1].status).toBe('TARGET_UNREADABLE'); expect(u.target.posts).toHaveLength(0);
  });
  it('the source snapshot gets the FULL restore verification: unsigned, other environment, wrong digest, missing payload and stale snapshots are refused before the target is read', async () => {
    const cases: [string, Parameters<typeof buildC9Parts>[0], string][] = [['unsigned', { sign: null }, 'SNAPSHOT_SIGNATURE_REQUIRED'], ['other environment', { environment: 'production' }, 'SNAPSHOT_ENVIRONMENT_MISMATCH'], ['stale', { collectedAtUtc: '2026-12-01T00:00:00Z' }, 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY'], ['partial dataset', { coverage: { fields: 'PARTIAL' } }, 'SNAPSHOT_COVERAGE_INCOMPLETE']];
    for (const [name, over, code] of cases) { const s = setup(over); const r = await planConfigDeployment({ items: ITEMS, source: s.source, target: s.targetPort, nowMs: NOW }); expect(r, name).toMatchObject({ ok: false, code }); expect(s.target.calls, name).toHaveLength(0); }
    const s = setup(); s.sourceStore.payloads.clear(); expect(await planConfigDeployment({ items: ITEMS, source: s.source, target: s.targetPort, nowMs: NOW })).toMatchObject({ ok: false }); expect(s.target.calls).toHaveLength(0);
    const t = setup(); expect(await planConfigDeployment({ items: ITEMS, source: { ...t.source, snapshotDigest: 'a'.repeat(64) }, target: t.targetPort, nowMs: NOW })).toMatchObject({ ok: false, code: 'SNAPSHOT_DIGEST_MISMATCH' });
    expect(await planConfigDeployment({ items: [], source: t.source, target: t.targetPort, nowMs: NOW })).toMatchObject({ ok: false }); expect(t.target.calls).toHaveLength(0);
  });
  it('EXECUTION IS BLOCKED: the same source-site snapshot is refused by the target\'s own C9 restore (tenant binding), so the plan cannot be turned into a write; nothing is sent', async () => {
    const s = setup(); const store = new MemoryWriteStore<any>(), audit = new AuditSink(); const targetSnapshots = new FakeSnapshotStore(); targetSnapshots.ignoreScope = true; targetSnapshots.putParts(scopeDigestOf('tenant-A'), s.parts);
    const deps = { store, audit, nowMs: () => NOW, env: () => ({ ENTERPRISE_WRITE_CONFIG_RESTORE: 'true' }), killSwitchAllows: async () => true, port: { ...s.targetPort, snapshots: targetSnapshots } };
    expect(await configRestoreEngine.propose(deps, ctxOf(1), { items: ITEMS, context: contextOfSnapshot(s.parts.record), acknowledgeEffects: configRestoreEngine.effectsHash })).toMatchObject({ ok: false, code: 'SNAPSHOT_CROSS_TENANT' }); expect(s.target.calls).toHaveLength(0);
  });
  it('the planning module has no execution path: no write method is referenced, no execute function is exported', async () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/configDeployment.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/restoreField|addGrant|addGroupActor|removeGrant|removeGroupActor|\.apply\(|@forge|Date\.now|fetch\(|requestJira|Jira|createGovernedEngine/);
    const mod = await import('../../../../src/domain/enterprise/writes/configDeployment'); expect(Object.keys(mod).sort()).toEqual(['DEPLOYMENT_BLOCKERS', 'planConfigDeployment']);
  });
});
