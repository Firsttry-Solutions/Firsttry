/**
 * Test support (runtime builder E1): a registration rig. The reporting module is registered THROUGH `registerEnterpriseModules` with a recording resolver double,
 * the real guard and an `EnterpriseDeps` whose central decision is the REAL Lane 5 `authorize` / `authorizeFeature` over inputs built from the server-side request
 * context only (`buildAuthorizationInputs`), with a scripted administrator probe. A second decision style verifies a SHARED SEALED AuthContext (issueAuthContext /
 * verifyAuthContext) so forged, stale, cross-tenant and wrong-invocation contexts are exercised too. Storage is the harness FakeKvs behind a counting KvStore.
 */
import { createHmac } from 'node:crypto';
import { registerEnterpriseModules, type EnterpriseDeps, type EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';
import { authorize, authorizeFeature, buildAuthorizationInputs, type ProbeOutcome } from '../../../src/domain/enterprise/assurance/authorize';
import { derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { classifyEntitlement } from '../../../src/domain/enterprise/entitlement';
import { issueAuthContext, verifyAuthContext } from '../../../src/domain/enterprise/decisions/authz';
import type { AuthDecision, AuthSealer, Capability } from '../../../src/domain/enterprise/sharedContracts';
import { CAPABILITY_TIER } from '../../../src/domain/enterprise/capabilityTiers';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { FeatureId } from '../../../src/domain/enterprise/capabilityTiers';
import { mkWorldE, kvOfWorld, clockAt, NOW_MS } from './seed.mts';

export const CLOUD_A = 'aaaaaaaa-1111-2222-3333-444444444444';
export const CLOUD_B = 'bbbbbbbb-1111-2222-3333-444444444444';
const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'runtime-e-test-secret').update(m).digest('hex') };
export const LICENSE = {
  active: { active: true, isEvaluation: false, billingPeriod: 'MONTHLY', type: 'COMMERCIAL' },
  trial: { active: true, isEvaluation: true, trialEndDate: '2027-01-05T00:00:00Z' },
  inactive: { active: false },
  expired: { active: false, isEvaluation: false, subscriptionEndDate: '2026-11-01T00:00:00Z' },
  malformed: { active: 'yes' },
} as const;
export type LicenseName = keyof typeof LICENSE | 'absent';

export interface RequestOptions { accountId?: string | null; cloudId?: string | null; installContext?: string | null; license?: LicenseName; payload?: Record<string, unknown>; sealed?: unknown; invocationId?: string }
export function request(o: RequestOptions = {}): Record<string, unknown> {
  const cloudId = o.cloudId === undefined ? CLOUD_A : o.cloudId;
  const context: Record<string, unknown> = {};
  if (o.accountId !== null) context.accountId = o.accountId === undefined ? 'SYN_admin_0001' : o.accountId;
  if (cloudId !== null) context.cloudId = cloudId;
  const install = o.installContext === undefined ? (cloudId === null ? null : `ari:cloud:jira::site/${cloudId}`) : o.installContext;
  if (install !== null) context.installContext = install;
  const lic = o.license ?? 'active';
  if (lic !== 'absent') context.license = LICENSE[lic];
  if (o.sealed !== undefined) context.sealedAuth = o.sealed;
  context.invocationId = o.invocationId ?? 'inv-0000001';
  const payload = o.payload ?? {};
  return { call: { functionKey: 'x', payload }, context, payload, ...payload };
}

export interface CallLog { probes: number; authorizeCalls: Array<{ capability: string }>; featureCalls: FeatureId[]; kvReads: number; kvWrites: number; errors: Array<{ name: string; stage: string }>; audits: Array<{ name: string; allow: boolean }> }

/** Sealer: keyed hash of the message under a per-test key (never a production secret). */
export const testSealer = (key = 'seal-key-1'): AuthSealer => ({ seal: (m) => createHmac('sha256', key).update(m).digest('hex') });

export type DecisionStyle = 'central' | 'sealed';
export interface RigOptions { probe?: ProbeOutcome | (() => ProbeOutcome | Promise<ProbeOutcome>); style?: DecisionStyle; now?: number; sealer?: AuthSealer; withFeatureGate?: boolean }

