/** R66 shared contract changes: denial reasons, AuthContext/AdminCheck/sealing contract, JobState naming, the C5 limits module, the single licence mapper. */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as barrel from '../../../../src/domain/enterprise';
import {
  AUTH_DENIAL_REASONS, AUTH_CONTEXT_SEALED_FIELDS, AUTH_CONTEXT_MAX_LIFETIME_MS, AUTH_CONTEXT_SEAL_DOMAIN, AUTH_CONTEXT_DEFAULT_LIFETIME_MS, ADMIN_CHECK_FROM_PROBE, AUTH_ROLE_SLOTS, JOB_STATES, TERMINAL_JOB_STATES,
  type AuthContext, type AuthContextClaims, type AuthContextSealing, type JobStateName,
} from '../../../../src/domain/enterprise/sharedContracts';
import { effectiveJobState, startJob, type EvidenceJobState } from '../../../../src/domain/enterprise/shardedEvidence';
import { PLATFORM_LIMITS, LIMIT_TABLE, limitProvenance, defaultLimits } from '../../../../src/domain/enterprise/platformLimits';
import * as harness from '../../../support/scale/limits.mts';
import { KVS_VALUE_BUDGET_BYTES } from '../../../../src/domain/enterprise/valueBudget';
import { EXPORT_RESPONSE_LIMIT_BYTES } from '../../../../src/domain/enterprise/reporting/exportPlan';
import { COLLECTION_PLATFORM_LIMITS } from '../../../../src/domain/enterprise/collection/policy';
import * as entitlement from '../../../../src/domain/enterprise/entitlement';
import * as tiers from '../../../../src/domain/enterprise/capabilityTiers';
import * as licensing from '../../../../src/domain/enterprise/assurance/licensing';
import { CAPABILITIES } from '../../../../src/domain/enterprise/sharedContracts';

const SRC = join(__dirname, '..', '..', '..', '..', 'src');
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });
const ENTERPRISE_FILES = walk(join(SRC, 'domain', 'enterprise'));

describe('denial reasons', () => {
  it('UNKNOWN_CAPABILITY and STALE_AUTHORITY are in the shared contract, after the existing eight (order is part of the contract)', () => {
    expect([...AUTH_DENIAL_REASONS]).toEqual(['NO_IDENTITY', 'NOT_ADMINISTRATOR', 'PERMISSION_CHECK_FAILED', 'MALFORMED_PERMISSION_RESPONSE', 'ROLE_NOT_ASSIGNED', 'SELF_APPROVAL_PROHIBITED', 'LICENSE_REQUIRED', 'TENANT_MISMATCH', 'UNKNOWN_CAPABILITY', 'STALE_AUTHORITY']);
  });
});

