/** R66 storage: template, entitlement-observation, job-entity and control-record families; the ftjob entity declaration; the persisted-or-injected decisions. */
import { priorityShardKey } from '../../../../src/domain/enterprise/campaigns/priorityIndex';
import { readBudgetKey, alertInboxKey, importedSourceKey, configSnapshotHeaderKey, auditHeadKey, auditRecordWatermarkKey, extendedDatasetKey, writeChangeSlotKey, actorLinkKey, erasureJobKey, exlHeadKey, remediationLinkKey, transformCertKey } from '../../../../src/domain/enterprise/storageKeys';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  KEY_FAMILIES, DELETION_COVERAGE, NO_EXPIRY_CLASS, templateKey, entitlementObservationKey, licenceCacheKey, jobEntityKey, controlRecordKey, lineageHeadKey, recordKey, familyForKey, ttlFor, ttlOrNull,
  CONTROL_RECORD_NAMES, KVS_KEY_MAX_LENGTH, type KeyFamilyId,
} from '../../../../src/domain/enterprise/storageKeys';
import { PLANNER_COVERAGE, ttlAssignment, enumerateInstallationKeys } from '../../../../src/domain/enterprise/runKeys';
import { deriveRecordId } from '../../../../src/domain/enterprise/governanceRecord';
import { PLATFORM_LIMITS } from '../../../../src/domain/enterprise/platformLimits';
import { COLLECTION_POLICY } from '../../../../src/domain/enterprise/collection/policy';
import { validateJobRecord } from '../../../../src/domain/enterprise/collection/jobModel';
import { mkWorld, kvOf, invoke } from '../../../__mocks__/publication-harness';

const APP = join(__dirname, '..', '..', '..', '..');
const manifest = parse(readFileSync(join(APP, 'manifest.yml'), 'utf8')) as {
  app: { storage: { entities: Array<{ name: string; attributes: Record<string, { type: string }>; indexes?: Array<{ name: string; range: string[]; partition?: string[] }> }> } };
  permissions: { scopes: string[]; external?: unknown }; modules: Record<string, unknown>;
};