export function makeRig(modules: (deps: EnterpriseDeps) => EnterpriseResolverModule[], o: RigOptions = {}) {
  const world = mkWorldE();
  const log: CallLog = { probes: 0, authorizeCalls: [], featureCalls: [], kvReads: 0, kvWrites: 0, errors: [], audits: [] };
  const base = kvOfWorld(world);
  const kv: KvStore = {
    get: async (k) => { log.kvReads++; return base.get(k); }, set: async (k, v, x) => { if (!k.startsWith('ft:gov:v1:rbud:')) log.kvWrites++; return base.set(k, v, x); }   /* A claim on the installation read ledger is not a write of evidence */, delete: async (k) => { log.kvWrites++; return base.delete(k); },
    list: async (p, c, l) => { log.kvReads++; return base.list(p, c, l); },
  };
  const now = o.now ?? NOW_MS; const sealer = o.sealer ?? testSealer();
  const probe = o.probe ?? 'GRANTED';
  const inputs = (req: unknown) => buildAuthorizationInputs(req, {
    deriveActor: (id) => derivePseudonym(id, hmac),
    probe: { administrator: async () => { log.probes++; return typeof probe === 'function' ? probe() : probe; } },
    roleSlots: [], policy: { roleDelegationEnabled: false }, nowMs: now, separation: null, resourceInstallation: null,
  });
  // S1b: the production authorise composition returns the sealed authority (context, verifier, attribution, administrator probe result) with every ALLOW; the reader class of the disclosure
  // boundary is derived from it only. The simulation attaches the same shape, with the administrator probe result of THIS rig, so no double bypasses the check by omitting it.
  const withSealedAuthority = (d: AuthDecision, capability: Capability, adminCheck: 'VERIFIED_ADMIN' | 'NOT_ADMIN'): AuthDecision => d.allow !== true ? d : ({ ...d, authority: { context: issueSealed({ capabilities: [capability] }), verifier: {} as never, attribution: { state: 'NONE', persistable: false, storedActor: NO_ACTOR }, adminCheck } } as AuthDecision);
  const central = async (capability: Capability, req: unknown): Promise<AuthDecision> => { log.authorizeCalls.push({ capability }); return withSealedAuthority((await authorize(capability, inputs(req))) as AuthDecision, capability, 'VERIFIED_ADMIN'); };
  /** Sealed style: the central layer verified the administrator and issued a context earlier in THIS invocation; the decision verifies that context only. */
  const sealed = async (capability: Capability, req: unknown): Promise<AuthDecision> => {
    log.authorizeCalls.push({ capability });
    const c = (req as { context?: Record<string, unknown> })?.context ?? {};
    const tenant = String(c.cloudId ?? '');
    let v;
    try { v = verifyAuthContext(c.sealedAuth, { sealer, tenantId: tenant, invocationId: String(c.invocationId ?? '') }, now); } catch (e) { return { allow: false, capability, reason: 'NO_IDENTITY' }; }
    if (v.valid === false) return { allow: false, capability, reason: v.reason };
    if (!v.context.capabilities.includes(capability)) return { allow: false, capability, reason: CAPABILITY_TIER[capability] === 'PAID' ? 'LICENSE_REQUIRED' : 'ROLE_NOT_ASSIGNED' };
    return withSealedAuthority({ allow: true, capability } as AuthDecision, capability, 'VERIFIED_ADMIN');
  };
  const featureGate = async (feature: FeatureId, req: unknown): Promise<AuthDecision> => { log.featureCalls.push(feature); return authorizeFeature(feature, inputs(req)); };
  const deps: EnterpriseDeps = {
    kv, clock: clockAt(now), sealer: () => sealer, license: { read: (r) => (r as { context?: { license?: unknown } })?.context?.license, evidence: (r) => ({ raw: (r as { context?: { license?: unknown } })?.context?.license, status: 'FRESH' as const, source: 'PLATFORM_CONTEXT' as const, observedAtMs: null, anomalies: [] }) },
    permissions: { administrator: async () => { log.probes++; return typeof probe === 'function' ? probe() : probe; } },
    actors: { derive: (id) => derivePseudonym(id, hmac) },
    authorize: (o.style ?? 'central') === 'central' ? central : sealed,
  };
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const resolver = { define: (k: string, f: (r: any) => Promise<any>) => { defs[k] = f; } };
  const mods = modules(deps);
  const defined = registerEnterpriseModules(resolver, mods, deps, { onError: (name, stage) => { log.errors.push({ name, stage }); }, audit: (e) => { log.audits.push({ name: e.name, allow: e.decision.allow }); } });
  return { world, kv, deps, defs, defined, log, featureGate, modules: mods, call: (key: string, req: unknown) => defs[key](req), sealer, now };
}
export const reads = (log: CallLog) => log.kvReads;

/** Issues a sealed AuthContext as the central layer would after a VERIFIED_ADMIN check (capabilities already folded with the licence). */
export function issueSealed(o: { capabilities: Capability[]; tenant?: string; invocationId?: string; issuedAtMs?: number; lifetimeMs?: number; sealer?: AuthSealer }) {
  const r = issueAuthContext({ tenantId: o.tenant ?? CLOUD_A, invocationId: o.invocationId ?? 'inv-0000001', actor: derivePseudonym('SYN_admin_0001', hmac), adminCheck: 'VERIFIED_ADMIN', roles: [], capabilities: o.capabilities, issuedAtMs: o.issuedAtMs ?? NOW_MS - 1000, lifetimeMs: o.lifetimeMs }, o.sealer ?? testSealer());
  if (!r.ok) throw new Error(`issue failed ${r.reason}`);
  return r.context;
}
export { classifyEntitlement };
