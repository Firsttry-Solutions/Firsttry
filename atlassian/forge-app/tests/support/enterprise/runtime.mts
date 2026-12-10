/**
 * Test support (runtime builder F): builds the REAL Forge-adapter dependency object (`createForgeEnterpriseDeps`) over the scale-harness doubles, plus request
 * builders. Deterministic: randomness is a counter-based digest, time is a settable clock, the permission transport is scripted or backed by FakeJira.
 */
import { createHash } from 'node:crypto';
import { createForgeEnterpriseDeps, type ForgePorts } from '../../../src/infra/enterprise/deps';
import type { EnterpriseDeps } from '../../../src/resolvers/enterprise/registry';
import type { RandomPort } from '../../../src/infra/enterprise/sealer';
import type { MyPermissionsResponseLike } from '../../../src/domain/enterprise/assurance/authorize';
import { WhereConditions } from '../scale/fakeKvs.mts';
import { createWorld, type World } from '../scale/index.mts';

export const CLOUD_A = 'aaaaaaaa-1111-2222-3333-444444444444';
export const CLOUD_B = 'bbbbbbbb-1111-2222-3333-444444444444';
export const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);

/** Deterministic randomness: sha256(seed:counter). A fresh RandomPort with the same seed repeats; two calls of one port differ. */
export function counterRandom(seed = 'rt-f'): RandomPort & { calls(): number } {
  let n = 0;
  return { bytes: (len) => { n += 1; return Uint8Array.from(createHash('sha256').update(`${seed}:${n}`).digest().subarray(0, len)); }, calls: () => n };
}

export interface TestClock { nowMs(): number; set(ms: number): void; advance(ms: number): void }
export function testClock(start = T0): TestClock { let t = start; return { nowMs: () => t, set: (ms) => { t = ms; }, advance: (ms) => { t += ms; } }; }

export type ProbeScript = 'ADMIN' | 'NOT_ADMIN' | 'HTTP_429' | 'HTTP_500' | 'HTTP_503' | 'THROWS' | 'MALFORMED_BODY' | 'BAD_JSON' | 'HANG';
export interface ScriptedTransport { run(): Promise<MyPermissionsResponseLike>; calls(): number; script: ProbeScript }
export function scriptedTransport(initial: ProbeScript): ScriptedTransport {
  let calls = 0;
  const t = {
    script: initial, calls: () => calls,
    run: async (): Promise<MyPermissionsResponseLike> => {
      calls += 1;
      switch (t.script) {
        case 'ADMIN': return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) };
        case 'NOT_ADMIN': return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: false } } }) };
        case 'HTTP_429': return { ok: false, status: 429, json: async () => ({}) };
        case 'HTTP_500': return { ok: false, status: 500, json: async () => ({}) };
        case 'HTTP_503': return { ok: false, status: 503, json: async () => ({}) };
        case 'MALFORMED_BODY': return { ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: 'yes' } } }) };
        case 'BAD_JSON': return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token'); } };
        case 'HANG': return new Promise<MyPermissionsResponseLike>(() => undefined);
        default: throw new Error('network down');
      }
    },
  };
  return t;
}

/** A timer port driven by the test: `fire()` runs every started, not cancelled timeout (a stand-in for the platform timer; nothing waits for real time). */
export function manualTimers() {
  const pending: Array<{ ms: number; cb: () => void; live: boolean }> = [];
  return {
    start: (ms: number, cb: () => void) => { const e = { ms, cb, live: true }; pending.push(e); return () => { e.live = false; }; },
    fire: () => { for (const e of pending) if (e.live) { e.live = false; e.cb(); } },
    started: () => pending.length, live: () => pending.filter((e) => e.live).length,
  };
}

export interface FixtureOptions {
  world?: World;
  transport?: ScriptedTransport;
  clock?: TestClock;
  env?: Record<string, string | undefined>;
  installSecret?: ForgePorts['installActorSecret'];
  sealingSecret?: ForgePorts['sealingSecret'];
  random?: RandomPort;
  timers?: ForgePorts['timers'];
  licensing?: ForgePorts['licensing'];
  loadObservation?: ForgePorts['loadLicenseObservation'];
  roleSlots?: ForgePorts['roleSlots'];
  platformInvocationId?: ForgePorts['platformInvocationId'];
  timeoutMs?: number;
}
export interface Fixture { deps: EnterpriseDeps; world: World; transport: ScriptedTransport; clock: TestClock; random: ReturnType<typeof counterRandom> | RandomPort; ports: ForgePorts }

export function makeFixture(o: FixtureOptions = {}): Fixture {
  const world = o.world ?? createWorld({ tenant: 'small', seed: 'rt-f', autoDrive: true });
  const transport = o.transport ?? scriptedTransport('ADMIN');
  const clock = o.clock ?? testClock();
  const random = o.random ?? counterRandom();
  const ports: ForgePorts = {
    kvs: world.kvs.kvs, beginsWith: (p: string) => WhereConditions.beginsWith(p), requestMyPermissionsAsUser: () => transport.run(), random, clock,
    env: o.env, installActorSecret: o.installSecret, sealingSecret: o.sealingSecret, timers: o.timers, licensing: o.licensing, loadLicenseObservation: o.loadObservation,
    roleSlots: o.roleSlots, platformInvocationId: o.platformInvocationId, probeTimeoutMs: o.timeoutMs,
  };
  return { deps: createForgeEnterpriseDeps(ports), world, transport, clock, random, ports };
}

// ---- requests ---------------------------------------------------------------------------------------------------------------------------------------

export const LICENSE = {
  active: { active: true, isEvaluation: false, billingPeriod: 'MONTHLY', type: 'COMMERCIAL' },
  trial: { active: true, isEvaluation: true, trialEndDate: '2027-01-05T00:00:00Z' },
  inactive: { active: false },
  expired: { active: false, isEvaluation: false, subscriptionEndDate: '2026-11-01T00:00:00Z' },
  undefined: undefined,
  malformed: { active: 'yes' },
} as const;
export type LicenseName = keyof typeof LICENSE;

export interface RequestOptions { accountId?: string | null; cloudId?: string | null; installContext?: string | null; license?: unknown; payload?: Record<string, unknown>; top?: Record<string, unknown>; functionKey?: string }
/** A Forge resolver request: server context in `context`, client data in `payload` (and, like the shipped bridge, spread at the top level). */
export function request(o: RequestOptions = {}): Record<string, unknown> {
  const cloudId = o.cloudId === undefined ? CLOUD_A : o.cloudId;
  const context: Record<string, unknown> = {};
  const accountId = o.accountId === undefined ? 'SYN_admin_0001' : o.accountId;
  if (accountId !== null) context.accountId = accountId;
  if (cloudId !== null) context.cloudId = cloudId;
  const install = o.installContext === undefined ? (cloudId === null ? null : `ari:cloud:jira::site/${cloudId}`) : o.installContext;
  if (install !== null) context.installContext = install;
  if ('license' in o) context.license = o.license;
  const payload = o.payload ?? {};
  return { call: { functionKey: o.functionKey ?? 'x', payload }, context, payload, ...payload, ...(o.top ?? {}) };
}
export const licensedRequest = (name: LicenseName, o: RequestOptions = {}) => request({ ...o, license: LICENSE[name] });

export function fakeResolver() {
  const defs: Record<string, (r: unknown) => Promise<unknown>> = {};
  return { defs, define: (k: string, f: (r: any) => Promise<any>) => { defs[k] = f; } };
}
