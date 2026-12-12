/**
 * G20: pins the EXISTING delegated-auditor role semantics (no new grants): the closed set of auditor resolvers and their classification, read-only capabilities only, grant management
 * administrator-only, the four evidence classes as the only grantable classes, and default-deny (feature switch exactly 'ON', every auditor-facing key tied to a grant and an evidence class).
 * Behavioural coverage of grants, expiry, revocation and licence lapse is in tests/runtime/acceptance/34, 38, 39 and 44.
 */
import { describe, it, expect } from 'vitest';
import { auditorAccessModule, AUDITOR_KEYS } from '../../src/resolvers/enterprise/modules/auditorAccess';
import { AUDITOR_EVIDENCE_CLASSES, EMPTY_AUDITOR_LEDGER, planAuditorGrant } from '../../src/domain/enterprise/auditorGrants';
import { AUDITOR_ACCESS_ENABLED } from '../../src/infra/enterprise/deps';

const cls = auditorAccessModule.classification as Record<string, any>;
const MANAGEMENT = ['ft_auditorGrant_v1', 'ft_auditorRevoke_v1', 'ft_auditorGrantList_v1', 'ft_auditorScopeReduce_v1'];
const AUDITOR_FACING = ['ft_auditorMyAccess_v1', 'ft_auditorSnapshots_v1', 'ft_auditorPacks_v1', 'ft_auditorAudit_v1', 'ft_auditorDecisions_v1', 'ft_auditorRemediation_v1', 'ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'];

describe('G20 role semantics (pinned)', () => {
  it('the auditor surface is a closed set, every key is classified, and nothing else is exposed', () => {
    expect([...AUDITOR_KEYS].sort()).toEqual([...MANAGEMENT, ...AUDITOR_FACING].sort());
    expect(Object.keys(cls).sort()).toEqual([...AUDITOR_KEYS].sort());
  });
  it('grant management is administrator-only: ADMIN class, no auditor audience', () => {
    for (const k of MANAGEMENT) { expect(cls[k].class).toBe('ADMIN'); expect(cls[k].audience).toBeUndefined(); expect(cls[k].auditorNeed).toBeUndefined(); }
  });
  it('every auditor-facing key is reachable only through a grant (audience GRANTED_AUDITOR) for a named evidence class, with no personal attribution', () => {
    for (const k of AUDITOR_FACING) { expect(cls[k]).toMatchObject({ class: 'ADMIN', audience: 'GRANTED_AUDITOR', attribution: 'NONE' }); expect([...AUDITOR_EVIDENCE_CLASSES, 'ANY']).toContain(cls[k].auditorNeed.evidenceClass); }
  });
  it('only read-only capabilities are used by the auditor surface (no write, collect, configure or decide capability)', () => {
    const used = new Set(Object.values(cls).map((c) => c.capability));
    expect([...used].sort()).toEqual(['EXPORT_EVIDENCE', 'VIEW_AUDIT_HISTORY', 'VIEW_EVIDENCE']);
    for (const k of AUDITOR_FACING) expect(['VIEW_EVIDENCE', 'EXPORT_EVIDENCE']).toContain(cls[k].capability);
  });
  it('only the export keys carry the export requirement; the evidence class mapping is fixed', () => {
    expect(AUDITOR_FACING.filter((k) => cls[k].auditorNeed.export === true).sort()).toEqual(['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1']);
    expect(Object.fromEntries(AUDITOR_FACING.map((k) => [k, cls[k].auditorNeed.evidenceClass]))).toEqual({
      ft_auditorMyAccess_v1: 'ANY', ft_auditorSnapshots_v1: 'SNAPSHOTS', ft_auditorPacks_v1: 'PACKS', ft_auditorAudit_v1: 'AUDIT_HISTORY', ft_auditorDecisions_v1: 'AUDIT_HISTORY',
      ft_auditorRemediation_v1: 'REMEDIATION_HISTORY', ft_auditorExportOpen_v1: 'PACKS', ft_auditorExportPage_v1: 'PACKS' });
  });
  it('the grantable evidence classes are exactly four; an unknown or duplicate class is refused (no new role grant can be created)', () => {
    expect([...AUDITOR_EVIDENCE_CLASSES]).toEqual(['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY']);
    const actor = { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } as never; const by = { kind: 'PSEUDONYM', ref: 'ap1_fedcba9876543210' } as never; const NOW = Date.UTC(2026, 5, 1);
    const plan = (classes: unknown) => planAuditorGrant(EMPTY_AUDITOR_LEDGER, { requestId: 'grant-request-00001', actor, classes, expiresAtMs: NOW + 86_400_000, tenantId: 'tenant-a' } as never, by, NOW);
    expect(plan(['SNAPSHOTS']).status).toBe('PLANNED');   // control: the same request with a legal class is accepted
    for (const classes of [['ADMIN'], ['WRITE'], ['SNAPSHOTS', 'SNAPSHOTS'], [], ['SNAPSHOTS', 'ALL'], 'SNAPSHOTS']) expect(plan(classes)).toEqual({ status: 'REFUSED', code: 'CLASSES_INVALID' });
  });
  it('default-deny: the feature switch is ON only for the exact value ON', () => {
    for (const v of [undefined, '', 'on', 'On', 'true', '1', 'ON ', ' ON', 'OFF', 'enabled']) expect(AUDITOR_ACCESS_ENABLED({ ENTERPRISE_AUDITOR_ACCESS: v })).toBe(false);
    expect(AUDITOR_ACCESS_ENABLED(undefined)).toBe(false); expect(AUDITOR_ACCESS_ENABLED({})).toBe(false); expect(AUDITOR_ACCESS_ENABLED({ ENTERPRISE_AUDITOR_ACCESS: 'ON' })).toBe(true);
  });
});
