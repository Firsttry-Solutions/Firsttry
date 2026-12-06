/**
 * Enterprise resolver registration pattern (R66 integration owner). The six integration builders each add ONE module file and ONE line in `modules.ts`; nobody
 * edits `src/gadget-resolver.ts` or this registry concurrently, and nothing can be registered without a classification.
 *
 *   EnterpriseResolverModule { name, resolvers: Record<key, handler>, classification: Record<key, { class, capability }> }
 *   registerEnterpriseModules(resolver, modules, deps)   validates ALL modules first (nothing is defined if any module is invalid), then defines every key.
 *
 * Rules enforced at registration (a violation throws `EnterpriseRegistrationError` before the first `resolver.define`):
 *  - every handler key has exactly one classification and every classification names a handler (no unclassified key, no orphan row);
 *  - keys match `ft_<name>_v<N>`, are unique across modules and never collide with a shipped key (Lane 5 RESOLVER_CLASSIFICATION) or a reserved key;
 *  - class is ADMIN (free-floor capability, administrator only) or ADMIN_LICENSED (PAID capability, administrator then licence). PUBLIC_NON_SENSITIVE is refused for
 *    enterprise modules: they carry evidence-derived data (r63 5.1);
 *  - the capability's base tier (capabilityTiers.CAPABILITY_TIER) must agree with the class, so a paid capability can never be registered without the licence gate.
 * The wrapper around every handler is the shared guard (licensedAdminOnly.ts): the central decision runs on every call, the handler only after an ALLOW.
 *
 * Dependencies are PORTS injected by the caller (an object, or a provider function evaluated only when a module exists, so an empty list never constructs an adapter) (gadget-resolver.ts builds them with the Forge adapters in src/infra/enterprise): kv, clock, sealer provider,
 * licence reader, permission probe, actor deriver. A handler receives them as `call.deps`; none is imported from Forge here.
 */
import type { AuthDecision, AuthSealer, Capability, Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { PermissionProbe } from '../../domain/enterprise/assurance/authorize';
import type { ActorRef } from '../../domain/enterprise/actorRef';
import { CAPABILITY_TIER } from '../../domain/enterprise/capabilityTiers';
import { CAPABILITIES } from '../../domain/enterprise/sharedContracts';
import { RESOLVER_CLASSIFICATION, type ResolverClass } from '../../domain/enterprise/assurance/resolverClassification';
import { createCapabilityGuard, createLicensedAdminOnly, type GuardDeps, type ResolverHandler } from './licensedAdminOnly';

export type EnterpriseClass = Extract<ResolverClass, 'ADMIN' | 'ADMIN_LICENSED'>;
export interface EnterpriseKeyClassification { readonly class: EnterpriseClass; readonly capability: Capability }

/** Ports every enterprise handler may use. Implementations live in src/infra/enterprise (Forge) or tests (fakes). */
export interface EnterpriseDeps {
  readonly kv: KvStore;
  readonly clock: Clock;
  /** Provides the keyed-hash sealer for AuthContext sealing; the secret stays behind this provider (never in domain code). */
  readonly sealer: () => AuthSealer;
  /** Reads the raw `context.license` value of the server-side request (the entitlement mapper classifies it; this port never decides). */
  readonly license: { read(request: unknown): unknown };
  /** Asks Jira whether the INVOKING user holds ADMINISTER (api.asUser); tri-state, a failure is not a denial. */
  readonly permissions: PermissionProbe;
  /** Derives the opaque ActorRef from the server-side accountId (installation secret behind it). */
  readonly actors: { derive(accountId: string): ActorRef };
  /** The central decision (Lane 5 `authorize` bound to inputs built from the request). */
  readonly authorize: (capability: Capability, request: unknown) => Promise<AuthDecision>;
}
export interface EnterpriseCall { readonly deps: EnterpriseDeps; readonly key: string; readonly capability: Capability }
export type EnterpriseHandler = (request: unknown, call: EnterpriseCall) => Promise<unknown>;

export interface EnterpriseResolverModule {
  readonly name: string;
  readonly resolvers: Readonly<Record<string, EnterpriseHandler>>;
  readonly classification: Readonly<Record<string, EnterpriseKeyClassification>>;
}
export interface ResolverLike { define(key: string, handler: (request: any) => Promise<any>): unknown }

export class EnterpriseRegistrationError extends Error {
  constructor(readonly code: string, readonly details: readonly string[]) { super(`${code}: ${details.join('; ')}`); this.name = 'EnterpriseRegistrationError'; }
}

const KEY_RE = /^ft_[A-Za-z0-9]{2,48}_v[0-9]{1,2}$/;
const MODULE_NAME_RE = /^[a-z][a-z0-9-]{1,40}$/;
const SHIPPED_KEYS: ReadonlySet<string> = new Set(RESOLVER_CLASSIFICATION.map((r) => r.key));

/** Pure validation of a module list. Returns the problems (empty = valid). */
export function validateEnterpriseModules(modules: readonly EnterpriseResolverModule[], reservedKeys: ReadonlySet<string> = SHIPPED_KEYS): string[] {
  const problems: string[] = [];
  if (!Array.isArray(modules)) return ['MODULES_NOT_AN_ARRAY'];
  const seenKeys = new Map<string, string>(); const seenNames = new Set<string>();
  for (const m of modules) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !MODULE_NAME_RE.test(m.name)) { problems.push('MODULE_NAME_INVALID'); continue; }
    if (seenNames.has(m.name)) problems.push(`MODULE_DUPLICATE:${m.name}`);
    seenNames.add(m.name);
    if (!m.resolvers || typeof m.resolvers !== 'object' || !m.classification || typeof m.classification !== 'object') { problems.push(`MODULE_SHAPE_INVALID:${m.name}`); continue; }
    const handlerKeys = Object.keys(m.resolvers); const classKeys = Object.keys(m.classification);
    for (const k of handlerKeys) {
      if (!KEY_RE.test(k)) problems.push(`KEY_INVALID:${m.name}:${k}`);
      if (typeof m.resolvers[k] !== 'function') problems.push(`HANDLER_NOT_A_FUNCTION:${m.name}:${k}`);
      if (reservedKeys.has(k)) problems.push(`KEY_RESERVED:${m.name}:${k}`);
      const other = seenKeys.get(k);
      if (other !== undefined) problems.push(`KEY_DUPLICATE:${k}:${other}:${m.name}`); else seenKeys.set(k, m.name);
      const c = m.classification[k];
      if (!c) { problems.push(`KEY_UNCLASSIFIED:${m.name}:${k}`); continue; }
      if (c.class !== 'ADMIN' && c.class !== 'ADMIN_LICENSED') { problems.push(`CLASS_NOT_ALLOWED:${m.name}:${k}:${String((c as { class?: unknown }).class)}`); continue; }
      if (!(CAPABILITIES as readonly string[]).includes(c.capability)) { problems.push(`CAPABILITY_UNKNOWN:${m.name}:${k}`); continue; }
      const tier = CAPABILITY_TIER[c.capability];
      if (c.class === 'ADMIN_LICENSED' && tier !== 'PAID') problems.push(`LICENSED_CLASS_ON_FREE_CAPABILITY:${m.name}:${k}`);
      if (c.class === 'ADMIN' && tier !== 'FREE') problems.push(`PAID_CAPABILITY_WITHOUT_LICENCE_GATE:${m.name}:${k}`);
    }
    for (const k of classKeys) if (!handlerKeys.includes(k)) problems.push(`CLASSIFICATION_WITHOUT_HANDLER:${m.name}:${k}`);
  }
  return problems;
}

