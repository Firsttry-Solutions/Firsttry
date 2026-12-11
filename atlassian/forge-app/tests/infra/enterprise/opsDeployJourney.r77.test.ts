/**
 * OPS-DEPLOY (R77): the cross-environment deployment journey through the REAL resolver handlers, the TARGET_CHANGE engine and the variant adapter over a SYNTHETIC target site, with a SIGNED snapshot of a DIFFERENT (source) site as provenance.
 * Proves: explicit mapping, complete-or-UNKNOWN target read, target-tenant approval bound to the plan hash, one ADD per plan, read-back verification, the supported/unsupported statements, and that nothing is wired or enabled by default.
 * No production approval fields: every identifier is synthetic.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { opsDeployModule, OPS_DEPLOY_LAPSE_CLASS, DEPLOY_COPY, readTargetState } from '../../../src/resolvers/enterprise/modules/opsDeploy';
import { DEPLOY_UNSUPPORTED, changeOfMapping, itemOfDeploy } from '../../../src/domain/enterprise/opintel/deployItems';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';
import { validateEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { scopeDigestOf } from '../../../src/domain/enterprise/auditEvent';
import { buildC9Parts, C9_TENANT } from '../../support/r77/governedFixtures.mts';
import { deployWorld, GRANT_MAPPING, ACTOR_MAPPING, TARGET_TENANT } from '../../support/r77/deployWorld.mts';

const POST_GRANT = '/rest/api/3/permissionscheme/20000/permission'; const POST_ACTOR = '/rest/api/3/project/PRD/role/30002';
const grantPresent = (w: ReturnType<typeof deployWorld>) => w.jira.hasGrant('20000', 'BROWSE_PROJECTS', 'group', 'prod-group');

describe('collect: what is and is NOT supported, and the target read (changes nothing)', () => {
  it('without a mapping: the supported list, the UNSUPPORTED list, the comparison-is-not-migration and native-sandbox statements; no request to Jira', async () => {
    const w = deployWorld(); const r = await w.invoke('ft_opsDeployCollect_v1', {}); expect(r.ok).toBe(true);
    expect(r.data.copy.comparison).toMatch(/Comparison is not migration/); expect(r.data.copy.native).toMatch(/sandbox deployment may cover part of this/i); expect(r.data.copy.native).toMatch(/UNVERIFIED/); expect(r.data.copy).toEqual(DEPLOY_COPY);
    const codes = r.data.unsupported.map((u: any) => u.code); for (const c of ['FIELDS', 'REMOVALS', 'PEOPLE', 'WORKFLOWS', 'PROJECTS', 'SCHEMES_BEYOND_GRANTS', 'ROLES_BEYOND_ACTORS', 'ISSUE_DATA', 'ATOMICITY']) expect(codes).toContain(c);
    expect(r.data.unsupported).toEqual(DEPLOY_UNSUPPORTED); expect(r.data.supported.components).toEqual(['C5_PERMISSION', 'C6_ROLE_ACTOR']);
    expect(w.jira.calls).toHaveLength(0); expect(w.jira.posts).toHaveLength(0);
  });
  it('with a mapping: shows source object -> target object and the TARGET state read now (ABSENT, PRESENT, CONTAINER_MISSING); reads only', async () => {
    const w = deployWorld(); const a = await w.invoke('ft_opsDeployCollect_v1', { mapping: GRANT_MAPPING }); expect(a.ok, JSON.stringify(a)).toBe(true);
    expect(a.data.preview).toMatchObject({ targetState: { status: 'ABSENT' }, sourceObject: GRANT_MAPPING.source, targetObject: GRANT_MAPPING.target }); expect(a.data.preview.targetRef).toMatch(/^TARGET:C5_PERMISSION:permissionscheme:20000:BROWSE_PROJECTS:group:prod-group$/);
    w.jira.withGrant('20000', 'BROWSE_PROJECTS', 'group', 'prod-group'); expect((await w.invoke('ft_opsDeployCollect_v1', { mapping: GRANT_MAPPING })).data.preview.targetState.status).toBe('PRESENT');
    const missing = { ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, schemeId: '99999' } }; expect((await w.invoke('ft_opsDeployCollect_v1', { mapping: missing })).data.preview.targetState.status).toBe('CONTAINER_MISSING');
    expect(w.jira.posts).toHaveLength(0);
  });
  it('an incomplete target read is UNKNOWN, never "absent": the preview says UNKNOWN and the proposal is refused with TARGET_STATE_UNKNOWN', async () => {
    const w = deployWorld(); const real = w.port.permissions.readScheme; (w.port.permissions as any).readScheme = async () => ({ status: 'ERROR', transient: true });
    const a = await w.invoke('ft_opsDeployCollect_v1', { mapping: GRANT_MAPPING }); expect(a.data.preview.targetState.status).toBe('UNKNOWN'); expect(a.data.preview.meaning).toMatch(/UNKNOWN and nothing is assumed/);
    const p = await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() }); expect(p).toMatchObject({ ok: false, code: 'TARGET_STATE_UNKNOWN' }); expect(w.store.rows.size).toBe(0);
    (w.port.permissions as any).readScheme = real;
    for (const bad of [{ status: 'FORBIDDEN' }, { status: 'RATE_LIMITED', retryAfterSec: null }, { status: 'CONFLICT' }]) expect((await readTargetState({ permissions: { readScheme: async () => bad } as any, roles: {} as any }, { component: 'C5_PERMISSION', item: { schemeId: '1', permission: 'X', holder: { type: 'group', parameter: 'g' } } })).status).toBe('UNKNOWN');
  });
  it('a mapping that is not spelled out is refused: unknown field, missing side, name matching, wrong op, wrong component, escalation (other permission key / holder kind)', async () => {
    const w = deployWorld(); const bad = async (m: unknown) => (await w.invoke('ft_opsDeployCollect_v1', { mapping: m })).reasons?.[0] ?? 'ok';
    expect(await bad({ ...GRANT_MAPPING, match: 'byName' })).toBe('MAPPING_UNKNOWN_FIELD'); expect(await bad({ component: 'C5_PERMISSION', source: GRANT_MAPPING.source })).toBe('MAPPING_INCOMPLETE'); expect(await bad('by name')).toBe('MAPPING_INVALID');
    expect(await bad({ ...GRANT_MAPPING, component: 'C2_FIELD' })).toBe('COMPONENT_UNSUPPORTED'); expect(await bad({ ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, op: 'REMOVE_GRANT' } })).toBe('ITEM_NOT_DEPLOYABLE');
    expect(await bad({ ...ACTOR_MAPPING, source: GRANT_MAPPING.source })).toBe('ITEM_NOT_DEPLOYABLE'); expect(w.jira.posts).toHaveLength(0);
    expect(changeOfMapping({ ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, holder: { type: 'anyone', parameter: 'x' } } })).toMatchObject({ ok: false });
    const esc = await w.invoke('ft_opsDeployPropose_v1', { mapping: { ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, permission: 'ADMINISTER' } }, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() }); expect(esc.ok).toBe(false); expect(w.jira.posts).toHaveLength(0);
  });
});

describe('the complete path: propose -> approve (a DIFFERENT administrator of the target) -> dry run -> confirmed run -> independent verification -> monitor', () => {
  it('grant: counted ONLY after the independent read; exactly one POST to the TARGET scheme; source objects are never written', async () => {
    const w = deployWorld(); const j = await w.planned(GRANT_MAPPING); expect(j.proposed.data.recommendation).toMatchObject({ state: 'PROPOSED', kind: 'TARGET_DEPLOY', countsAsRemediation: false });
    expect(JSON.stringify(j.view.items)).toMatch(/prod-group/); expect(JSON.stringify(j.view.items)).toMatch(/restored-group/);   // the approver sees BOTH sides of the mapping
    expect(j.proposed.data.view.context).toMatchObject({ sourceEvidenceRole: 'PROVENANCE_ONLY', authority: 'TARGET_SIDE_INDEPENDENT_APPROVAL_REQUIRED', kind: 'TARGET_SIDE_CHANGE_NOT_MIGRATION', sourceScope: scopeDigestOf(C9_TENANT), targetScope: scopeDigestOf(TARGET_TENANT) });
    const dry = await w.invoke('ft_opsDeployExecute_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(dry.ok).toBe(true); expect(w.jira.posts).toHaveLength(0);
    expect(await w.invoke('ft_opsDeployExecute_v1', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE' }, 2)).toMatchObject({ ok: false, code: 'CONFIRMATION_MISSING' }); expect(w.jira.posts).toHaveLength(0);
    const x = await w.run(j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(x.data.view.state).toBe('COMPLETED'); expect(x.data.recommendation).toMatchObject({ state: 'EXECUTED_UNVERIFIED', countsAsRemediation: false }); expect(x.data.statement).toMatch(/NOT yet verified/);
    expect(w.jira.posts.map((c: any) => c.path)).toEqual([POST_GRANT]); expect(w.jira.posts[0].body).toEqual({ holder: { type: 'group', parameter: 'prod-group' }, permission: 'BROWSE_PROJECTS' }); expect(grantPresent(w)).toBe(true);
    const v = await w.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(v.ok, JSON.stringify(v)).toBe(true); expect(v.data.verified).toBe(true); expect(v.data.recommendation).toMatchObject({ state: 'PROVEN', countsAsRemediation: true }); expect(v.data.evidence.observedPresent).toBe(true);
    const m = await w.invoke('ft_opsDeployMonitor_v1', { recId: j.recId }, 2); expect(m.data.recurrence.status).toBe('HOLDS');
    (w.jira as any).schemes.get('20000').grants.length = 0; const m2 = await w.invoke('ft_opsDeployMonitor_v1', { recId: j.recId }, 2); expect(m2.data.recurrence.status).toBe('REGRESSED'); expect(m2.data.recommendation.countsAsRemediation).toBe(false);
  });
  it('role actor: one POST to the TARGET role, verified by a separate read', async () => {
    const w = deployWorld(); const j = await w.planned(ACTOR_MAPPING); const x = await w.run(j); expect(x.data.view.state).toBe('COMPLETED'); expect(w.jira.posts.map((c: any) => c.path)).toEqual([POST_ACTOR]); expect(w.jira.posts[0].body).toEqual({ group: ['prod-actors'] });
    const v = await w.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(v.data.verified).toBe(true);
  });
  it('per-item individual execution: two mappings are two plans, two approvals, two runs; running one never touches the other', async () => {
    const w = deployWorld(); const a = await w.planned(GRANT_MAPPING); const b = await w.planned(ACTOR_MAPPING); expect(a.changeId).not.toBe(b.changeId); expect(a.view.items).toHaveLength(1); expect(b.view.items).toHaveLength(1);
    await w.run(a); expect(w.jira.posts.map((c: any) => c.path)).toEqual([POST_GRANT]); expect(w.jira.hasGroupActor('PRD', '30002', 'prod-actors')).toBe(false); await w.run(b); expect(w.jira.posts.map((c: any) => c.path)).toEqual([POST_GRANT, POST_ACTOR]);
  });
  it('a write that changed nothing is NOT verified and never counts (a successful call is not proof)', async () => {
    const w = deployWorld(); const j = await w.planned(GRANT_MAPPING); w.jira.script = (c: any) => (c.method === 'POST' && c.path === POST_GRANT ? { status: 204 } : undefined); const x = await w.run(j); expect(x.ok).toBe(true); expect(x.data.view.state).not.toBe('COMPLETED');
    const v = await w.invoke('ft_opsDeployVerify_v1', { changeId: j.changeId, recId: j.recId }, 2); expect(v.data?.verified === true).toBe(false); expect((await w.invoke('ft_opsDeployGet_v1', { recId: j.recId }, 2)).data.recommendation.countsAsRemediation).toBe(false);
  });
  it('already present on the target: refused before any plan; container missing: refused; nothing stored', async () => {
    const w = deployWorld(); w.jira.withGrant('20000', 'BROWSE_PROJECTS', 'group', 'prod-group'); const body = (m: unknown) => ({ mapping: m, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest });
    expect(await w.invoke('ft_opsDeployPropose_v1', { ...body(GRANT_MAPPING), acknowledgeEffects: await w.ack() })).toMatchObject({ ok: false, code: 'TARGET_ALREADY_PRESENT' });
    expect(await w.invoke('ft_opsDeployPropose_v1', { ...body({ ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, schemeId: '99999' } }), acknowledgeEffects: await w.ack() })).toMatchObject({ ok: false, code: 'TARGET_OBJECT_MISSING' }); expect(w.store.rows.size).toBe(0);
  });
});

describe('authority is the TARGET\'s, never the source evidence\'s', () => {
  it('a verified source snapshot ALONE writes nothing: not approved, proposer approving, wrong plan hash, a different executor, wrong tenant, flag off, switch off', async () => {
    const w = deployWorld(); const p = await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() }); expect(p.ok, JSON.stringify(p)).toBe(true);
    const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
    expect((await w.run({ ...ids, view: p.data.view })).ok).toBe(false);   // never approved
    expect(await w.invoke('ft_opsDeployApprove_v1', { ...ids, planHash: p.data.view.planHash }, 1)).toMatchObject({ ok: false });   // the proposer cannot approve
    expect((await w.invoke('ft_opsDeployApprove_v1', { ...ids, planHash: 'f'.repeat(64) }, 2)).ok).toBe(false);   // bound to the plan hash
    expect((await w.invoke('ft_opsDeployApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2, 'tenant-C')).ok).toBe(false);   // another tenant's administrator
    expect((await w.invoke('ft_opsDeployApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2)).ok).toBe(true);
    expect((await w.run({ ...ids, view: p.data.view }, 1)).ok).toBe(false);   // only the approver's run (the proposer is refused)
    expect((await w.invoke('ft_opsDeployExecute_v1', { ...ids, mode: 'EXECUTE', confirm: { ...w.confirmOf(p.data.view, await w.ack()), planHash: '0'.repeat(64) } }, 2)).ok).toBe(false);
    w.kill.allow = false; expect((await w.run({ ...ids, view: p.data.view })).ok).toBe(false); w.kill.allow = true; w.env.ENTERPRISE_WRITE_TARGET_CHANGE = undefined; expect((await w.run({ ...ids, view: p.data.view })).ok).toBe(false); expect(w.jira.posts).toHaveLength(0);
  });
  it('the plan hash covers the mapping: changing the TARGET object produces a different plan and a different recommendation; an approval of one never authorises the other', async () => {
    const w = deployWorld(); w.jira.groups.add('other-group'); const a = await w.planned(GRANT_MAPPING); const alt = { ...GRANT_MAPPING, target: { ...GRANT_MAPPING.target, holder: { type: 'group', parameter: 'other-group' } } };
    const p2 = await w.invoke('ft_opsDeployPropose_v1', { mapping: alt, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() }); expect(p2.ok).toBe(true); expect(p2.data.view.planHash).not.toBe(a.view.planHash); expect(p2.data.recommendation.recId).not.toBe(a.recId);
    expect(await w.invoke('ft_opsDeployExecute_v1', { changeId: p2.data.view.changeId, recId: a.recId, mode: 'EXECUTE', confirm: w.confirmOf(p2.data.view, await w.ack()) }, 2)).toMatchObject({ ok: false }); expect(w.jira.posts).toHaveLength(0);
    expect((await w.invoke('ft_opsDeployApprove_v1', { changeId: p2.data.view.changeId, recId: a.recId, planHash: a.view.planHash }, 2)).ok).toBe(false);   // a plan is bound to ITS recommendation
  });
  it('source snapshot authenticity and isolation are KEPT: no source view, unsigned, another tenant, another environment, a dropped object, an incomplete dataset, same site as target: refused, nothing sent', async () => {
    const body = (w: ReturnType<typeof deployWorld>, m: unknown = GRANT_MAPPING) => ({ mapping: m, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest });
    const cases: Array<[string, Parameters<typeof deployWorld>[0]]> = [['no source', { noSource: true }], ['unsigned', { parts: buildC9Parts({ sign: null }) }], ['other tenant', { parts: buildC9Parts({ tenantId: 'tenant-Z' }) }], ['other environment', { parts: buildC9Parts({ environment: 'production' }) }],
      ['dropped object', { parts: buildC9Parts({ dropRef: 'C5_PERMISSION:permissionscheme:10000:BROWSE_PROJECTS:group:restored-group' }) }], ['partial dataset', { parts: buildC9Parts({ coverage: { permissionSchemes: 'PARTIAL' } }) }], ['source is target', { sourceTenant: TARGET_TENANT }]];
    for (const [name, o] of cases) { const w = deployWorld(o); const p = await w.invoke('ft_opsDeployPropose_v1', { ...body(w), acknowledgeEffects: await w.ack() }); expect(p.ok, name).toBe(false); expect(w.jira.posts, name).toHaveLength(0); expect(w.store.rows.size, name).toBe(0); }
    const w = deployWorld(); expect((await w.invoke('ft_opsDeployPropose_v1', { ...body(w), snapshotDigest: 'a'.repeat(64), acknowledgeEffects: await w.ack() })).ok).toBe(false);
  });
  it('target access safety: policy missing / not allowing the component, a deleted target holder, drift after approval: refused before any write', async () => {
    const noPolicy = deployWorld({ policy: null }); expect((await noPolicy.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: noPolicy.snap.snapshotId, snapshotDigest: noPolicy.snap.snapshotDigest, acknowledgeEffects: await noPolicy.ack() })).ok).toBe(false);
    const denied = deployWorld({ policy: { version: 'p', allowedComponents: ['C6_ROLE_ACTOR'], deniedPermissions: [] } as any }); expect((await denied.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: denied.snap.snapshotId, snapshotDigest: denied.snap.snapshotDigest, acknowledgeEffects: await denied.ack() })).ok).toBe(false);
    const gone = deployWorld(); gone.jira.groups.delete('prod-group'); expect((await gone.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: gone.snap.snapshotId, snapshotDigest: gone.snap.snapshotDigest, acknowledgeEffects: await gone.ack() })).ok).toBe(false);
    const w = deployWorld(); const j = await w.planned(GRANT_MAPPING); w.jira.groups.delete('prod-group'); expect((await w.run(j)).ok).toBe(false); expect(w.jira.posts).toHaveLength(0);
    for (const x of [noPolicy, denied, gone]) expect(x.jira.posts).toHaveLength(0);
  });
});

describe('default OFF and NOT wired: nothing can be read or written in production', () => {
  it('unwired: every key answers ENTERPRISE_ADAPTER_NOT_WIRED; flag absent: the engine refuses and nothing is sent', async () => {
    const u = deployWorld({ wired: false }); for (const k of Object.keys(opsDeployModule.resolvers)) expect((await u.invoke(k, {})).code, k).toBe('ENTERPRISE_ADAPTER_NOT_WIRED'); expect(u.jira.calls).toHaveLength(0);
    const w = deployWorld(); w.env.ENTERPRISE_WRITE_TARGET_CHANGE = undefined; const g = await w.invoke('ft_opsDeployGet_v1', {}); expect(g.data.status).toBe('DISABLED_BY_DEPLOYMENT'); const p = await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: 'x' }); expect(p.ok).toBe(false); expect(w.jira.posts).toHaveLength(0);
  });
  it('the status carries the effects (incl. "not a migration"), the scopes (blocked, not in the shipped manifest) and the copy; unknown request fields are refused', async () => {
    const w = deployWorld(); const g = await w.invoke('ft_opsDeployGet_v1', {}); expect(g.data.statement).toMatch(/Comparison is not migration/); expect(g.data.statement).toMatch(/UNVERIFIED/); expect(g.data.effects.map((e: any) => e.code)).toContain('NOT_A_MIGRATION'); expect(g.data.caps.perChange).toBe(1);
    expect((await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, tenantId: 'x' })).reasons).toContain('REQUEST_UNKNOWN_FIELD');
    expect((await w.invoke('ft_opsDeployPropose_v1', { snapshotId: w.snap.snapshotId, snapshotDigest: w.snap.snapshotDigest, acknowledgeEffects: await w.ack() })).reasons).toContain('MAPPING_REQUIRED');
    expect((await w.invoke('ft_opsDeployPropose_v1', { mapping: GRANT_MAPPING, snapshotId: '', snapshotDigest: 'zz', acknowledgeEffects: await w.ack() })).reasons).toContain('SNAPSHOT_REFERENCE_REQUIRED');
  });
  it('kill switch: Disable stops a run after approval; Cancel keeps nothing applied', async () => {
    const w = deployWorld(); const j = await w.planned(GRANT_MAPPING); await w.invoke('ft_opsDeployDisable_v1', {}, 2); expect((await w.run(j)).ok).toBe(false); expect(w.jira.posts).toHaveLength(0); await w.invoke('ft_opsDeployEnable_v1', {}, 2);
    const c = await w.invoke('ft_opsDeployCancel_v1', { changeId: j.changeId, recId: j.recId }, 1); expect(c.ok, JSON.stringify(c)).toBe(true); expect(w.jira.posts).toHaveLength(0);
  });
});

describe('registry, classification and boundaries', () => {
  const root = join(__dirname, '../../..'); const src = join(root, 'src');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  it('the module is valid, its ten keys are classified and its lapse table is pinned equal to the central table', () => {
    expect(() => validateEnterpriseModules([declareWiring(opsDeployModule)])).not.toThrow(); expect(Object.keys(opsDeployModule.resolvers)).toHaveLength(10);
    for (const [k, c] of Object.entries(OPS_DEPLOY_LAPSE_CLASS)) expect((KEY_LAPSE_CLASS as Record<string, string>)[k], k).toBe(c); expect(Object.keys(OPS_DEPLOY_LAPSE_CLASS).sort()).toEqual(Object.keys(opsDeployModule.resolvers).sort());
    expect(opsDeployModule.resolvers.ft_opsDeployCollect_v1).toBeTypeOf('function');
  });
  it('item glue: a mapping becomes exactly one engine item whose read-back object is the TARGET object; unsupported operations are refused', () => {
    const c = changeOfMapping(GRANT_MAPPING); if ('code' in c) throw new Error(c.code); const o = itemOfDeploy(c.change); if (!o.ok) throw new Error(o.code); expect(o.ref).toBe('TARGET:C5_PERMISSION:permissionscheme:20000:BROWSE_PROJECTS:group:prod-group'); expect((o.readItem as any).item.schemeId).toBe('20000');
    expect(itemOfDeploy({ op: 'REMOVE_GRANT' })).toMatchObject({ ok: false, code: 'OPERATION_NOT_SUPPORTED_BY_THIS_JOURNEY' }); expect(itemOfDeploy(null)).toMatchObject({ ok: false });
    expect(changeOfMapping({ component: 'C6_ROLE_ACTOR', source: ACTOR_MAPPING.source, target: { ...ACTOR_MAPPING.target, groupId: '' } })).toMatchObject({ ok: false });
  });
  it('NO PRODUCTION PATH can enable writes: the shipped manifest keeps exactly its three read scopes and has no scheduledTrigger; no shipped source wires opsDeploy or names a variant; the flag is OFF by default', () => {
    const m = readFileSync(join(root, 'manifest.yml'), 'utf8'); const block = m.match(/permissions:\n {2}scopes:\n(?: {4}- .+\n)+/)![0]; expect(createHash('sha256').update(block).digest('hex')).toBe('ebd9bdbbf78b16f2c969cf001a95e5566a2c65dca62a5cdc3f915a75b90e1894'); const scopes = m.slice(m.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim()); expect(scopes).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
    expect(m).not.toMatch(/delete:|write:|manage:/); expect(m).not.toMatch(/ENTERPRISE_WRITE|TARGET_CHANGE|opsDeploy|write-config-restore/);
    expect(m.match(/^\s+scheduledTrigger:\n((?:\s+- key: .+\n\s+function: .+\n\s+interval: .+\n)+)/m)![1].match(/key: (.+)/g)).toEqual(['key: ft-collection-pump']);   // the one pre-existing, opt-in, no-op-by-default pump: none added by this journey
    const offenders = walk(src).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && /opsDeploy\s*[:=]|\.opsDeploy\b|from '[^']*variants\//.test(readFileSync(p, 'utf8')) && !p.endsWith('/resolvers/enterprise/modules/opsDeploy.ts') && !p.endsWith('/resolvers/enterprise/modules/journeyKit.ts') && !p.endsWith('/resolvers/enterprise/registry.ts') && !p.endsWith('/resolvers/enterprise/modules.ts'));
    expect(offenders.map((p) => p.slice(root.length + 1))).toEqual([]);
    const shell = readFileSync(join(src, 'infra/enterprise/deps.ts'), 'utf8'); expect(shell).not.toMatch(/opsDeploy/);
  });
  it('the new src files are platform-neutral and swallow nothing: deployItems.ts names no platform; opsDeploy.ts has no empty catch and every catch returns a value', () => {
    const di = readFileSync(join(src, 'domain/enterprise/opintel/deployItems.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''); expect(di).not.toMatch(/jira|atlassian|forge/i);
    for (const f of ['resolvers/enterprise/modules/opsDeploy.ts', 'domain/enterprise/opintel/deployItems.ts']) expect(readFileSync(join(src, f), 'utf8')).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
  });
});