describe('the shared AuthContext contract', () => {
  it('the sealed fields are exactly the AuthContext fields except `seal`, and the contract constants are fixed', () => {
    const sample: AuthContext = { tenantId: 't', actor: { kind: 'NONE', ref: null } as never, roles: ['REVIEWER'], capabilities: ['VIEW_EVIDENCE'], issuedAtMs: 1, expiresAtMs: 2, invocationId: 'i', seal: 's' };
    expect(Object.keys(sample).filter((k) => k !== 'seal').sort()).toEqual([...AUTH_CONTEXT_SEALED_FIELDS].sort());
    const claims: AuthContextClaims = { ...sample }; delete (claims as Partial<AuthContext>).seal;
    expect(Object.keys(claims)).not.toContain('seal');
    expect(AUTH_CONTEXT_SEAL_DOMAIN).toBe('ft-authctx:v2'); expect(AUTH_CONTEXT_MAX_LIFETIME_MS).toBe(PLATFORM_LIMITS.asyncInvocationMs); expect(AUTH_CONTEXT_DEFAULT_LIFETIME_MS).toBe(60_000);
    expect([...AUTH_CONTEXT_SEALED_FIELDS]).toEqual(['tenantId', 'invocationId', 'actor', 'roles', 'capabilities', 'issuedAtMs', 'expiresAtMs']);
    expect(ADMIN_CHECK_FROM_PROBE).toEqual({ GRANTED: 'VERIFIED_ADMIN', DENIED: 'NOT_ADMIN', ERROR: 'CHECK_FAILED', MALFORMED: 'MALFORMED' });
    expect([...AUTH_ROLE_SLOTS]).not.toContain('ADMINISTRATOR');
  });
  it('the sealing interface is a type-only contract: the module exports no sealing implementation and holds no module-level registry', () => {
    const s: AuthContextSealing | null = null; expect(s).toBeNull();
    const src = readFileSync(join(SRC, 'domain', 'enterprise', 'sharedContracts.ts'), 'utf8');
    expect(src).not.toMatch(/new (Weak)?(Set|Map)\(/);
  });
});

describe('JobStateName is ONLY the nine collection states; the evidence-store states are EvidenceJobState', () => {
  it('no module of src/domain/enterprise other than sharedContracts declares JobStateName, and the barrel has no ambiguity', () => {
    const decl = ENTERPRISE_FILES.filter((f) => /export type JobStateName\b/.test(readFileSync(f, 'utf8')));
    expect(decl).toEqual([join(SRC, 'domain', 'enterprise', 'sharedContracts.ts')]);
    expect('CollectionJobStateName' in barrel).toBe(false);
    const idx = readFileSync(join(SRC, 'domain', 'enterprise', 'index.ts'), 'utf8');
    expect(idx).not.toMatch(/export type \{ JobStateName/); expect(idx).toMatch(/EvidenceJobState/);
  });
  it('the evidence-store job states are DRAFT / COMMITTED (/ ABANDONED) and the nine collection states are unchanged', () => {
    const d = startJob({ jobId: 'job-12345678', createdAtUtc: '2026-12-01T00:00:00.000Z', expectedDatasets: ['projects'] });
    expect(d.ok).toBe(true);
    if (d.ok) { const st: EvidenceJobState = effectiveJobState(d.value, [], []); expect(st).toBe('DRAFT'); }
    const c: JobStateName = 'WAITING_QUOTA'; expect(JOB_STATES).toContain(c); expect(JOB_STATES).toHaveLength(9);
    expect([...TERMINAL_JOB_STATES].sort()).toEqual(['ABANDONED', 'COMMITTED', 'FAILED', 'PARTIAL']);
  });
});

describe('C5: one platform limits module', () => {
  it('every limit has a DOC or ASSUMPTION provenance and a reference', () => {
    for (const p of limitProvenance()) { expect(['DOC', 'ASSUMPTION']).toContain(p.source); expect(p.ref.length).toBeGreaterThan(10); }
    expect(Object.keys(PLATFORM_LIMITS).sort()).toEqual(Object.keys(LIMIT_TABLE).sort());
    expect(defaultLimits({ kvsValueBytes: 1 }).kvsValueBytes).toBe(1);
  });
  it('the harness, the value budget, the export response limit and the collection plane read the same module', () => {
    expect(harness.PLATFORM_LIMITS).toBe(PLATFORM_LIMITS);
    expect(KVS_VALUE_BUDGET_BYTES).toBe(PLATFORM_LIMITS.kvsValueBytes);
    expect(EXPORT_RESPONSE_LIMIT_BYTES).toBe(PLATFORM_LIMITS.frontendResponseBytes);
    expect(COLLECTION_PLATFORM_LIMITS).toEqual({ queueMaxDelaySeconds: PLATFORM_LIMITS.queueMaxDelaySeconds, queueCyclicPushes: PLATFORM_LIMITS.queueCyclicPushes, queueEventsPerPush: PLATFORM_LIMITS.queueEventsPerPush });
  });
  it('headline figures: 25 s UI, 900 s async, 240 KiB value, 5 MB response, 500-character key; ASSUMPTION provenance is carried, not hidden', () => {
    expect([PLATFORM_LIMITS.uiInvocationMs, PLATFORM_LIMITS.asyncInvocationMs, PLATFORM_LIMITS.kvsValueBytes, PLATFORM_LIMITS.frontendResponseBytes, PLATFORM_LIMITS.kvsKeyChars]).toEqual([25_000, 900_000, 245_760, 5_000_000, 500]);
    const prov = Object.fromEntries(limitProvenance().map((p) => [p.name, p.source]));
    expect(prov.frontendResponseBytes).toBe('ASSUMPTION'); expect(prov.kvsValueBytes).toBe('DOC');
  });
  it('no other module under src/domain/enterprise hard-codes the headline limits (no second source)', () => {
    const offenders = ENTERPRISE_FILES.filter((f) => !f.endsWith('platformLimits.ts')).filter((f) => /\b(240 \* 1024|245_?760|5_000_000)\b/.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')))
      .map((f) => f.slice(SRC.length));
    expect(offenders).toEqual([]);
  });
});

describe('licensing: one mapper and one FREE / PAID table', () => {
  it('assurance/licensing re-exports the shared mapper and tier table (same function objects, no duplicate)', () => {
    for (const k of ['readLicenseSnapshot', 'readLicenseFromRequest', 'classifyEntitlement', 'paidFeaturesAllowed', 'DOCUMENTED_LICENSE_FIELDS'] as const) expect((licensing as Record<string, unknown>)[k]).toBe((entitlement as Record<string, unknown>)[k]);
    for (const k of ['CAPABILITY_TIER', 'FEATURE_POLICY', 'FEATURE_IDS', 'FREE_FLOOR_FEATURES', 'isFreeFloorFeature'] as const) expect((licensing as Record<string, unknown>)[k]).toBe((tiers as Record<string, unknown>)[k]);
  });
  it('no second implementation of the mapper or the tier table exists anywhere in src', () => {
    const files = walk(SRC);
    const decl = (re: RegExp) => files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => f.slice(SRC.length));
    expect(decl(/export (async )?function (classifyEntitlement|readLicenseSnapshot)\b/)).toEqual(['/domain/enterprise/entitlement.ts']);
    expect(decl(/export const CAPABILITY_TIER\b/)).toEqual(['/domain/enterprise/capabilityTiers.ts']);
  });
  it('every capability is classified exactly once and the never-paywalled floor is FREE', () => {
    expect(Object.keys(tiers.CAPABILITY_TIER).sort()).toEqual([...CAPABILITIES].sort());
    for (const c of ['VIEW_PUBLIC_STATUS', 'VIEW_EVIDENCE', 'COLLECT', 'EXPORT_EVIDENCE', 'DELETE_EVIDENCE'] as const) expect(tiers.CAPABILITY_TIER[c]).toBe('FREE');
    for (const c of ['CONFIGURE', 'VIEW_CAMPAIGNS', 'MANAGE_CAMPAIGNS', 'REVIEW', 'APPROVE', 'MANAGE_EXCEPTIONS', 'MANAGE_REMEDIATION', 'VIEW_AUDIT_HISTORY'] as const) expect(tiers.CAPABILITY_TIER[c]).toBe('PAID');
  });
  it('the mapper is behaviour-preserving: undefined is UNLICENSED, active is LICENSED, evaluation is TRIAL, malformed is UNKNOWN and never allows paid features', () => {
    const now = Date.parse('2026-12-06T00:00:00Z');
    const a = (raw: unknown) => entitlement.classifyEntitlement(entitlement.readLicenseSnapshot(raw), now, 'FRESH');
    expect(a(undefined).state).toBe('UNLICENSED'); expect(a({ active: true }).state).toBe('LICENSED'); expect(a({ active: true, isEvaluation: true }).state).toBe('TRIAL');
    expect(a({ active: 'yes' }).state).toBe('UNKNOWN'); expect(entitlement.paidFeaturesAllowed(a({ active: 'yes' }))).toBe(false);
  });
});
