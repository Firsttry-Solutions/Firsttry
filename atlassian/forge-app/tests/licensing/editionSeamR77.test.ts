/** Capability-based edition mapping seam (UNRATIFIED, INERT). Pure; nothing activated. Platform facts: license.capabilitySet is the only edition signal; editions share one permission set; downgrade never removes free-floor evidence access. LOCAL_PROVEN only. */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EDITION_MAPPING_STATUS, EDITION_KEYS, EDITIONS_SHARE_ONE_PERMISSION_SET, FEATURE_EDITION_MAP, editionKeyOfCapabilitySet, editionMappingViolations, featureAvailableForEdition, EDITIONS } from '../../src/domain/enterprise/editionPolicy';
import { FEATURE_IDS, FEATURE_POLICY, type FeatureId } from '../../src/domain/enterprise/capabilityTiers';
import { readLicenseSnapshot, classifyEntitlement, paidFeaturesAllowed } from '../../src/domain/enterprise/entitlement';

const APP = join(__dirname, '..', '..'); const NOW = Date.parse('2026-12-13T12:00:00Z');
const PAID = FEATURE_IDS.filter((f) => FEATURE_POLICY[f].tier === 'PAID'); const FREE = FEATURE_IDS.filter((f) => FEATURE_POLICY[f].tier === 'FREE');
const MARKERS: unknown[] = ['capabilitystandard', 'capabilitystandard ', 'CapabilityAdvanced', 'capabilityadvanced', null, undefined, '', 'capabilitygold', 42, {}, ['capabilityadvanced']];
const LICENCES: Record<string, unknown> = {
  active: { active: true }, trial: { active: true, isEvaluation: true, trialEndDate: '2027-01-01T00:00:00.000Z' }, inactive: { active: false }, expired: { active: false, subscriptionEndDate: '2026-01-01T00:00:00.000Z' },
  undef: undefined, malformed: { active: 'yes' }, advancedButInactive: { active: false, capabilitySet: 'capabilityadvanced' }, unrecognisedMarker: { active: true, capabilitySet: 'capabilitygold' },
};
const entitled = (raw: unknown): boolean => paidFeaturesAllowed(classifyEntitlement(readLicenseSnapshot(raw) as any, NOW, 'FRESH' as any));

describe('edition mapping seam: unratified and inert by default', () => {
  it('is marked unratified, uses neutral keys and models no per-edition permission difference', () => {
    expect(EDITION_MAPPING_STATUS).toBe('UNRATIFIED_INERT'); expect([...EDITION_KEYS]).toEqual(['EDITION_BASE', 'EDITION_EXTENDED']); expect(EDITIONS_SHARE_ONE_PERMISSION_SET).toBe(true);
    for (const k of EDITION_KEYS) expect(k).not.toMatch(/standard|advanced|premium|pro|enterprise|free|price/i);
    expect(editionMappingViolations(FEATURE_EDITION_MAP)).toEqual([]);
  });
  it('INERT: every paid feature sits in the lowest edition, so for every marker an active licence holds exactly the paid features the single existing edition holds', () => {
    expect(Object.keys(FEATURE_EDITION_MAP).sort()).toEqual([...EDITIONS.PAID.features].sort()); expect(new Set(Object.values(FEATURE_EDITION_MAP))).toEqual(new Set(['EDITION_BASE']));
    for (const m of MARKERS) for (const f of PAID) expect(featureAvailableForEdition(f, true, m), `${f} / ${String(m)}`).toBe(true);
  });
  it('only documented capabilitySet strings select the higher edition (trim and case tolerant); null, absent and anything else is the lowest', () => {
    expect(editionKeyOfCapabilitySet('capabilityadvanced')).toBe('EDITION_EXTENDED'); expect(editionKeyOfCapabilitySet(' CapabilityAdvanced ')).toBe('EDITION_EXTENDED');
    for (const m of ['capabilitystandard', 'capabilitystandard ', null, undefined, '', 'capabilitygold', 42, {}, ['capabilityadvanced']]) expect(editionKeyOfCapabilitySet(m), String(m)).toBe('EDITION_BASE');
  });
  it('NEGATIVE CONTROLS: a free feature in a mapping, an unmapped paid feature, an unknown feature and an unknown key are each reported', () => {
    const base = { ...FEATURE_EDITION_MAP } as Record<string, string | undefined>;
    expect(editionMappingViolations({ ...base, READ_STORED_EVIDENCE: 'EDITION_BASE' })).toContain('FREE_FEATURE_IN_MAPPING:READ_STORED_EVIDENCE');
    const { AUDIT_HISTORY: _drop, ...missing } = base; expect(editionMappingViolations(missing)).toContain('PAID_FEATURE_UNMAPPED:AUDIT_HISTORY');
    expect(editionMappingViolations({ ...base, NOPE: 'EDITION_BASE' })).toContain('UNKNOWN_FEATURE:NOPE');
    expect(editionMappingViolations({ ...base, AUDIT_HISTORY: 'EDITION_GOLD' })).toContain('UNKNOWN_EDITION_KEY:AUDIT_HISTORY:EDITION_GOLD');
  });
});

