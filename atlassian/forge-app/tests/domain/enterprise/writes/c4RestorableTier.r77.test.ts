/**
 * C4 RESTORABLE-IDENTIFIER tier: isolated design and refusal tests (R77 owner decision 4). SYNTHETIC data only: no real or realistic person identifier appears; envelope ciphertext is a made-up base64 string.
 * The tier is refused and unreachable at runtime; the requirements and the assessment are pinned as data; C4 is not permanently narrowed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { C4_PRIVACY_CONTRACT, C4_UNAUTHORISED_TIERS, C4_MAX_GROUPS_PER_PLAN, C4_PREIMAGE_FLAG, validateMemberPreimage, validatePlanPreimageSet, type MemberPreimage } from '../../../../src/domain/enterprise/writes/groupMemberPreimage';
import {
  C4_RESTORABLE_FLAG, RESTORABLE_TIER_ASSESSMENT, RESTORABLE_TIER_REQUIREMENTS, evaluateRestorableTier, restorableTierAuthorised, restorableTierFlagOn, validateRestorableEnvelopeShape,
} from '../../../../src/domain/enterprise/writes/groupMemberRestorableTier';

const NOW = Date.parse('2026-12-10T10:00:00Z'); const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const env = (o: Record<string, string | undefined>) => o;
const envelope = (over: Record<string, unknown> = {}) => ({ schema: 'ft.c4RestorableEnvelope@1', scope: scopeDigestOf('tenant-A'), changeId: `wc_${'1'.repeat(32)}`, groupRef: `grp_${'2'.repeat(32)}`, purpose: 'GROUP_MEMBER_RE_ADD', keyId: `kid_${'3'.repeat(16)}`, ciphertext: ['SYNTHETIC', 'CIPHERTEXT', 'NOT', 'REAL'].join('/') + '00', memberCount: 3, capturedAtUtc: iso(NOW), expiresAtUtc: iso(NOW + 14 * DAY), ...over });

describe('the RESTORABLE-IDENTIFIER tier is refused and unreachable at runtime', () => {
  it('the authorisation gate is a constant false: no environment, argument or configuration can satisfy it', () => {
    expect(restorableTierAuthorised()).toBe(false); expect((restorableTierAuthorised as unknown as (...a: unknown[]) => unknown)({ [C4_RESTORABLE_FLAG]: 'true' }, 'true', true)).toBe(false); expect(restorableTierAuthorised.length).toBe(0);
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/groupMemberRestorableTier.ts'), 'utf8');
    expect(src).toMatch(/export const restorableTierAuthorised = \(\): false => false;/); expect(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')).not.toMatch(/process\.env|\bkvs\b|@forge|\.set\(|fetch\(|KvStore/);
  });
  it('every request is refused whatever the flag: off -> RESTORABLE_TIER_DISABLED, on -> RESTORABLE_TIER_NOT_AUTHORISED; the unmet list is the whole requirement list', () => {
    for (const e of [{}, { [C4_RESTORABLE_FLAG]: 'TRUE' }, { [C4_RESTORABLE_FLAG]: '1' }, { [C4_RESTORABLE_FLAG]: '' }]) expect(evaluateRestorableTier(env(e))).toMatchObject({ ok: false, code: 'RESTORABLE_TIER_DISABLED' });
    const on = evaluateRestorableTier(env({ [C4_RESTORABLE_FLAG]: 'true', [C4_PREIMAGE_FLAG]: 'true', ENTERPRISE_WRITE_CONFIG_RESTORE: 'true' })); expect(on).toMatchObject({ ok: false, code: 'RESTORABLE_TIER_NOT_AUTHORISED' }); expect(on.unmet).toEqual(RESTORABLE_TIER_REQUIREMENTS.map((r) => r.id));
    expect(restorableTierFlagOn({ [C4_RESTORABLE_FLAG]: 'true' })).toBe(true); expect(restorableTierFlagOn({})).toBe(false);
  });
  it('the tier named RESTORABLE_IDENTIFIER is still refused by the pre-image validator even with every flag on, and no authorised tier list contains it', () => {
    expect(C4_UNAUTHORISED_TIERS).toContain('RESTORABLE_IDENTIFIER'); const raw = { schema: 'ft.c4MemberPreimage@1', scope: scopeDigestOf('tenant-A'), changeId: `wc_${'1'.repeat(32)}`, groupRef: `grp_${'2'.repeat(32)}`, tier: 'RESTORABLE_IDENTIFIER', memberCount: 1, memberRefs: ['ap1_0000000000000001'], erasedCount: 0, capturedAtUtc: iso(NOW), expiresAtUtc: iso(NOW + DAY) };
    expect(validateMemberPreimage(raw, { env: { [C4_PREIMAGE_FLAG]: 'true', [C4_RESTORABLE_FLAG]: 'true' }, tenantId: 'tenant-A', nowMs: NOW })).toMatchObject({ ok: false, code: 'TIER_NOT_AUTHORISED' });
  });
  it('unreachable: nothing in src/ except the tier module itself references it (no resolver, no engine, no adapter, no UI), and the manifest keeps exactly its three scopes', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    const root = join(__dirname, '../../../../src'); const offenders = walk(root).filter((p) => /\.(ts|tsx|js|mjs)$/.test(p) && !p.endsWith('/writes/groupMemberRestorableTier.ts') && /groupMemberRestorableTier|C4_RESTORABLE_FLAG|ENTERPRISE_C4_RESTORABLE_IDENTIFIER/.test(readFileSync(p, 'utf8')) && !p.endsWith('/writes/groupMemberPreimage.ts'));
    expect(offenders).toEqual([]); const pre = readFileSync(join(root, 'domain/enterprise/writes/groupMemberPreimage.ts'), 'utf8'); expect(pre).not.toMatch(/from '\.\/groupMemberRestorableTier'/);
    const manifest = readFileSync(join(__dirname, '../../../../manifest.yml'), 'utf8'); expect(manifest.slice(manifest.indexOf('scopes:')).split('\n').filter((l) => /^\s+- (read|write|storage|manage|delete)/.test(l)).map((l) => l.trim())).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
    expect(manifest).not.toMatch(/ENTERPRISE_C4_RESTORABLE_IDENTIFIER/);
  });
});

describe('the design is recorded as testable data: requirements, assessment, and what C4 is not narrowed to', () => {
  it('every area the owner named is a requirement, none is satisfied, none has evidence', () => {
    const ids = RESTORABLE_TIER_REQUIREMENTS.map((r) => r.id); for (const want of ['TENANT_SPECIFIC_ENCRYPTION', 'RESTRICTED_ACCESS', 'PURPOSE_LIMITATION', 'RETENTION', 'DELETION', 'PRIVACY_EXPORT', 'ERASURE', 'INDEPENDENT_APPROVAL', 'VERIFIED_RECOVERY_LIMITATIONS', 'PRIVACY_LEGAL_DPA_ASSESSMENT']) expect(ids).toContain(want);
    expect(new Set(ids).size).toBe(ids.length); expect(RESTORABLE_TIER_REQUIREMENTS.every((r) => r.satisfied === false && r.evidence === null && r.statement.length > 40)).toBe(true); expect(Object.isFrozen(RESTORABLE_TIER_REQUIREMENTS)).toBe(true);
  });
  it('the privacy, legal and DPA assessment is required before activation and has not been started; C4 is not permanently narrowed; keyed pseudonyms are stated NOT to be complete restoration', () => {
    expect(RESTORABLE_TIER_ASSESSMENT).toMatchObject({ status: 'NOT_STARTED', doesNotPermanentlyNarrowC4: true }); expect(RESTORABLE_TIER_ASSESSMENT.requiredBeforeActivation.join(' ')).toMatch(/privacy impact[\s\S]*data-processing-agreement[\s\S]*owner authorisation/);
    expect(C4_PRIVACY_CONTRACT).toMatchObject({ keyedPseudonymsAreCompleteRestoration: false, reversibleByAutomation: false, restorableTier: { status: 'DESIGN_ONLY_REFUSED', authorised: false, permanentlyNarrowed: false } });
    const doc = readFileSync(join(__dirname, '../../../../docs/enterprise/WRITE_CAPABILITY_C4_PRIVACY_DESIGN_R77.md'), 'utf8'); expect(doc).toMatch(/NOT a complete membership[- ]restoration/i); expect(doc).toMatch(/not a permanent narrowing/i); expect(doc).toMatch(/DPA/);
  });
  it('plan-level bound: at most five groups per plan and one pre-image per group', () => {
    const p = (n: number): MemberPreimage => ({ schema: 'ft.c4MemberPreimage@1', scope: scopeDigestOf('tenant-A'), changeId: `wc_${'1'.repeat(32)}`, groupRef: `grp_${n.toString(16).padStart(32, '0')}`, tier: 'COUNT_ONLY', memberCount: 1, memberRefs: null, erasedCount: 0, capturedAtUtc: iso(NOW), expiresAtUtc: iso(NOW + DAY) });
    expect(C4_MAX_GROUPS_PER_PLAN).toBe(5); expect(validatePlanPreimageSet([1, 2, 3, 4, 5].map(p))).toEqual({ ok: true }); expect(validatePlanPreimageSet([1, 2, 3, 4, 5, 6].map(p))).toMatchObject({ ok: false, code: 'TOO_MANY_GROUPS' }); expect(validatePlanPreimageSet([p(1), p(1)])).toMatchObject({ code: 'DUPLICATE_GROUP' });
  });
});

describe('the future encrypted envelope: SHAPE only, synthetic ciphertext, plaintext identifiers refused (never called at runtime)', () => {
  it('a well-formed synthetic envelope passes the shape check; plaintext identifiers, person-named keys, extra fields, bad ids, bad retention and bad ciphertext are refused', () => {
    expect(validateRestorableEnvelopeShape(envelope())).toEqual({ ok: true });
    for (const bad of [envelope({ accountId: 'x' }), envelope({ ciphertext: 'someone@example.com' }), envelope({ members: ['a'] }), envelope({ extra: 1 }), envelope({ purpose: 'ANALYTICS' }), envelope({ scope: 'tenant-A' }), envelope({ keyId: 'key' }), envelope({ ciphertext: '!!' }), envelope({ memberCount: 0 }), envelope({ expiresAtUtc: iso(NOW + 31 * DAY) }), envelope({ expiresAtUtc: iso(NOW) }), null, [], 'x']) expect(validateRestorableEnvelopeShape(bad)).toMatchObject({ ok: false });
    expect(validateRestorableEnvelopeShape(envelope({ ciphertext: '557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01' }))).toMatchObject({ ok: false });
  });
  it('a valid envelope shape never opens the tier: the decision stays refused', () => { expect(validateRestorableEnvelopeShape(envelope()).ok).toBe(true); expect(evaluateRestorableTier({ [C4_RESTORABLE_FLAG]: 'true' }).ok).toBe(false); });
});
