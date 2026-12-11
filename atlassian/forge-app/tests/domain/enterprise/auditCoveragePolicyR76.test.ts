/**
 * R76 AUDIT3: the audit coverage policy is machine-checked against the code that wires it. A new resolver key, legacy resolver or pump step fails here until it is classified; a MANDATORY or BEST_EFFORT
 * classification without wiring (or wiring without classification) fails; the document table must equal the derived table (`UPDATE_AUDIT_POLICY_DOC=1 npx vitest run <this file>` rewrites it).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { AUDIT_POLICY, SYSTEM_AUDIT_POLICY, isAssuranceSuccess, policyOf } from '../../../src/domain/enterprise/auditCoveragePolicy';
import { BEST_EFFORT_AUDIT_KEYS, MANDATORY_AUDIT_KEYS } from '../../../src/domain/enterprise/auditedKeys';
import { RESOLVER_CLASSIFICATION } from '../../../src/domain/enterprise/assurance/resolverClassification';
import { PUMP_STEP_TIERS } from '../../../src/infra/enterprise/pumpMaintenance';
import { pendingAuditEnvelope } from '../../../src/resolvers/enterprise/registry';

const DOC = 'docs/enterprise/AUDIT_COVERAGE_POLICY_R76.md';
const registryKeys = ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers)).sort();
const rows = (surface: string) => AUDIT_POLICY.filter((r) => r.surface === surface);

describe('every operation is classified exactly once', () => {
  it('the enterprise registry: each key has exactly one row and no row names an unknown key', () => {
    expect(rows('REGISTRY').map((r) => r.key).sort()).toEqual([...registryKeys].sort());
    expect(new Set(AUDIT_POLICY.map((r) => `${r.surface}:${r.key}`)).size).toBe(AUDIT_POLICY.length);
  });
  it('the legacy resolvers of gadget-resolver.ts: each shipped key has exactly one row (the delete-all tool included)', () => {
    expect(rows('LEGACY').map((r) => r.key).sort()).toEqual(RESOLVER_CLASSIFICATION.map((r) => r.key).sort());
  });
  it('the scheduled pump steps: every step of PUMP_STEP_TIERS is classified (plus the pump status record, the collection pump and the consumer)', () => {
    const keys = SYSTEM_AUDIT_POLICY.map((r) => r.key);
    for (const k of Object.keys(PUMP_STEP_TIERS)) expect(keys, k).toContain(k);
    expect(new Set(keys).size).toBe(keys.length);
    expect(SYSTEM_AUDIT_POLICY.filter((r) => r.cls === 'MANDATORY').every((r) => r.counter !== null && r.kind !== null)).toBe(true);
  });
  it('NOT_AUDITED always states a basis', () => { for (const r of [...AUDIT_POLICY, ...SYSTEM_AUDIT_POLICY]) expect(r.basis.length, r.key).toBeGreaterThan(20); });
});

describe('classification and wiring agree in both directions', () => {
  it('MANDATORY registry rows are exactly MANDATORY_AUDIT_KEYS (legacy resolvers are listed separately); BEST_EFFORT rows are exactly BEST_EFFORT_AUDIT_KEYS', () => {
    const legacy = new Set(rows('LEGACY').map((r) => r.key));
    expect(AUDIT_POLICY.filter((r) => r.cls === 'MANDATORY' && r.mechanism === 'INTENT_FIRST_OUTBOX').map((r) => r.key).sort()).toEqual(Object.keys(MANDATORY_AUDIT_KEYS).sort());
    expect(AUDIT_POLICY.filter((r) => r.cls === 'BEST_EFFORT').map((r) => r.key).sort()).toEqual(Object.keys(BEST_EFFORT_AUDIT_KEYS).sort());
    for (const k of [...Object.keys(MANDATORY_AUDIT_KEYS), ...Object.keys(BEST_EFFORT_AUDIT_KEYS)]) expect(registryKeys.includes(k) || legacy.has(k), `${k} is neither a registry key nor a legacy resolver`).toBe(true);
  });
  it('the legacy delete-all tool is MANDATORY by deletion receipt, and the source states why no audit event is written into the dataset it deletes', () => {
    expect(policyOf('ft_deleteSnapshots_v1')).toMatchObject({ cls: 'MANDATORY', mechanism: 'DELETION_RECEIPT', surface: 'LEGACY' });
    expect(readFileSync('src/resolvers/ft_deleteSnapshots_v1.ts', 'utf8')).not.toMatch(/auditStore|runWithMandatoryAudit|bestEffortAudit/);   // writing into the deleted family would create unauthorised residue
    expect(readFileSync(DOC, 'utf8')).toMatch(/unauthorised residue/);
  });
  it('privileged mutations and exports are NOT left unaudited: no NOT_AUDITED key looks like a mutation, except the stated exceptions', () => {
    const mutating = /^ft_(create|set|save|assign|revoke|record|renew|accept|decline|submit|select|grant|delete|erase|privacyErase(Confirm)|identityConsentSet|storageDelete|storageRun|auditor(Grant|Revoke|ScopeReduce)_v1$|camp(Create|Materialize|Transition|Assign|Revise|Advance)|rem(Confirm|Reject)|start|collect|export)/;
    const exceptions = new Set(['ft_storageReconcileDrafts_v1', 'ft_exportPage_v1']);   // a page of an export whose open is MANDATORY-audited; housekeeping of the app's own drafts
    for (const r of AUDIT_POLICY.filter((x) => x.cls === 'NOT_AUDITED' && x.surface === 'REGISTRY')) if (mutating.test(r.key)) expect(exceptions.has(r.key), `${r.key} looks like a mutation but is NOT_AUDITED`).toBe(true);
  });
  it('no recursion: every key that reads the audit trail is NOT_AUDITED', () => {
    for (const k of ['ft_listGovernanceAudit_v1', 'ft_auditorAudit_v1']) expect(policyOf(k)?.cls).toBe('NOT_AUDITED');
  });
  it('the mandatory set covers the owner list: auditor grant/revoke/scope-reduce/export-use, role, exception, policy, privacy, privileged export, deletion, retention, collection flags', () => {
    for (const k of ['ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorScopeReduce_v1', 'ft_auditorExportOpen_v1', 'ft_exportOpen_v1', 'ft_assignRole_v1', 'ft_revokeRole_v1', 'ft_createException_v1', 'ft_renewException_v1', 'ft_revokeException_v1',
      'ft_createPolicyVersion_v1', 'ft_selectEvaluationPolicy_v1', 'ft_setVerificationPolicy_v1', 'ft_identityConsentSet_v1', 'ft_privacyEraseConfirm_v1', 'ft_storageDeleteRuns_v1', 'ft_storageRunRetention_v1', 'ft_auditRetention_v1', 'ft_setCollectionFlags_v1', 'saveMonitoringConfig'])
      expect(policyOf(k)?.cls, k).toBe('MANDATORY');
  });
});

describe('the document table equals the derived table', () => {
  const table = (): string => {
    const line = (r: { key: string; surface: string; cls: string; mechanism: string; kind: string | null; basis: string }) => `| \`${r.key}\` | ${r.surface} | ${r.cls} | ${r.mechanism} | ${r.kind ?? '-'} | ${r.basis.replace(/\|/g, '/')} |`;
    return ['| Key | Surface | Class | Mechanism | Event kind | Basis |', '|---|---|---|---|---|---|', ...[...AUDIT_POLICY, ...SYSTEM_AUDIT_POLICY].map(line)].join('\n');
  };
  it('matches (regenerate with UPDATE_AUDIT_POLICY_DOC=1)', () => {
    const doc = readFileSync(DOC, 'utf8'); const b = '<!-- POLICY_TABLE_BEGIN -->', e = '<!-- POLICY_TABLE_END -->';
    const have = doc.slice(doc.indexOf(b) + b.length, doc.indexOf(e)).trim();
    if (process.env.UPDATE_AUDIT_POLICY_DOC === '1') { writeFileSync(DOC, `${doc.slice(0, doc.indexOf(b) + b.length)}\n${table()}\n${doc.slice(doc.indexOf(e))}`); return; }
    expect(have).toBe(table());
  });
});

describe('C6.7: a pending audit is never assurance success', () => {
  it('isAssuranceSuccess refuses the pending envelope, an envelope flagged not-complete, and anything not ok', () => {
    const pending = pendingAuditEnvelope({ ok: true, data: { status: 'COMPLETED', receipt: { signature: 'x' } } }, 'AUDIT_RECONCILIATION_RUNS_AUTOMATICALLY', '2026-01-01T00:00:00.000Z');
    expect(pending).toMatchObject({ ok: false, code: 'COMPLETED_AUDIT_PENDING', assuranceComplete: false });
    expect((pending.data as { assuranceComplete: boolean; auditPending: boolean; receipt: unknown })).toMatchObject({ assuranceComplete: false, auditPending: true });   // the one-time receipt is kept but marked
    expect(isAssuranceSuccess(pending)).toBe(false);
    expect(isAssuranceSuccess({ ok: true, data: { assuranceComplete: false } })).toBe(false);
    expect(isAssuranceSuccess({ ok: true, data: { auditPending: true } })).toBe(false);
    expect(isAssuranceSuccess({ ok: true, code: 'COMPLETED_AUDIT_PENDING' })).toBe(false);
    expect(isAssuranceSuccess({ ok: false })).toBe(false);
    expect(isAssuranceSuccess(null)).toBe(false);
    expect(isAssuranceSuccess({ ok: true, data: { status: 'COMPLETED' } })).toBe(true);   // negative control: a normal success still passes
  });
});