describe('new key families (all four are in every table the pure planner and the deletion tool contract read)', () => {
  const NEW: KeyFamilyId[] = ['TEMPLATE', 'ENTITLEMENT_OBSERVATION', 'JOB_ENTITY', 'CONTROL_RECORD'];
  it('each has a prefix under ft:gov:v1:, a TTL class, a PLANNER_COVERAGE scope and a DELETION_COVERAGE row with coveredByPurePlanner true and wiredInDeletionTool true (Integration A: deletion tool enterprise stage)', () => {
    for (const id of NEW) {
      expect(KEY_FAMILIES[id].prefix.startsWith('ft:gov:v1:')).toBe(true);
      expect(['INSTALLATION_SCOPE', 'RUN_SCOPE']).toContain(PLANNER_COVERAGE[id]);
      const rows = DELETION_COVERAGE.filter((r) => r.familyId === id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ match: 'PREFIX', source: 'LANE1_GOVERNANCE', coveredByPurePlanner: true, wiredInDeletionTool: true, requirement: 'MUST_BE_DELETED_BY_DELETE_ALL' });
    }
    expect(PLANNER_COVERAGE.TEMPLATE).toBe('INSTALLATION_SCOPE'); expect(PLANNER_COVERAGE.JOB_ENTITY).toBe('RUN_SCOPE');
    expect(PLANNER_COVERAGE.CONTROL_RECORD).toBe('INSTALLATION_SCOPE'); expect(PLANNER_COVERAGE.ENTITLEMENT_OBSERVATION).toBe('INSTALLATION_SCOPE');
  });
  it('TTL classes: templates and the reserved observation use the audit-period ceiling, job records the raw class, control records NEVER expire', () => {
    expect(ttlFor('TEMPLATE')).toEqual({ unit: 'DAYS', value: 365 }); expect(ttlFor('ENTITLEMENT_OBSERVATION')).toEqual({ unit: 'DAYS', value: 365 });
    expect(ttlFor('JOB_ENTITY')).toEqual({ unit: 'DAYS', value: 90 });
    expect(KEY_FAMILIES.CONTROL_RECORD.ttlClass).toBe(NO_EXPIRY_CLASS);
    expect(() => ttlFor('CONTROL_RECORD')).toThrow('KEY_FAMILY_HAS_NO_TTL'); expect(ttlOrNull('CONTROL_RECORD')).toBeNull();
    expect(ttlAssignment(controlRecordKey('flags'))).toMatchObject({ familyId: 'CONTROL_RECORD', ttlClass: 'CONTROL_NO_EXPIRY', ttl: null });
    expect(ttlAssignment(templateKey(deriveRecordId('CAMPAIGN', 'template:tmpl-1:v1')))).toMatchObject({ familyId: 'TEMPLATE', ttlClass: 'AUDIT_PERIOD_MAX_365D' });
  });
  it('builders: template keys need a CAMPAIGN record id; job keys need 8 to 64 characters; control names are a closed set; every key is a valid Forge key', () => {
    const cid = deriveRecordId('CAMPAIGN', 'template:tmpl-1:v1');
    expect(templateKey(cid)).toBe(`ft:gov:v1:tpl:${cid}`); expect(familyForKey(templateKey(cid))).toBe('TEMPLATE');
    expect(() => templateKey(deriveRecordId('DECISION', 'decision:x:v1'))).toThrow('KEY_RECORD_ID_KIND_MISMATCH');
    expect(() => templateKey('../x')).toThrow();
    expect(jobEntityKey('job_00000001')).toBe('ft:gov:v1:ejob:job_00000001'); expect(familyForKey(jobEntityKey('job_00000001'))).toBe('JOB_ENTITY');
    for (const bad of ['short', 'x'.repeat(65), 'a b c d e f g', '']) expect(() => jobEntityKey(bad)).toThrow();
    expect([...CONTROL_RECORD_NAMES]).toEqual(['installation', 'flags', 'roles', 'identity', 'auditors', 'sigkeys', 'auditret', 'evidret']);
    expect(() => controlRecordKey('other' as never)).toThrow();
    expect(entitlementObservationKey()).toBe('ft:gov:v1:entl:state');
    for (const k of [templateKey(cid), jobEntityKey('job_00000001'), controlRecordKey('installation'), entitlementObservationKey()]) { expect(k).toMatch(/^[A-Za-z0-9:._-]+$/); expect(k.length).toBeLessThanOrEqual(KVS_KEY_MAX_LENGTH); }
  });
  it('the ledger head of every lineage is the EXISTING lineageHeadKey builder: no competing builder exists for templates, items, decisions or campaigns', () => {
    const src = readFileSync(join(APP, 'src', 'domain', 'enterprise', 'storageKeys.ts'), 'utf8');
    expect((src.match(/export const lineageHeadKey/g) ?? []).length).toBe(1);
    expect(src).not.toMatch(/export const (templateHeadKey|ledgerHeadKey|campaignHeadKey|decisionHeadKey)/);
    expect(lineageHeadKey('CAMPAIGN', deriveRecordId('CAMPAIGN', 'c1-key-12345'))).toMatch(/^ft:gov:v1:head:campaign:/);
    expect(recordKey('DECISION', deriveRecordId('DECISION', 'd1-key-12345'))).toMatch(/^ft:gov:v1:dec:/);
  });
  it('the pure installation enumeration lists a key of EVERY family (campaigns, review items, decisions, approvals, exceptions, remediation, verification, templates, job state, checkpoints, history pages, run manifests, heads, control)', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const sample: Record<string, string> = {};
    for (const kind of ['SCHEDULE_RUN', 'POLICY_EVAL', 'CAMPAIGN', 'REVIEW_ITEM', 'DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION'] as const) sample[kind] = recordKey(kind, deriveRecordId(kind, `${kind.toLowerCase()}-key-1234`));
    sample.TEMPLATE = templateKey(deriveRecordId('CAMPAIGN', 'template:t:v1'));
    sample.TRANSFORM_CERT = transformCertKey('cmp_' + 'a'.repeat(32)); sample.ENTITLEMENT_OBSERVATION = entitlementObservationKey(); sample.LICENCE_CACHE = licenceCacheKey(); sample.READ_BUDGET = readBudgetKey(29_000_000, 0); sample.REMEDIATION_LINK = remediationLinkKey('rvw_' + 'a'.repeat(32)); sample.ACTOR_LINK = actorLinkKey('dec_' + 'a'.repeat(32)); sample.ERASURE_JOB = erasureJobKey(); sample.JOB_ENTITY = jobEntityKey('job_00000001'); sample.CONTROL_RECORD = controlRecordKey('installation'); sample.EXCEPTION_LEDGER = exlHeadKey(); sample.CAMPAIGN_PRIORITY_INDEX = priorityShardKey('cmp_' + 'a'.repeat(32), 0); sample.AUDIT_EVENT = auditHeadKey(); sample.WRITE_CHANGE = writeChangeSlotKey('wc_' + 'a'.repeat(32), 1); sample.AUDIT_RECORD = auditRecordWatermarkKey(); sample.EXTENDED_DATASET = extendedDatasetKey('workflows'); sample.ALERTING = alertInboxKey('2026-01-01T00:00:00.000Z', 'alr_' + 'a'.repeat(24)); sample.CONFIG_SNAPSHOT = configSnapshotHeaderKey('a'.repeat(16), 'snap_' + 'a'.repeat(16)); sample.IMPORTED_SOURCE = importedSourceKey('a'.repeat(16), 'snap_' + 'a'.repeat(16));
    await invoke(w, async () => { for (const [id, k] of Object.entries(sample)) await kv.set(k, { sample: id }); });
    for (const [id, prefix] of Object.entries({ LINEAGE_HEAD: 'head:decision:x1', POLICY_VERSION: 'policy:p1:0000000001', EVIDENCE_REF: 'evref:s1', DATASET_CHUNK: 'chunk:ds_1:0000000000', DATASET_MANIFEST: 'manifest:ds_1', RUN_MANIFEST: 'rman:job_00000001', JOB_STATE: 'job:job_00000001', HISTORY_PAGE: 'hpage:h1:0000000000', HISTORY_INDEX: 'hindex:h1', RUN_CHECKPOINT: 'ckpt:job_00000001' })) await invoke(w, () => kv.set(`ft:gov:v1:${prefix}`, { sample: id }));
    const found = new Set((await invoke(w, () => enumerateInstallationKeys(kv))).value.keys.map((k: { familyId: unknown }) => k.familyId));
    for (const id of Object.keys(KEY_FAMILIES)) expect(found.has(id as KeyFamilyId), id).toBe(true);
    expect(Object.keys(PLANNER_COVERAGE).sort()).toEqual(Object.keys(KEY_FAMILIES).sort());
    expect(DELETION_COVERAGE.filter((r) => r.source === 'LANE1_GOVERNANCE').every((r) => r.coveredByPurePlanner)).toBe(true);
  });
});

