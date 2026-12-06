/**
 * Test support (runtime builder F): a DEMO enterprise module that covers every classification shape the registry supports (free floor, paid, paid-by-feature,
 * person-attributed write, separation hook). It stands in for the lane modules (which live on other branches) so the registry, the authorisation runtime and the
 * free/paid rules are proven end to end through the REAL registration entrypoint. Handlers record their effects so "0 paid effects when unlicensed" is measurable.
 */
import type { EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';

export interface DemoEffects { calls: string[]; sawAuth: Array<{ key: string; hasContext: boolean; hasVerifier: boolean; persistable: boolean | null }> }
export const newEffects = (): DemoEffects => ({ calls: [], sawAuth: [] });

export function makeDemoModule(effects: DemoEffects, separation: 'DIFFERENT_ACTOR' | 'SAME_ACTOR' | 'UNKNOWN' | 'THROWS' = 'DIFFERENT_ACTOR'): EnterpriseResolverModule {
  const h = (key: string, write = false) => async (_request: unknown, call: Parameters<EnterpriseResolverModule['resolvers'][string]>[1]) => {
    effects.calls.push(key);
    effects.sawAuth.push({ key, hasContext: call.auth !== null, hasVerifier: call.verifier !== null, persistable: call.attribution ? call.attribution.persistable : null });
    if (write) await call.deps.kv.set(`ft:gov:v1:demo:${key}`, { written: true, by: call.attribution?.persistable ? call.attribution.storedActor.ref : null });
    return { ok: true, key };
  };
  const keys = [
    // free floor (never licence gated)
    'ft_demoCollectNow_v1', 'ft_demoCoverage_v1', 'ft_demoRecheck_v1', 'ft_demoExportV4_v1', 'ft_demoDelete_v1', 'ft_demoReadStored_v1', 'ft_demoExportStored_v1',
    // paid
    'ft_demoExportV5_v1', 'ft_demoCampaignRead_v1', 'ft_demoCampaignWrite_v1', 'ft_demoConfigure_v1', 'ft_demoApprove_v1', 'ft_demoAudit_v1', 'ft_demoDrift_v1',
  ];
  const resolvers: Record<string, ReturnType<typeof h>> = {};
  for (const k of keys) resolvers[k] = h(k, k === 'ft_demoCampaignWrite_v1' || k === 'ft_demoApprove_v1' || k === 'ft_demoDelete_v1' || k === 'ft_demoCollectNow_v1' || k === 'ft_demoConfigure_v1');
  return {
    name: 'demo',
    resolvers,
    classification: {
      ft_demoCollectNow_v1: { class: 'ADMIN', capability: 'COLLECT', feature: 'COLLECT_MANUAL', attribution: 'NONE' },
      ft_demoCoverage_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE', feature: 'COVERAGE_VIEW', attribution: 'NONE' },
      ft_demoRecheck_v1: { class: 'ADMIN', capability: 'COLLECT', feature: 'RECHECK_LIFECYCLE', attribution: 'NONE' },
      ft_demoExportV4_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE', feature: 'EXPORT_PACK_V4', attribution: 'NONE' },
      ft_demoDelete_v1: { class: 'ADMIN', capability: 'DELETE_EVIDENCE', feature: 'DELETE_STORED_EVIDENCE', attribution: 'NONE' },
      ft_demoReadStored_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE', feature: 'READ_STORED_EVIDENCE', attribution: 'NONE' },
      ft_demoExportStored_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE', feature: 'EXPORT_STORED_EVIDENCE', attribution: 'NONE' },
      ft_demoExportV5_v1: { class: 'ADMIN_LICENSED', capability: 'EXPORT_EVIDENCE', feature: 'EXPORT_PACK_V5', attribution: 'NONE' },
      ft_demoCampaignRead_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS', attribution: 'NONE' },
      ft_demoCampaignWrite_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_CAMPAIGNS', attribution: 'PERSON_ATTRIBUTED_WRITE' },
      ft_demoConfigure_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE', attribution: 'NONE' },
      ft_demoApprove_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE', attribution: 'PERSON_ATTRIBUTED_WRITE' },
      ft_demoAudit_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_AUDIT_HISTORY', attribution: 'NONE' },
      ft_demoDrift_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_EVIDENCE', feature: 'COMPARISON_DRIFT', attribution: 'NONE' },
    },
    separation: {
      ft_demoApprove_v1: () => { if (separation === 'THROWS') throw new Error('hook failed'); return separation; },
    },
  };
}
export const DEMO_FREE_KEYS = ['ft_demoCollectNow_v1', 'ft_demoCoverage_v1', 'ft_demoRecheck_v1', 'ft_demoExportV4_v1', 'ft_demoDelete_v1', 'ft_demoReadStored_v1', 'ft_demoExportStored_v1'] as const;
export const DEMO_PAID_KEYS = ['ft_demoExportV5_v1', 'ft_demoCampaignRead_v1', 'ft_demoCampaignWrite_v1', 'ft_demoConfigure_v1', 'ft_demoApprove_v1', 'ft_demoAudit_v1', 'ft_demoDrift_v1'] as const;