/** Rows for the Lane 5 resolver-classification gate, derived from the modules (so an enterprise key is covered automatically, never by a hand-edited row). */
export function enterpriseClassificationRows(modules: readonly EnterpriseResolverModule[]): Array<{ key: string; classification: EnterpriseClass; wrapper: 'adminOnly' | 'licensedAdminOnly'; capability: Capability; module: string }> {
  const rows: Array<{ key: string; classification: EnterpriseClass; wrapper: 'adminOnly' | 'licensedAdminOnly'; capability: Capability; module: string }> = [];
  for (const m of modules) for (const k of Object.keys(m.resolvers).sort()) {
    const c = m.classification[k];
    if (c) rows.push({ key: k, classification: c.class, wrapper: c.class === 'ADMIN_LICENSED' ? 'licensedAdminOnly' : 'adminOnly', capability: c.capability, module: m.name });
  }
  return rows;
}

/** Validates every module, then defines every key through the shared guard. With an empty list it defines nothing and touches nothing (the shipped behaviour). */
export function registerEnterpriseModules(resolver: ResolverLike, modules: readonly EnterpriseResolverModule[], depsOrProvider: EnterpriseDeps | (() => EnterpriseDeps), guardHooks: Pick<GuardDeps, 'audit' | 'onError'> = {}): string[] {
  const problems = validateEnterpriseModules(modules);
  if (problems.length > 0) throw new EnterpriseRegistrationError('ENTERPRISE_MODULES_INVALID', problems);
  if (modules.length === 0) return [];
  const deps = typeof depsOrProvider === 'function' ? depsOrProvider() : depsOrProvider;   // the provider is evaluated ONLY when there is something to register
  if (!deps || !deps.kv || !deps.clock || typeof deps.sealer !== 'function' || !deps.license || !deps.permissions || !deps.actors || typeof deps.authorize !== 'function') {
    throw new EnterpriseRegistrationError('ENTERPRISE_DEPS_INVALID', ['kv', 'clock', 'sealer', 'license', 'permissions', 'actors', 'authorize']);
  }
  const guardDeps: GuardDeps = { authorize: deps.authorize, ...guardHooks };
  const licensed = createLicensedAdminOnly(guardDeps);
  const free = createCapabilityGuard(guardDeps);
  const defined: string[] = [];
  for (const m of modules) for (const key of Object.keys(m.resolvers).sort()) {
    const c = m.classification[key]; const handler = m.resolvers[key];
    const call: EnterpriseCall = { deps, key, capability: c.capability };
    const bound: ResolverHandler = (request) => handler(request, call);
    resolver.define(key, c.class === 'ADMIN_LICENSED' ? licensed(key, c.capability, bound) : free(key, c.capability, bound));
    defined.push(key);
  }
  return defined;
}