describe('persisted or injected (decisions)', () => {
  it('the CostGuard state is INJECTED ONLY: no key family exists for it (the hourly quota window lives in the installation control record)', () => {
    expect(Object.keys(KEY_FAMILIES).filter((k) => /COST|GUARD|BREAKER/i.test(k))).toEqual([]);
    const doc = readFileSync(join(APP, 'docs', 'enterprise', 'STORAGE_DECISIONS_R66.md'), 'utf8');
    expect(doc).toMatch(/CostGuard state: INJECTED ONLY/); expect(doc).toMatch(/Entitlement observation: PERSISTED ONLY IF/);
  });
});

describe('manifest: the ftjob entity, nothing else (scopes, egress, triggers unchanged)', () => {
  const ent = manifest.app.storage.entities.find((e) => e.name === 'ftjob')!;
  it('ftlock is unchanged in name and ftjob (R66) and ftgov (R68, governance cells) are the only new entities; the app stays far below the 20-entity limit', () => {
    expect(manifest.app.storage.entities.map((e) => e.name)).toEqual(['ftlock', 'ftjob', 'ftgov']); expect(manifest.app.storage.entities.length).toBeLessThanOrEqual(PLATFORM_LIMITS.kvsEntitiesPerApp);
  });
  it('ftjob has at most 50 attributes and 7 indexes, uses float (never 32-bit integer) for epoch milliseconds, and its index attributes are declared', () => {
    expect(Object.keys(ent.attributes).length).toBeLessThanOrEqual(PLATFORM_LIMITS.kvsAttributesPerEntity);
    expect((ent.indexes ?? []).length).toBeLessThanOrEqual(7);
    for (const a of ['createdAt', 'updatedAt', 'leaseExpiresAt', 'resumeAfter', 'seq']) expect(ent.attributes[a].type).toBe('float');
    expect(Object.values(ent.attributes).some((a) => a.type === 'integer')).toBe(false);
    for (const i of ent.indexes ?? []) for (const a of [...(i.partition ?? []), ...i.range]) expect(Object.keys(ent.attributes)).toContain(a);
  });
  it('every attribute the job store contract needs is declared: role, phase, state (the nine job states fit), context kind, seq (CAS), times, record (<= job record cap)', () => {
    for (const a of ['role', 'phase', 'state', 'contextKind', 'seq', 'createdAt', 'updatedAt', 'leaseExpiresAt', 'resumeAfter', 'record']) expect(ent.attributes[a], a).toBeDefined();
    expect(COLLECTION_POLICY.maxJobRecordBytes).toBeLessThanOrEqual(PLATFORM_LIMITS.kvsValueBytes);
    expect(validateJobRecord({}).ok).toBe(false);
  });
  it('permissions are EXACTLY read:jira-user, read:jira-work, storage:app; no external egress, no web trigger, only the collection pump trigger and its consumer', () => {
    expect(manifest.permissions.scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
    expect(manifest.permissions.external).toBeUndefined();
    const raw = readFileSync(join(APP, 'manifest.yml'), 'utf8').replace(/^\s*#.*$/gm, '');
    // R66 integration B: the ONLY additions are the hourly collection pump (scheduledTrigger) and its queue consumer module; nothing else
    expect(raw).not.toMatch(/webtrigger|external:|fetch:|licensing/);
    expect(Object.keys(manifest.modules).sort()).toEqual(['consumer', 'function', 'jira:adminPage', 'jira:dashboardGadget', 'scheduledTrigger']);
    expect((manifest.modules as any).scheduledTrigger).toEqual([{ key: 'ft-collection-pump', function: 'ft-collection-pump-fn', interval: 'hour' }]);
    expect((manifest.modules as any).consumer).toEqual([{ key: 'ft-collection-wake-consumer', queue: 'ft-collection-wake', function: 'ft-collect-consumer-fn' }]);
    expect(Object.keys((manifest as unknown as { app: Record<string, unknown> }).app).sort()).toEqual(['description', 'id', 'runtime', 'storage']);
  });
});
