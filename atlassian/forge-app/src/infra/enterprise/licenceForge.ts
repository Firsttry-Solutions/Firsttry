/**
 * Forge binding of the licence fallback (NON-PRODUCTION build only; reached only when LICENCE_FALLBACK_BUILD.enabled). The ONLY place that touches `@forge/api` for the License API.
 * SDK fact (installed @forge/api 8.5.1, verified by reading out/api/fetch.js and out/safeUrl.js, 2026-12-08): `asApp().requestAtlassian` is typed `RequestProductMethod =
 * (url: Route, init?) => Promise<Response>` and REJECTS a plain string ("You must create your route using the 'route' export"), so the path is built with the `route` template tag.
 * The call is made as the app (no user), exactly one fixed path, GET only.
 */
import api from '@forge/api';
import { LICENCE_PATH, type RequestAtlassianFn } from './licenseApiAdapter';

// route() is exported from @forge/api but its TS definitions lag (same pattern as collectionForge.ts)
const { route } = require('@forge/api') as { route: (t: TemplateStringsArray, ...p: unknown[]) => unknown };
export const LICENCE_ROUTE = route`/forge/app/v1/license`;
export const forgeRequestAtlassian: RequestAtlassianFn = async (path, init) => {
  if (path !== LICENCE_PATH || init.method !== 'GET') throw new Error('LICENCE_CALL_NOT_ALLOWED');
  return (api as unknown as { asApp(): { requestAtlassian(r: unknown, i: unknown): Promise<never> } }).asApp().requestAtlassian(LICENCE_ROUTE, { method: 'GET', headers: init.headers });
};
