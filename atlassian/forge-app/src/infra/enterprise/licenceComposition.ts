/**
 * R76 controlled integration: the ONE place where the licence fallback is attached to the collection/pump path. `withLicenceFallback(ports, context, build, deps)`:
 *   - build.enabled !== true (every production build, see licenceBuildConfig.ts): returns `ports` UNCHANGED, constructs no adapter, calls nothing.
 *   - build.enabled === true (non-production candidate only): when `context.license` is absent, resolves the licence through createLicenseApiAdapter (reservation + shared cooldown + cache)
 *     and the pure reconciliation rules (licenceFallback.ts), and returns the ports with `licenseRaw` and `licenceFreshness` set. A present context licence always wins and no request is made.
 * Nothing here can produce an active licence by configuration: the licence value is only ever what Atlassian returned (or the context carried), and anything else is UNKNOWN.
 */
import type { CollectionPorts } from './collectionRuntime';
import { resolveScheduledLicence } from '../../domain/enterprise/licenceFallback';
import { createLicenseApiAdapter, type RefreshCoordinator, type RequestAtlassianFn } from './licenseApiAdapter';
import { createLicenceCacheStore, createLicenceRefreshCoordinator } from './licenceCoordination';

export interface LicenceFallbackDeps { readonly requestAtlassian: RequestAtlassianFn; readonly coordinator?: RefreshCoordinator }

export async function withLicenceFallback(ports: CollectionPorts, context: unknown, build: { readonly enabled: boolean }, deps: () => LicenceFallbackDeps): Promise<CollectionPorts> {
  if (build.enabled !== true) return ports;
  const contextLicense = (context !== null && typeof context === 'object' ? (context as { license?: unknown }).license : undefined) ?? ports.licenseRaw;
  const d = deps();
  const port = createLicenseApiAdapter({ enabled: true, requestAtlassian: d.requestAtlassian, clock: ports.clock, cache: createLicenceCacheStore(ports.kv), coordinator: d.coordinator ?? createLicenceRefreshCoordinator() });
  const r = await resolveScheduledLicence(contextLicense, port);
  return { ...ports, licenseRaw: r.raw, licenceFreshness: r.freshness, licenceAnomalies: r.anomalies };
}
