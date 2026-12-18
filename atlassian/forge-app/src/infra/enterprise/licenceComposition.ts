/**
 * R76 controlled integration: the ONE place where the licence fallback is attached to the collection/pump path. `withLicenceFallback(ports, context, build, deps)`:
 *   - build.enabled !== true (every production build, see licenceBuildConfig.ts): returns `ports` UNCHANGED, constructs no adapter, calls nothing.
 *   - build.enabled === true (licensing-enabled build only): precedence (1) context.license, (2) getAppContext().license (R77), (3) cache with explicit TTL, (4) License API. When `context.license` is absent, resolves the licence through createLicenseApiAdapter (reservation + shared cooldown + cache)
 *     and the pure reconciliation rules (licenceFallback.ts), and returns the ports with `licenseRaw` and `licenceFreshness` set. A present context licence always wins and no request is made.
 * Nothing here can produce an active licence by configuration: the licence value is only ever what Atlassian returned (or the context carried), and anything else is UNKNOWN.
 */
import type { CollectionPorts } from './collectionRuntime';
import { obtainLicenceEvidence } from './licenceEvidence';
import type { RefreshCoordinator, RequestAtlassianFn } from './licenseApiAdapter';
import type { AppContextLicenceView } from './licenceEvidence';

export interface LicenceFallbackDeps { readonly requestAtlassian: RequestAtlassianFn; readonly coordinator?: RefreshCoordinator; readonly appContext?: () => AppContextLicenceView; readonly testSource?: () => unknown }

/** R76f: attaches the licence EVIDENCE (value + freshness + provenance) to the ports of a scheduled or queue invocation. Used by BOTH `enterprise/scheduled.ts` and `enterprise/consumer.ts`. */
export async function withLicenceFallback(ports: CollectionPorts, context: unknown, build: { readonly enabled: boolean }, deps: () => LicenceFallbackDeps): Promise<CollectionPorts> {
  if (build.enabled !== true) return ports;   // the evidence is then derived from `licenseRaw` by `portsLicenceEvidence` (present = platform context, absent = MISSING)
  const contextLicense = (context !== null && typeof context === 'object' ? (context as { license?: unknown }).license : undefined) ?? ports.licenseRaw;
  const d = deps();
  const ev = await obtainLicenceEvidence(contextLicense, 'ASYNC', { build, clock: ports.clock, kv: () => ports.kv, requestAtlassian: d.requestAtlassian, ...(d.coordinator ? { coordinator: d.coordinator } : {}), ...(d.appContext ? { appContext: d.appContext } : {}), ...(d.testSource ? { testSource: d.testSource } : {}) });
  return { ...ports, licenseRaw: ev.raw, licenceEvidence: ev, licenceAnomalies: ev.anomalies };
}
