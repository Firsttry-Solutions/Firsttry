/**
 * s0ScopeProbeModule (NON-PRODUCTION, S0 variants ONLY). One administrator key, ft_s0Probe_v1, registered ONLY by the variants' overlay patch of modules.ts; the shipped bundle contains neither this file nor the key.
 * Authorisation: class ADMIN / VIEW_EVIDENCE = the free floor (no licence gate), so an unlicensed development install can still be probed; the shared guard verifies a Jira administrator SERVER-SIDE before the handler runs.
 * Isolation (s0Context.bindS0): default OFF; needs FT_S0_PROBE=ON, FT_S0_SYNTHETIC_SITE=CONFIRMED, the generated build configuration, the trusted getAppContext() application id and environment (DEVELOPMENT/STAGING only) and the
 * installation id the owner authorised in FT_S0_INSTALLATION. Fail closed on any mismatch or a missing context; a refusal returns a code only (no id).
 * Build provenance: the baseline/expanded label comes from the GENERATED build configuration, never from the request.
 * No web trigger, no egress beyond the Jira product API, no schedule, no storage write, no account id/e-mail/error text/body in any result or log; membership sets exist in memory for one invocation only.
 * Request: { payload: { probeId, principal: 'app'|'user', params?, pageSize?, expected? } } (expected members are subject ALIASES; ids are numbers/strings of non-personal objects).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../../src/resolvers/enterprise/registry';
import { plan, runPlanned, type S0Ports, type S0Request, type S0Response } from './s0Engine';
import { completeAccess, expectDigestOf, semanticVerdict, S0_SUBJECT_ALIAS, type S0Expectation, type S0ExceptionClass } from './s0ProbePlan';
import { bindS0, forgeS0Context, parseSubjects, type S0BuildConfig, type S0RuntimeContext } from './s0Context';
import { S0_BUILD } from './s0Build.gen';
export { S0_FLAGS, s0Enabled } from './s0Context';
const KEYS = ['probeId', 'principal', 'params', 'pageSize', 'expected'];
const out = (call: EnterpriseCall, body: Record<string, unknown>) => ({ generatedAtUtc: new Date(call.deps.clock.nowMs()).toISOString(), ...body });
const bad = (call: EnterpriseCall, code: string) => out(call, { ok: false, code });
interface RawExpectation { accessible?: boolean; count?: number; granted?: Record<string, boolean>; projectGranted?: Record<string, boolean[]>; members?: string[]; ids?: (string | number)[] }
const isBool = (x: unknown): x is boolean => typeof x === 'boolean';
const expectationOf = (v: unknown): RawExpectation | undefined | 'INVALID' => {
  if (v === undefined) return undefined; if (v === null || typeof v !== 'object' || Array.isArray(v)) return 'INVALID';
  const e = v as Record<string, unknown>; if (Object.keys(e).some((k) => !['accessible', 'count', 'granted', 'projectGranted', 'members', 'ids'].includes(k))) return 'INVALID';
  if (e.accessible !== undefined && !isBool(e.accessible)) return 'INVALID'; if (e.count !== undefined && !(typeof e.count === 'number' && Number.isInteger(e.count) && e.count >= 0)) return 'INVALID';
  if (e.granted !== undefined) { const g = e.granted; if (g === null || typeof g !== 'object' || Array.isArray(g) || Object.values(g as object).some((x) => !isBool(x))) return 'INVALID'; }
  if (e.projectGranted !== undefined) { const g = e.projectGranted; if (g === null || typeof g !== 'object' || Array.isArray(g) || Object.values(g as object).some((x) => !Array.isArray(x) || x.length > 10 || x.some((y) => !isBool(y)))) return 'INVALID'; }
  if (e.members !== undefined && !(Array.isArray(e.members) && e.members.length <= 50 && e.members.every((m) => typeof m === 'string' && S0_SUBJECT_ALIAS.test(m) && m !== 'executing'))) return 'INVALID';
  if (e.ids !== undefined && !(Array.isArray(e.ids) && e.ids.length <= 200 && e.ids.every((i) => (typeof i === 'number' && Number.isSafeInteger(i)) || (typeof i === 'string' && /^[0-9A-Za-z:_-]{1,64}$/.test(i))))) return 'INVALID';
  return e as RawExpectation;
};
/** Classifies a thrown value ONLY by `instanceof` against the real @forge/api 8.x error classes (never by name, message or any property). */
export function forgeClassify(err: unknown): S0ExceptionClass {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const f = require('@forge/api') as Record<string, unknown>; const is = (n: string): boolean => typeof f[n] === 'function' && err instanceof (f[n] as new (...a: never[]) => unknown);
  if (is('NeedsAuthenticationError')) return 'AUTH_REQUIRED';
  if (is('ProxyRequestError')) return 'PLATFORM_REJECTED';
  if (is('NotAllowedError')) return 'NOT_ALLOWED';
  if (is('FetchError')) return 'FETCH_FAILED';
  return 'UNCLASSIFIED';
}
/** Forge transport: product API only, via @forge/api. Built lazily so importing the module has no side effect. */
export function forgeS0Ports(): S0Ports {
  return {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    classify: forgeClassify,
    transport: async (principal: 'app' | 'user', req: S0Request): Promise<S0Response> => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const forge = require('@forge/api') as { default?: unknown; assumeTrustedRoute: (r: string) => unknown };
      const api = (forge.default ?? forge) as { asApp: () => { requestJira: (r: unknown, o?: unknown) => Promise<{ status: number; text: () => Promise<string> }> }; asUser: () => { requestJira: (r: unknown, o?: unknown) => Promise<{ status: number; text: () => Promise<string> }> } };
      const client = principal === 'app' ? api.asApp() : api.asUser();
      // a thrown platform error propagates to the engine, which classifies it by class name only (classifyException); nothing is caught or rewritten here
      const res = await client.requestJira(forge.assumeTrustedRoute(req.path), { method: req.method, headers: { Accept: 'application/json', ...(req.body ? { 'Content-Type': 'application/json' } : {}) }, ...(req.body ? { body: req.body } : {}) });
      let json: unknown; let malformed = false;
      if (res.status >= 200 && res.status < 300) { try { json = JSON.parse(await res.text()); } catch { malformed = true; } }
      return { status: res.status, json, malformed };
    },
  };
}
export interface S0ModuleWiring { readonly ports: () => S0Ports; readonly build: () => S0BuildConfig; readonly context: () => S0RuntimeContext }
export function createS0Module(w: S0ModuleWiring): EnterpriseResolverModule {
  const handler: EnterpriseHandler = async (request, call) => {
    const env = call.deps.flagEnv ? call.deps.flagEnv() : {};
    const bound = bindS0({ build: w.build(), context: w.context, env }); if ('code' in bound) return bad(call, bound.code);
    const p = (request && typeof request === 'object' && (request as { payload?: unknown }).payload && typeof (request as { payload?: unknown }).payload === 'object' ? (request as { payload: Record<string, unknown> }).payload : {}) as Record<string, unknown>;
    if (Object.keys(p).some((k) => !KEYS.includes(k))) return bad(call, 'REQUEST_UNKNOWN_FIELD');
    const expected = expectationOf(p.expected); if (expected === 'INVALID') return bad(call, 'EXPECTATION_INVALID');
    const subjects = parseSubjects(env);
    const pl = plan({ probeId: p.probeId, principal: p.principal, build: bound.binding.label, params: p.params, pageSize: p.pageSize, subjects }); if ('refused' in pl) return bad(call, pl.refused);
    let expectedKeys: Set<string> | undefined;
    if (expected && (expected.members || expected.ids)) {
      expectedKeys = new Set<string>();
      for (const m of expected.members ?? []) { const id = subjects[m]; if (!id) return bad(call, 'SUBJECT_NOT_CONFIGURED'); expectedKeys.add(`a:${id}`); }
      for (const i of expected.ids ?? []) expectedKeys.add(`i:${i}`);
    }
    const exp: S0Expectation | undefined = expected ? { ...(expected.accessible !== undefined ? { accessible: expected.accessible } : {}), ...(expected.count !== undefined ? { count: expected.count } : {}), ...(expected.granted ? { granted: expected.granted } : {}), ...(expected.projectGranted ? { projectGranted: expected.projectGranted } : {}), ...(expected.members ? { members: expected.members } : {}), ...(expected.ids ? { ids: expected.ids } : {}) } : undefined;
    const expectDigest = expectDigestOf(exp);
    const o = await runPlanned(pl, w.ports(), { ...(expectedKeys ? { expectedKeys } : {}), ...(expectDigest ? { expectDigest } : {}), implSha256: bound.binding.implSha256, siteDigest: bound.binding.siteDigest });
    expectedKeys = undefined;   // the identity set does not outlive the walk
    const verdict = semanticVerdict(o.result, exp, { ...(o.granted ? { granted: o.granted } : {}), ...(o.projectGranted ? { projectGranted: o.projectGranted } : {}) });
    return out(call, { ok: true, binding: { label: bound.binding.label, environmentType: bound.binding.environmentType, appVersion: bound.binding.appVersion, implSha256: bound.binding.implSha256.slice(0, 16), scopesSha256: bound.binding.scopesSha256.slice(0, 16), siteDigest: bound.binding.siteDigest }, result: o.result, ...(o.granted ? { granted: o.granted } : {}), ...(o.projectGranted ? { projectGranted: o.projectGranted } : {}), verdict, completeAccess: completeAccess(o.result, verdict, exp), statement: 'Sanitised S0 observation only: counts, status classes, hashes and booleans. No body, identifier or error text is returned or stored. An HTTP success is never a complete-access verdict.' });
  };
  return { name: 's0-scope-probe', resolvers: { ft_s0Probe_v1: handler }, classification: { ft_s0Probe_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } } };
}
export const s0ScopeProbeModule: EnterpriseResolverModule = createS0Module({ ports: forgeS0Ports, build: () => S0_BUILD as unknown as S0BuildConfig, context: forgeS0Context });
