/**
 * Forge binding of the licence fallback (NON-PRODUCTION build only; reached only when LICENCE_FALLBACK_BUILD.enabled). The ONLY place that touches `@forge/api` for the License API.
 * SDK fact (installed @forge/api 8.5.1, verified by reading out/api/fetch.js and out/safeUrl.js, 2026-12-08): `asApp().requestAtlassian` is typed `RequestProductMethod =
 * (url: Route, init?) => Promise<Response>` and REJECTS a plain string ("You must create your route using the 'route' export"), so the path is built with the `route` template tag.
 * The call is made as the app (no user), exactly one fixed path, GET only.
 */
import api from '@forge/api';
import { LICENCE_PATH, type RequestAtlassianFn } from './licenseApiAdapter';
import type { AppContextLicenceView } from './licenceEvidence';

// route() is exported from @forge/api but its TS definitions lag (same pattern as collectionForge.ts)
// getAppContext likewise (R77): exported by @forge/api 8.5.1, the repository's TS resolution lags
const { route, getAppContext } = require('@forge/api') as { route: (t: TemplateStringsArray, ...p: unknown[]) => unknown; getAppContext: () => unknown };
export const LICENCE_ROUTE = route`/forge/app/v1/license`;
export const forgeRequestAtlassian: RequestAtlassianFn = async (path, init) => {
  if (path !== LICENCE_PATH || init.method !== 'GET') throw new Error('LICENCE_CALL_NOT_ALLOWED');
  return (api as unknown as { asApp(): { requestAtlassian(r: unknown, i: unknown): Promise<never> } }).asApp().requestAtlassian(LICENCE_ROUTE, { method: 'GET', headers: init.headers });
};

/**
 * R77: the `getAppContext()` licence source, precedence (2). Reads two server-side values of the CURRENT invocation (`license`, `environmentType`) and nothing else; throws when no Forge runtime is bound
 * (callers treat a throw as a typed retrieval failure, never as permission). Official semantics (app-context-api page, fetched 2026-12-11): `license` is "only present for paid apps in the production environment".
 */
export const forgeAppContextView = (): AppContextLicenceView => {
  const c = getAppContext() as { license?: unknown; environmentType?: unknown };
  return { license: c.license, environmentType: c.environmentType };
};
