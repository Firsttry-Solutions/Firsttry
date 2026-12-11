/**
 * R66: the shipped resolver bundle behaves exactly as before the registry block was added. The real src/gadget-resolver.ts is imported with a recording Resolver
 * double; the defined keys must be exactly the 26 shipped keys (Lane 5 table), in the same wrappers, with nothing enterprise defined.
 */
import { describe, it, expect, vi } from 'vitest';
import { RESOLVER_CLASSIFICATION } from '../../../../src/domain/enterprise/assurance/resolverClassification';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { enterpriseClassificationRows } from '../../../../src/resolvers/enterprise/registry';

const defined: string[] = [];
vi.mock('@forge/resolver', () => { class R { d: Record<string, unknown> = {}; define(k: string, f: unknown) { defined.push(k); this.d[k] = f; return this; } getDefinitions() { return () => undefined; } } return { default: R }; });

describe('gadget-resolver.ts with the registered enterprise modules (R67)', () => {
  it('defines every shipped key unchanged plus exactly the enterprise keys of the registered modules, once each', async () => {
    await import('../../../../src/gadget-resolver');
    const enterprise = enterpriseClassificationRows(ENTERPRISE_MODULES).map((r) => r.key);
    expect([...defined].sort()).toEqual([...RESOLVER_CLASSIFICATION.map((r) => r.key), ...enterprise].sort());
    expect(enterprise.length).toBe(169);   // R77 recert data source: +3 (ft_recert* keys: observe, decide, status; observe/status are reads of stored evidence);  R77 OPS-JOURNEY 2: +8 (4 ft_opsBulk* keys, 4 ft_opsInbox* keys; the inbox list works in the shipped build, the bulk keys need the unwired execution adapter); R77 OPS-JOURNEY: +10 (ft_opsJourney* keys; default OFF, answer ENTERPRISE_ADAPTER_NOT_WIRED in the shipped shell); R77 EFFECTIVE-ACCESS: +1 ft_getAccessCoverage_v1; R77 SNAPSHOT-STORE: +1 ft_previewConfigSnapshotRestore_v1; R77 SNAPSHOT-ADAPTER: +3 (ft_collectConfigSnapshot_v1, ft_listConfigSnapshots_v1, ft_verifyConfigSnapshot_v1); R77 WS1: +4 attestation keys; R77 CFG-CMP: +1 ft_compareExtendedDatasets_v1; R77 FEAT-FIN: +2 (ft_getLicenceReview_v1, ft_exportLicenceReview_v1); R77 RETENTION: +1 evidence-retention key; R77 WRITE C2: +7 (write-restore-field keys); R77 SCOPES: +3 (ft_getExtendedCoverage_v1, ft_getChangeAttribution_v1, ft_collectExtendedDatasets_v1); R77 B17: +1 ft_manageSigningKey_v1; R77 MIGRATION: +3 keys (ft_getMigrationReadiness_v1, ft_getMigrationPlan_v1, ft_getMigrationIdRemap_v1); R77 ACCESS: +5 access intelligence keys (ft_getEffectiveAccess_v1, ft_getAccessAsOf_v1, ft_compareAccessConfig_v1, ft_getUtilisationReview_v1, ft_exportAccessIntelligence_v1); R77 CR-14/A9/A10: +3; SIGN: +ft_getSigningKeys_v1; PRIV4: +ft_privacyFreeText_v1; R76H: +1 ft_getSigningKeys_v1; AUDIT3: +1 ft_auditRetention_v1; AUDITOR2: +1 ft_auditorScopeReduce_v1; R76 GOVB: +1 role-ledger read (ft_listRoles_v1); G20: +11 delegated-auditor keys; R76 IDENT: +2 identity-consent keys (get, set); R76d: +3 governance-views keys (exceptions view, briefing view, briefing download); R72: +4 remediation keys; R76 B: +5 privacy erasure keys; R76b: +2 verification-policy keys; R76c: +4 policy-upgrade keys
    expect(new Set(defined).size).toBe(defined.length);
  });
});