describe('a hypothetical ratified split behaves safely (test-local table; not the shipped mapping)', () => {
  const split = { ...FEATURE_EDITION_MAP, AUDIT_HISTORY: 'EDITION_EXTENDED', COMPARISON_DRIFT: 'EDITION_EXTENDED' } as Partial<Record<FeatureId, 'EDITION_BASE' | 'EDITION_EXTENDED'>>;
  it('the split is valid, the higher edition holds everything, the lower loses only the moved features, and an unmapped paid feature is refused', () => {
    expect(editionMappingViolations(split)).toEqual([]);
    for (const f of PAID) expect(featureAvailableForEdition(f, true, 'capabilityadvanced', split)).toBe(true);
    expect(featureAvailableForEdition('AUDIT_HISTORY', true, 'capabilitystandard', split)).toBe(false); expect(featureAvailableForEdition('AUDIT_HISTORY', true, null, split)).toBe(false);
    expect(featureAvailableForEdition('REVIEW_WORKFLOW', true, null, split)).toBe(true);
    expect(featureAvailableForEdition('AUDIT_HISTORY', true, 'capabilityadvanced', {})).toBe(false);
  });
  it('capabilitySet is never an authority: an inactive licence with the higher marker has no paid feature, and the engine itself does not read the marker into entitlement', () => {
    for (const f of PAID) expect(featureAvailableForEdition(f, false, 'capabilityadvanced', split)).toBe(false);
    expect(entitled(LICENCES.advancedButInactive)).toBe(false); expect(entitled({ active: true, capabilitySet: 'capabilityadvanced' })).toBe(entitled({ active: true, capabilitySet: 'capabilitystandard' }));
  });
});

describe('PIN: an expired, inactive, downgraded or unrecognised entitlement never locks customers out of their own evidence', () => {
  it('every free-floor feature (read, export, offline verification, deletion, manual collection) is available in every licence state, every marker and every mapping', () => {
    const mappings = [FEATURE_EDITION_MAP, { ...FEATURE_EDITION_MAP, AUDIT_HISTORY: 'EDITION_EXTENDED' }, {}] as Partial<Record<FeatureId, 'EDITION_BASE' | 'EDITION_EXTENDED'>>[];
    expect(FREE).toEqual(expect.arrayContaining(['READ_STORED_EVIDENCE', 'EXPORT_STORED_EVIDENCE', 'OFFLINE_VERIFICATION', 'DELETE_STORED_EVIDENCE', 'COLLECT_MANUAL', 'EXPORT_PACK_V5']));
    for (const [name, raw] of Object.entries(LICENCES)) for (const m of MARKERS) for (const map of mappings) for (const f of FREE) expect(featureAvailableForEdition(f, entitled(raw), m, map), `${name} ${String(m)} ${f}`).toBe(true);
  });
  it('downgrade path (extended to base, then lapse): free features stay, only moved paid features go, and nothing free is ever in the mapping', () => {
    const split = { ...FEATURE_EDITION_MAP, AUDIT_HISTORY: 'EDITION_EXTENDED' } as Partial<Record<FeatureId, 'EDITION_BASE' | 'EDITION_EXTENDED'>>;
    const before = FEATURE_IDS.filter((f) => featureAvailableForEdition(f, true, 'capabilityadvanced', split)); const afterDowngrade = FEATURE_IDS.filter((f) => featureAvailableForEdition(f, true, 'capabilitystandard', split)); const afterLapse = FEATURE_IDS.filter((f) => featureAvailableForEdition(f, false, 'capabilitystandard', split));
    expect(before.filter((f) => !afterDowngrade.includes(f))).toEqual(['AUDIT_HISTORY']); expect(afterLapse).toEqual([...FREE]);
    for (const f of FREE) expect(Object.keys(FEATURE_EDITION_MAP)).not.toContain(f);
  });
});

describe('nothing is activated', () => {
  it('no runtime source or tool imports the seam, the manifest declares no editions and no licensing, and scopes are unchanged (editions share one permission set)', () => {
    const r = spawnSync('git', ['grep', '--untracked', '-l', 'editionPolicy', '--', 'src', 'tools'], { cwd: APP, encoding: 'utf8' }); expect(r.status).toBeLessThanOrEqual(1);
    expect(r.stdout.split('\n').filter(Boolean).filter((f) => f !== 'src/domain/enterprise/editionPolicy.ts')).toEqual([]);
    const m = readFileSync(join(APP, 'manifest.yml'), 'utf8'); expect(m).not.toMatch(/editionsEnabled/); expect(m).not.toMatch(/^\s*licensing:/m);
    expect(m.match(/^\s+- (read|write|delete|manage|storage)[:\w-]*$/gm)?.map((s) => s.trim()).sort()).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
});
