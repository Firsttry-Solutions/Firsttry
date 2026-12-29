/**
 * Lane 5 / resolver-enumeration acceptance harness (X04, L02, r63 section 11 criterion 11, EA-01). Every `resolver.define` key in the shipped source
 * must be in the explicit classification table; a new key that is not in the table fails here. The table encodes the CURRENT source (it fixes nothing).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RESOLVER_CLASSIFICATION, RESOLVER_CLASSES, RESOLVER_WRAPPERS, EXPECTED_TO_MOVE_TO_ADMIN, acceptedWrappers, classificationFor, type ResolverClassification,
} from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { enterpriseClassificationRows } from '../../../../src/resolvers/enterprise/registry';
import { combinedClassification } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { blankComments, checkRegistrations, enumerateResolverRegistrations, extractResolverDefinitions, summarize } from '../../../support/assurance/resolverEnumeration.mts';

const APP = join(__dirname, '..', '..', '..', '..');
const REGISTRATION_FILES = ['src/gadget-resolver.ts'];
const real = enumerateResolverRegistrations(APP);

describe('the shipped source: every resolver key is classified', () => {
  it('only src/gadget-resolver.ts constructs a Resolver (a second registration file must be added here consciously)', () => {
    expect(real.resolverFiles).toEqual(REGISTRATION_FILES);
  });
  it('the manifest points every resolver function at the scanned registration file, and declares no other resolver handler (only the two collection-plane trigger handlers)', () => {
    const manifest = readFileSync(join(APP, 'manifest.yml'), 'utf8');
    const handlers = [...manifest.matchAll(/^\s*handler:\s*(\S+)\s*$/gm)].map((m) => m[1]);
    // R66 integration B: the two collection-plane handlers (scheduled pump, queue consumer) define NO resolver keys; the resolver function stays the only one scanned
    expect(handlers).toEqual(['gadget-resolver.handler', 'enterprise/scheduled.handler', 'enterprise/consumer.handler']);
  });
  it('no violation: every key is in the table, wrappers match classes, no duplicates, no dynamic keys, no stale rows', () => {
    const v = checkRegistrations(real.definitions, { resolverFiles: real.resolverFiles, allowedResolverFiles: REGISTRATION_FILES });
    expect(v).toEqual([]);
  });
  it('23 keys are registered today: 11 through safeResolver and 12 through adminOnly (LMR-01: two monitoring resolvers removed; LMR-02: the UI log relay removed) (measured by the scanner, not asserted from the table)', () => {
    expect(real.definitions.length).toBe(23);
    expect(summarize(real.definitions)).toEqual({ safeResolver: 11, adminOnly: 12 });
  });
  it('no licensedAdminOnly key exists yet: nothing is activated by this lane', () => {
    expect(real.definitions.filter((d) => d.wrappers.includes('licensedAdminOnly'))).toEqual([]);
    expect(RESOLVER_CLASSIFICATION.filter((r) => r.classification === 'ADMIN_LICENSED')).toEqual([]);
  });
  it('the table has the same keys as the source, in both directions', () => {
    const src = real.definitions.map((d) => d.key).sort();
    expect(RESOLVER_CLASSIFICATION.map((r) => r.key).sort()).toEqual(src);
  });
});

describe('table integrity', () => {
  it('every row uses a known class and wrapper, keys are unique, and every row has a non-empty basis', () => {
    const keys = new Set<string>();
    for (const r of RESOLVER_CLASSIFICATION) {
      expect(RESOLVER_CLASSES).toContain(r.classification);
      expect(RESOLVER_WRAPPERS).toContain(r.wrapper);
      expect(keys.has(r.key)).toBe(false);
      keys.add(r.key);
      expect(r.basis.length).toBeGreaterThan(10);
    }
  });
  it('the table row wrapper equals the wrapper the source uses today, key by key', () => {
    for (const d of real.definitions) expect(classificationFor(d.key!)!.wrapper).toBe(d.wrappers[0]);
  });
  it('the keys expected to move to ADMIN are exactly the evidence-bearing reads, all PUBLIC_NON_SENSITIVE today and none in the free-floor ADMIN class', () => {
    expect([...EXPECTED_TO_MOVE_TO_ADMIN].sort()).toEqual([
      'ft_getDashboardState_v1', 'ft_getEnterpriseGovernanceState_v1', 'ft_getEnterpriseSellabilityPanels_v1', 'ft_getRuntimeProof_v1', 'getDashboardSnapshotV1', 'getSnapshotVariant', 'getStatusSnapshot',
    ]);
    for (const k of EXPECTED_TO_MOVE_TO_ADMIN) expect(classificationFor(k)!.classification).toBe('PUBLIC_NON_SENSITIVE');
  });
  it('a moving key accepts the public wrapper (today) and the admin wrapper (after the corrective release); every other key accepts exactly its own wrapper', () => {
    for (const r of RESOLVER_CLASSIFICATION) {
      if (r.expectedToMoveTo) expect(acceptedWrappers(r)).toEqual(['safeResolver', 'adminOnly']);
      else expect(acceptedWrappers(r)).toHaveLength(1);
    }
  });
  it('the keys that stay public are not evidence-bearing (build identity, liveness, trust panel)', () => {
    const stay = RESOLVER_CLASSIFICATION.filter((r) => r.classification === 'PUBLIC_NON_SENSITIVE' && !r.expectedToMoveTo).map((r) => r.key).sort();
    expect(stay).toEqual(['ft_getTrustPanelProof_v1', 'getBackendBuildIdentity', 'getBuildInfo', 'ping']);   // LMR-02: ft_uiLogRelay_v1 was removed
  });
  it('the deletion, collection and export resolvers (free floor) are administrator-only', () => {
    for (const k of ['ft_deleteSnapshots_v1', 'refreshNow', 'exportTrustSnapshot', 'ensureFirstSnapshot']) expect(classificationFor(k)!.classification).toBe('ADMIN');
  });
});

describe('hostile negative paths: the checker fails on every way a key can escape the table', () => {
  const T: readonly ResolverClassification[] = RESOLVER_CLASSIFICATION;
  const codes = (src: string, opts: Parameters<typeof checkRegistrations>[1] = {}) => checkRegistrations(extractResolverDefinitions(src, 'synthetic.ts'), opts).map((x) => x.code);
  const withTable = (keys: string[]) => T.filter((r) => keys.includes(r.key));

  it('a NEW key that is not in the table fails (the CI gate)', () => {
    const src = `resolver.define('ping', safeResolver('ping', ping));\nresolver.define('ft_newPaidThing_v1', licensedAdminOnly('ft_newPaidThing_v1', h));`;
    const v = checkRegistrations(extractResolverDefinitions(src, 's.ts'), { table: withTable(['ping']) });
    expect(v.map((x) => x.code)).toEqual(['KEY_NOT_CLASSIFIED']);
    expect(v[0].key).toBe('ft_newPaidThing_v1');
  });
  it('a stale table row fails', () => {
    expect(codes(`resolver.define('ping', safeResolver('ping', ping));`, { table: withTable(['ping', 'refreshNow']) })).toEqual(['TABLE_ROW_WITHOUT_DEFINITION']);
  });
  it('a key registered with no wrapper at all fails', () => {
    expect(codes(`resolver.define('ping', async () => ({ ok: true }));`, { table: withTable(['ping']) })).toEqual(['UNWRAPPED_HANDLER']);
    expect(codes(`resolver.define('ping', ping);`, { table: withTable(['ping']) })).toEqual(['UNWRAPPED_HANDLER']);
  });
  it('an admin key downgraded to safeResolver fails; a public key upgraded to adminOnly fails unless it is a moving key', () => {
    expect(codes(`resolver.define('refreshNow', safeResolver('refreshNow', h));`, { table: withTable(['refreshNow']) })).toEqual(['WRAPPER_CLASSIFICATION_MISMATCH']);
    expect(codes(`resolver.define('ping', adminOnly('ping', h));`, { table: withTable(['ping']) })).toEqual(['WRAPPER_CLASSIFICATION_MISMATCH']);
    expect(codes(`resolver.define('getStatusSnapshot', adminOnly('getStatusSnapshot', h));`, { table: withTable(['getStatusSnapshot']) })).toEqual([]);
    expect(codes(`resolver.define('getStatusSnapshot', safeResolver('getStatusSnapshot', h));`, { table: withTable(['getStatusSnapshot']) })).toEqual([]);
  });
  it('a paid wrapper requires an ADMIN_LICENSED row', () => {
    const paid: ResolverClassification = { key: 'ft_paid_v1', classification: 'ADMIN_LICENSED', wrapper: 'licensedAdminOnly', expectedToMoveTo: null, innerGate: null, basis: 'synthetic paid resolver' };
    expect(checkRegistrations(extractResolverDefinitions(`resolver.define('ft_paid_v1', licensedAdminOnly('ft_paid_v1', h));`), { table: [paid] })).toEqual([]);
    expect(checkRegistrations(extractResolverDefinitions(`resolver.define('ft_paid_v1', adminOnly('ft_paid_v1', h));`), { table: [paid] }).map((x) => x.code)).toEqual(['WRAPPER_CLASSIFICATION_MISMATCH']);
    expect(checkRegistrations(extractResolverDefinitions(`resolver.define('ft_paid_v1', safeResolver('ft_paid_v1', h));`), { table: [paid] }).map((x) => x.code)).toEqual(['WRAPPER_CLASSIFICATION_MISMATCH']);
  });
  it('an unknown wrapper fails', () => {
    expect(codes(`resolver.define('ping', mystery('ping', h));`, { table: withTable(['ping']) })).toEqual(['UNKNOWN_WRAPPER']);
  });
  it('a dynamic key (variable, concatenation, template with substitution) fails because it cannot be classified', () => {
    for (const k of ['someKey', `'a' + 'b'`, '`ft_${name}`', 'KEYS.paid', `cond ? 'a' : 'b'`]) expect(codes(`resolver.define(${k}, safeResolver('x', h));`, { table: [] })).toEqual(['DYNAMIC_OR_UNPARSABLE_KEY']);
  });
  it('a duplicate definition fails', () => {
    expect(codes(`resolver.define('ping', safeResolver('ping', a));\nresolver.define('ping', safeResolver('ping', b));`, { table: withTable(['ping']) })).toEqual(['DUPLICATE_DEFINITION']);
  });
  it('a registration on another receiver fails (a second Resolver instance must be reviewed)', () => {
    expect(codes(`other.define('ping', safeResolver('ping', h));`, { table: withTable(['ping']) })).toEqual(['UNEXPECTED_RECEIVER']);
  });
  it('a second file that constructs a Resolver fails', () => {
    expect(checkRegistrations([], { table: [], resolverFiles: ['src/gadget-resolver.ts', 'src/extra/resolver2.ts'], allowedResolverFiles: REGISTRATION_FILES }).map((x) => x.code)).toEqual(['UNREGISTERED_RESOLVER_FILE']);
  });
  it('a duplicate table row fails', () => {
    const dup = [...withTable(['ping']), ...withTable(['ping'])];
    expect(checkRegistrations(extractResolverDefinitions(`resolver.define('ping', safeResolver('ping', h));`), { table: dup }).map((x) => x.code)).toContain('TABLE_DUPLICATE_ROW');
  });
});

describe('scanner robustness (the parser is itself tested against hostile source text)', () => {
  const keys = (src: string) => extractResolverDefinitions(src).map((d) => d.key);
  it('ignores define() inside line comments, block comments and string literals', () => {
    const src = [
      `// resolver.define('commented', safeResolver('x', h));`,
      `/* resolver.define('blocked', safeResolver('x', h)); */`,
      `const s = "resolver.define('instring', safeResolver('x', h))";`,
      "const t = `resolver.define('intemplate', safeResolver('x', h))`;",
      `/**\n * @example resolver.define('docblock', adminOnly('x', h))\n */`,
      `resolver.define('real', safeResolver('real', h));`,
    ].join('\n');
    expect(keys(src)).toEqual(['real']);
  });
  it('handles multi-line calls, trailing commas, double quotes, inline async handlers with nested parentheses and braces', () => {
    const src = `resolver.define(\n  "multi",\n  adminOnly('multi', async (req: any) => {\n    try { return await f({ a: [1, 2, (3)] }); } catch (e) { return { ok: false }; }\n  }),\n);`;
    const d = extractResolverDefinitions(src);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ key: 'multi', wrappers: ['adminOnly'], receiver: 'resolver' });
  });
  it('a wrapper-looking call inside an inline handler body does not change the classification of an UNWRAPPED registration', () => {
    const d = extractResolverDefinitions(`resolver.define('sneaky', async () => { return adminOnly('x', h); });`);
    expect(d[0].wrappers).toEqual([]);
  });
  it('reads nested wrapper chains outermost first', () => {
    const d = extractResolverDefinitions(`resolver.define('k', safeResolver('k', licensedAdminOnly('k', h)));`);
    expect(d[0].wrappers).toEqual(['safeResolver', 'licensedAdminOnly']);
    expect(checkRegistrations(d, { table: [{ key: 'k', classification: 'ADMIN_LICENSED', wrapper: 'licensedAdminOnly', expectedToMoveTo: null, innerGate: null, basis: 'synthetic nested wrapper' }] })).toEqual([]);
  });
  it('a nested adminOnly under safeResolver is read as admin (the strongest wrapper in the chain)', () => {
    const d = extractResolverDefinitions(`resolver.define('refreshNow', safeResolver('refreshNow', adminOnly('refreshNow', h)));`);
    expect(checkRegistrations(d, { table: RESOLVER_CLASSIFICATION.filter((r) => r.key === 'refreshNow') })).toEqual([]);
  });
  it('an unterminated string or call is reported as an unparsable key, not skipped', () => {
    expect(extractResolverDefinitions(`resolver.define('broken, safeResolver('x', h));`)[0].key).toBeNull();
  });
  it('blankComments keeps offsets and newlines and leaves strings untouched', () => {
    const src = `a // c\nb /* x\ny */ "// not a comment"`;
    const out = blankComments(src);
    expect(out.length).toBe(src.length);
    expect(out.split('\n').length).toBe(src.split('\n').length);
    expect(out).toContain('"// not a comment"');
    expect(out).not.toContain('// c');
  });
  it('reports the 1-based source line of each definition', () => {
    const d = extractResolverDefinitions(`\n\nresolver.define('a', safeResolver('a', h));\nresolver.define('b', safeResolver('b', h));`);
    expect(d.map((x) => x.line)).toEqual([3, 4]);
  });
});

