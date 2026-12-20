/**
 * S0 runtime binding (NON-PRODUCTION). The probe runs only when the TRUSTED Forge runtime context (getAppContext(), server-side, not caller supplied) matches the generated build configuration and the owner's authorised installation:
 *   application id        == the id the build was generated for (staged by the builder; production and shipped ids are refused at build time),
 *   environment           DEVELOPMENT or STAGING, equal to the environment the build was generated for (PRODUCTION or anything else refuses),
 *   installation id       == deployment variable FT_S0_INSTALLATION (set by the owner after installing; absent = refuse),
 *   synthetic context     == FT_S0_SYNTHETIC_SITE=CONFIRMED and FT_S0_PROBE=ON.
 * Fail closed on a missing or unreadable context. Nothing here is returned except the build label, the environment type, the app version and a short site digest (never an installation, app or cloud id).
 */
import { createHash } from 'node:crypto';
export interface S0BuildConfig { readonly schema: string; readonly label: string; readonly variant: string; readonly environment: string; readonly appId: string; readonly implSha256: string; readonly scopesSha256: string }
export interface S0RuntimeContext { readonly appId?: unknown; readonly environmentType?: unknown; readonly installationId?: unknown; readonly cloudId?: unknown; readonly appVersion?: unknown }
export type S0BindRefusal = 'S0_NOT_ENABLED' | 'S0_BUILD_CONFIG_MISSING' | 'S0_CONTEXT_UNAVAILABLE' | 'S0_ENVIRONMENT_NOT_ALLOWED' | 'S0_APP_MISMATCH' | 'S0_INSTALLATION_NOT_AUTHORISED';
export interface S0Binding { readonly label: 'baseline' | 'expanded'; readonly environmentType: 'DEVELOPMENT' | 'STAGING'; readonly appVersion: string | null; readonly implSha256: string; readonly scopesSha256: string; readonly siteDigest: string | null }
export const S0_FLAGS = Object.freeze({ enabled: 'FT_S0_PROBE', synthetic: 'FT_S0_SYNTHETIC_SITE', installation: 'FT_S0_INSTALLATION', subjects: 'FT_S0_SUBJECTS' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/; const HEX64 = /^[0-9a-f]{64}$/;
export const s0Enabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[S0_FLAGS.enabled] === 'ON' && env[S0_FLAGS.synthetic] === 'CONFIRMED';
export const digest = (s: string, n = 12): string => createHash('sha256').update(s).digest('hex').slice(0, n);
export function bindS0(a: { build: S0BuildConfig; context: () => S0RuntimeContext; env: Readonly<Record<string, string | undefined>> }): { ok: true; binding: S0Binding } | { ok: false; code: S0BindRefusal } {
  if (!s0Enabled(a.env)) return { ok: false, code: 'S0_NOT_ENABLED' };
  const b = a.build;
  if (!b || b.schema !== 'ft.s0-build/1' || (b.label !== 'baseline' && b.label !== 'expanded') || (b.environment !== 'development' && b.environment !== 'staging') || !UUID.test(b.appId) || !HEX64.test(b.implSha256) || !HEX64.test(b.scopesSha256)) return { ok: false, code: 'S0_BUILD_CONFIG_MISSING' };
  let c: S0RuntimeContext; try { c = a.context(); } catch { return { ok: false, code: 'S0_CONTEXT_UNAVAILABLE' }; }
  if (!c || typeof c.environmentType !== 'string' || typeof c.appId !== 'string' || typeof c.installationId !== 'string') return { ok: false, code: 'S0_CONTEXT_UNAVAILABLE' };
  if ((c.environmentType !== 'DEVELOPMENT' && c.environmentType !== 'STAGING') || c.environmentType !== b.environment.toUpperCase()) return { ok: false, code: 'S0_ENVIRONMENT_NOT_ALLOWED' };
  if (c.appId !== b.appId) return { ok: false, code: 'S0_APP_MISMATCH' };
  const authorised = a.env[S0_FLAGS.installation]; if (typeof authorised !== 'string' || !UUID.test(authorised) || authorised !== c.installationId) return { ok: false, code: 'S0_INSTALLATION_NOT_AUTHORISED' };
  return { ok: true, binding: { label: b.label, environmentType: c.environmentType, appVersion: typeof c.appVersion === 'string' ? c.appVersion.slice(0, 20) : null, implSha256: b.implSha256, scopesSha256: b.scopesSha256, siteDigest: typeof c.cloudId === 'string' && c.cloudId ? digest(`ft-s0-site:${c.cloudId}`) : null } };
}
/** Fixture subject aliases -> account ids, from the owner's deployment variable (alias=accountId pairs, comma separated). Ids are held in memory for one invocation; never returned, stored or logged. */
export function parseSubjects(env: Readonly<Record<string, string | undefined>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {}; const raw = env[S0_FLAGS.subjects]; if (!raw) return out;
  for (const part of raw.split(',')) { const [alias, id] = part.split('=').map((x) => x.trim()); if (alias && id && /^(admin2|ordinary|contractor|u[1-6])$/.test(alias) && /^[0-9A-Za-z:_-]{10,128}$/.test(id)) out[alias] = id; }
  return Object.freeze(out);
}
/** Forge binding of getAppContext() (server-side, current invocation). Throws when no runtime is bound (the caller converts that to S0_CONTEXT_UNAVAILABLE). */
export function forgeS0Context(): S0RuntimeContext {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const c = (require('@forge/api') as { getAppContext: () => { appAri?: { appId?: string }; environmentType?: string; installationAri?: { installationId?: string }; appVersion?: string; installation?: { contexts?: { cloudId?: string }[] } } }).getAppContext();
  return { appId: c.appAri?.appId, environmentType: c.environmentType, installationId: c.installationAri?.installationId, appVersion: c.appVersion, cloudId: c.installation?.contexts?.[0]?.cloudId };
}