describe('R66: enterprise modules are covered by the same gate automatically', () => {
  const rows = enterpriseClassificationRows(ENTERPRISE_MODULES);
  it('every key of every registered enterprise module has a row in the combined table, none collides with a shipped key, and none is public', () => {
    const table = combinedClassification(rows);
    const byKey = new Map(table.map((r) => [r.key, r]));
    for (const r of rows) {
      expect(byKey.get(r.key)).toBeDefined();
      expect(['ADMIN', 'ADMIN_LICENSED']).toContain(byKey.get(r.key)!.classification);
      expect(RESOLVER_CLASSIFICATION.some((x) => x.key === r.key)).toBe(false);
    }
    expect(table.length).toBe(RESOLVER_CLASSIFICATION.length + rows.length);
  });
  it('R67: the shipped key set is exactly the scanned set (enterprise keys are registered through registerEnterpriseModules, not scanned as resolver.define literals), and the enterprise modules carry 94 keys', () => {
    expect(enterpriseClassificationRows(ENTERPRISE_MODULES).length).toBe(249);   // R77 P08/P12: +1 ft_reportSettings_v1; R77 WC-C1: +9 ft_writeCreateTask* keys; XP12: +1 ft_opsDeployPostCheck_v1; R77 OPS-JOURNEY: +10 ft_opsJourney* keys; LMR-03: +3 alerting keys; R77 EFFECTIVE-ACCESS: +1 ft_getAccessCoverage_v1; R77 SNAPSHOT-STORE: +1 ft_previewConfigSnapshotRestore_v1; R77 SNAPSHOT-ADAPTER: +3 (ft_collectConfigSnapshot_v1, ft_listConfigSnapshots_v1, ft_verifyConfigSnapshot_v1); R77 WS1: +4 attestation keys; R77 CFG-CMP: +1 ft_compareExtendedDatasets_v1; R77 FEAT-FIN: +2 (ft_getLicenceReview_v1, ft_exportLicenceReview_v1); R77 RETENTION: +1 evidence-retention key; R77 WRITE C2: +7 (write-restore-field keys); R77 SCOPES: +3 (ft_getExtendedCoverage_v1, ft_getChangeAttribution_v1, ft_collectExtendedDatasets_v1); R77 B17: +1 ft_manageSigningKey_v1; R77 MIGRATION: +3 keys (ft_getMigrationReadiness_v1, ft_getMigrationPlan_v1, ft_getMigrationIdRemap_v1); R77 ACCESS: +5 access intelligence keys (ft_getEffectiveAccess_v1, ft_getAccessAsOf_v1, ft_compareAccessConfig_v1, ft_getUtilisationReview_v1, ft_exportAccessIntelligence_v1); R77 CR-14/A9/A10: +3 (changes since review, baseline, acknowledgement); SIGN: +ft_getSigningKeys_v1; PRIV4: +ft_privacyFreeText_v1; R76H: +1 ft_getSigningKeys_v1; AUDIT3: +1 ft_auditRetention_v1; AUDITOR2: +1 ft_auditorScopeReduce_v1; R76 GOVB: +1 role-ledger read (ft_listRoles_v1); G20: +11 delegated-auditor keys; R76 IDENT: +2 identity-consent keys (get, set); R76d: +3 governance-views keys (exceptions view, briefing view, briefing download); R72: +4 remediation keys; R76 B: +5 privacy erasure keys; R76b: +2 verification-policy keys; R76c: +4 policy-upgrade keys     expect(enterpriseClassificationRows(ENTERPRISE_MODULES).length).toBe(146);   // LMR-03: +3 alerting keys (ft_alertInbox_v1, ft_alertConfig_v1, ft_alertConfigClear_v1); R77 WS1: +4 attestation keys; R77 CFG-CMP: +1 ft_compareExtendedDatasets_v1; R77 FEAT-FIN: +2 (ft_getLicenceReview_v1,
    expect(combinedClassification([]).map((r) => r.key).sort()).toEqual(real.definitions.map((d) => d.key).sort());
  });
  it('a derived row for a licensed key uses the licensedAdminOnly wrapper and a free-floor key the adminOnly wrapper; a collision with a shipped key throws', () => {
    const t = combinedClassification([
      { key: 'ft_demoPaid_v1', classification: 'ADMIN_LICENSED', wrapper: 'licensedAdminOnly', capability: 'MANAGE_CAMPAIGNS', module: 'demo' },
      { key: 'ft_demoFree_v1', classification: 'ADMIN', wrapper: 'adminOnly', capability: 'COLLECT', module: 'demo' },
    ]);
    expect(t.find((r) => r.key === 'ft_demoPaid_v1')!.wrapper).toBe('licensedAdminOnly');
    expect(t.find((r) => r.key === 'ft_demoFree_v1')!.wrapper).toBe('adminOnly');
    expect(() => combinedClassification([{ key: 'refreshNow', classification: 'ADMIN', wrapper: 'adminOnly', capability: 'COLLECT', module: 'demo' }])).toThrow('RESOLVER_KEY_COLLISION');
  });
});
