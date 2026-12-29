/**
 * R77 STORAGE WRITE GUARD: the choke point at the persistent write boundary. It wraps the write methods of the Forge storage clients the app uses (`@forge/kvs` kvs and `@forge/api` storage):
 *   set, setSecret, batchSet, entity(name).set, transact().set, plus entity/transaction writes of the legacy storage API,
 * and checks EVERY key against the storage registry at the moment of the write (domain/enterprise/storageWritePolicy.ts). It does not read any inventory, source scan or test list.
 *
 * Modes:
 *   STRICT  an undeclared write throws UndeclaredStorageWriteError BEFORE anything is stored (fail closed). Default under test (VITEST / NODE_ENV=test).
 *   DETECT  the write proceeds, a bounded counter is kept and ONE structured log line per distinct shape is emitted (at most MAX_LOGGED_SHAPES, then a single overflow line). Default in production:
 *           failing a customer's write because an inventory row is missing would turn a documentation gap into an outage.
 *   OFF     no checks (FT_STORAGE_GUARD=off).
 * Default mode: STRICT in tests, CI, local development and every non-production Forge environment (FORGE_ENVIRONMENT set and not `production`, i.e. development and staging); DETECT only in production, and only as the
 * TEMPORARY compatibility-observation stage that ends on DETECT_STAGE_EXPIRES_ON (see docs/enterprise/STORAGE_GUARD_ROLLOUT_R77.md). `FT_STORAGE_GUARD=strict|detect|off` overrides the default (setting `strict` in production is the fail-closed switch; no code change).
 * LINKAGE TO DELETION: every undeclared write seen in DETECT is recorded in a minimal marker (UNDECLARED_MARKER_KEY: log-safe shapes only); while the marker exists, delete-all cannot claim a complete deletion (DELETED_IDENTIFIED).
 * DELETION FENCE: writes to the legacy families are refused while a deletion job is open (the same fence the enterprise writers obey), so status writes, ledger updates and exports cannot recreate data mid-deletion. The log carries the write kind and the first key token only (writeShape): no value, no full key, no person data.
 */
import { isDeclaredWrite, writeShape, type WriteDescriptor } from '../domain/enterprise/storageWritePolicy';
import { legacyFamilyOfKey } from '../domain/enterprise/legacyStorageFamilies';
import { createDeletionFence, FENCE_JOB_KEY } from './enterprise/deletionFence';

export type GuardMode = 'STRICT' | 'DETECT' | 'OFF';
export const MAX_LOGGED_SHAPES = 20;
export class UndeclaredStorageWriteError extends Error {
  readonly code = 'FT_UNDECLARED_STORAGE_WRITE';
  constructor(readonly shape: string) { super(`FT_UNDECLARED_STORAGE_WRITE: a persistent write to an undeclared storage key space (${shape}); register the key in the storage registry`); this.name = 'UndeclaredStorageWriteError'; }
}
export interface GuardStats { mode: GuardMode; checked: number; undeclared: number; byShape: Record<string, number>; overflow: number; markerFailures: number; /** methods that could not be wrapped (read or assigned): such a method is NOT guarded */ unwrappedMethods: number; detectStageExpired: boolean }

const stats: GuardStats = { mode: 'DETECT', checked: 0, undeclared: 0, byShape: {}, overflow: 0, markerFailures: 0, unwrappedMethods: 0, detectStageExpired: false };
let markerPersist: ((shapes: string[]) => void) | null = null;
let expiryLogged = false;
let sink: (line: string) => void = (l) => console.warn(l);
export const guardStats = (): GuardStats => ({ ...stats, byShape: { ...stats.byShape }, detectStageExpired: stats.mode === 'DETECT' && detectStageExpired() });
export function resetGuardStats(): void { stats.checked = 0; stats.undeclared = 0; stats.byShape = {}; stats.overflow = 0; stats.markerFailures = 0; stats.unwrappedMethods = 0; expiryLogged = false; }
export function setGuardLogSink(f: ((line: string) => void) | null): void { sink = f ?? ((l) => console.warn(l)); }

/** Pure policy: the platform's own environment identity (getAppContext().environmentType) decides the default. Only the exact value PRODUCTION keeps the owner-authorised DETECT rollout stage; DEVELOPMENT and STAGING are STRICT; a missing, unreadable or unrecognised identity is STRICT (never silently weaker). */
export function guardModeForEnvironmentType(t: unknown): GuardMode { return t === 'PRODUCTION' ? 'DETECT' : 'STRICT'; }
import { forgeAppContextView } from './enterprise/licenceForge';
export type EnvironmentTypeReader = () => unknown;
/** Default reader: the existing getAppContext() binding (infra/enterprise/licenceForge.ts, the single shipped reference), server-side, not an editable variable. A throw (no runtime bound) propagates to defaultGuardMode, which treats it as an unreadable identity (STRICT) and logs it once. */
const forgeEnvironmentTypeReader: EnvironmentTypeReader = () => forgeAppContextView().environmentType;
let identityUnreadableLogged = false;
let environmentTypeReader: EnvironmentTypeReader = forgeEnvironmentTypeReader;
/** TEST/WIRING seam: replace the identity reader (null restores the Forge runtime reader). */
export function setEnvironmentTypeReader(r: EnvironmentTypeReader | null): void { environmentTypeReader = r ?? forgeEnvironmentTypeReader; }
let identityCache: { t: unknown; mode: GuardMode } | null = null;
/** The identity and the mode derived from it, for diagnostics (log-safe: only the type string). */
export const guardEnvironmentIdentity = (): { environmentType: string | null; mode: GuardMode } => { const m = defaultGuardMode(); return { environmentType: typeof identityCache?.t === 'string' ? identityCache.t : null, mode: m }; };

export function defaultGuardMode(env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}): GuardMode {
  const v = (env.FT_STORAGE_GUARD ?? '').toLowerCase();
  if (v === 'strict') return 'STRICT'; if (v === 'detect') return 'DETECT'; if (v === 'off') return 'OFF';
  if (env.VITEST !== undefined || env.NODE_ENV === 'test') return 'STRICT';
  // Not the FORGE_ENVIRONMENT variable (unverified, absent on the hosted staging run that logged DETECT): the platform identity.
  let t: unknown;
  try { t = environmentTypeReader(); } catch (e) {
    t = undefined;
    if (!identityUnreadableLogged) { identityUnreadableLogged = true; sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'ENVIRONMENT_IDENTITY_UNREADABLE', mode: 'STRICT', kind: e instanceof Error ? e.name.slice(0, 40) : 'non-error' })}`); }
  }
  const mode = guardModeForEnvironmentType(t);
  identityCache = { t, mode };
  return mode;
}
/** End of the production DETECT observation stage. After this date the stage is reported as EXPIRED (stats and one log line): the owner then flips FT_STORAGE_GUARD=strict. Nothing changes by itself on that date. */
export const DETECT_STAGE_EXPIRES_ON = '2027-03-31';
export const detectStageExpired = (nowMs: number = Date.now()): boolean => nowMs > Date.parse(`${DETECT_STAGE_EXPIRES_ON}T23:59:59Z`);
/** The marker the deletion tool reads: an undeclared write was observed, so records outside the registry may exist. It survives delete-all (registry row OPS:undeclared-write-marker). */
export const UNDECLARED_MARKER_KEY = 'ft:guard:undeclared:v1';

function check(w: WriteDescriptor, mode: GuardMode): void {
  if (mode === 'OFF') return;
  stats.checked++;
  if (isDeclaredWrite(w)) return;
  const shape = writeShape(w);
  stats.undeclared++;
  if (shape in stats.byShape) stats.byShape[shape]++;
  else if (Object.keys(stats.byShape).length < MAX_LOGGED_SHAPES) { stats.byShape[shape] = 1; sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'UNDECLARED_WRITE', shape, mode })}`); }
  else { if (stats.overflow++ === 0) sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'UNDECLARED_WRITE_OVERFLOW', mode })}`); }
  if (mode === 'DETECT') {
    markerPersist?.(Object.keys(stats.byShape));
    if (!expiryLogged && detectStageExpired()) { expiryLogged = true; sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'DETECT_STAGE_EXPIRED', expiredOn: DETECT_STAGE_EXPIRES_ON })}`); }
  }
  if (mode === 'STRICT') throw new UndeclaredStorageWriteError(shape);
}

/** Clients already wrapped (a WeakSet, not a property: a client may be a Proxy whose invariants forbid defining one). */
/** Process-wide (Symbol.for) so a second instance of this module (a test that resets the module registry) still sees the clients wrapped by the first. */
const SHARED: { wrapped: WeakSet<object>; originals: WeakMap<object, Record<string, (...a: any[]) => any>> } = ((globalThis as any)[Symbol.for('firsttry.storageWriteGuard.state')] ??= { wrapped: new WeakSet<object>(), originals: new WeakMap() });
const WRAPPED_CLIENTS = SHARED.wrapped;
const ORIGINALS = SHARED.originals;
/** The client with its ORIGINAL (unguarded) write methods. For test doubles that persist one storage client INTO another (the default `@forge/kvs` fake stores its records through the `@forge/api` storage mock): that internal hop is not a product write. */
export function unguardedClient<T extends object>(client: T): T {
  const orig = ORIGINALS.get(client);
  return orig ? (new Proxy(client, { get: (t: any, p) => (typeof p === 'string' && p in orig ? orig[p] : typeof t[p] === 'function' ? t[p].bind(t) : t[p]) }) as T) : client;
}
type AnyObj = Record<string | symbol, any>;
/** The async storage methods report a rejected write as a rejected promise (never a synchronous throw): callers use `await`/`.catch`. */
const rejecting = <T>(f: () => T): T | Promise<never> => { try { return f(); } catch (e) { return Promise.reject(e); } };
const batchKey = (item: any): unknown => (item && typeof item === 'object' ? item.key : undefined);

/** Wraps a transaction builder: `set(key, value, entity?, options?)` is a plain KVS write unless the third argument names an entity. Fluent returns map back to the proxy. */
function wrapTransaction(tx: AnyObj, getMode: () => GuardMode): AnyObj {
  if (!tx || typeof tx !== 'object') return tx;
  const proxy: AnyObj = new Proxy(tx, {
    get(target, p) {
      const v = target[p];
      if (p === 'set' && typeof v === 'function') return (key: unknown, value: unknown, entity?: AnyObj, options?: unknown) => {
        check(entity && typeof entity === 'object' && 'entityName' in entity ? { kind: 'ENTITY', key, entityName: entity.entityName } : { kind: 'KVS', key }, getMode());
        const r = v.call(target, key, value, entity, options); return r === target ? proxy : r;
      };
      if (typeof v === 'function') return (...a: unknown[]) => { const r = v.apply(target, a); return r === target ? proxy : r; };
      return v;
    },
  });
  return proxy;
}
function wrapEntity(ent: AnyObj, name: unknown, getMode: () => GuardMode): AnyObj {
  if (!ent || typeof ent !== 'object') return ent;
  return new Proxy(ent, {
    get(target, p) {
      const v = target[p];
      if (p === 'set' && typeof v === 'function') return (key: unknown, ...rest: unknown[]) => rejecting(() => { check({ kind: 'ENTITY', key, entityName: name }, getMode()); return v.call(target, key, ...rest); });
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/**
 * Installs the guard on a Forge storage client in place (idempotent). Each write method is replaced by a Proxy of itself with an `apply` trap, so the original function keeps its identity and
 * every own property (a test spy keeps `.mock`, `.mockClear`, call history). A client that cannot be read or assigned (a lazy test double) is skipped and reported by the return value.
 */
export function guardStorageClient(client: AnyObj | null | undefined, getMode: () => GuardMode): boolean {
  if (!client || (typeof client !== 'object' && typeof client !== 'function') || WRAPPED_CLIENTS.has(client)) return false;
  let wrappedAny = false;
  const fence: () => Promise<void> = createDeletionFence(() => client.get(FENCE_JOB_KEY));   // the client is only read when a legacy-family write happens (a lazy test double is not touched at install)
  /** Legacy-family writes wait for the deletion fence (refused with DELETION_IN_PROGRESS while a job is open). */
  const fenced = <T>(key: unknown, f: () => T): T | Promise<T> => (typeof key === 'string' && legacyFamilyOfKey(key) !== null && getMode() !== 'OFF' ? fence().then(f) : f());
  markerPersist = (shapes) => { Promise.resolve().then(async () => { const prev: any = await client.get(UNDECLARED_MARKER_KEY); const merged = [...new Set([...(Array.isArray(prev?.shapes) ? prev.shapes : []), ...shapes])].slice(0, MAX_LOGGED_SHAPES); if (merged.length === (prev?.shapes?.length ?? 0)) return; await ORIGINALS.get(client)?.set?.(UNDECLARED_MARKER_KEY, { v: 1, shapes: merged }); }).catch((markerError) => { stats.markerFailures++; sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'MARKER_WRITE_FAILED', name: markerError instanceof Error ? markerError.name : 'Error' })}`); }); };
  const wrapMethod = (name: string, apply: (target: (...a: any[]) => any, thisArg: unknown, args: any[]) => unknown): void => {
    try {
      const orig: unknown = client[name];
      if (typeof orig !== 'function') return;
      const fn = orig as (...a: any[]) => any;
      client[name] = new Proxy(fn, { apply: (t, thisArg, args) => apply(t, thisArg, args) });
      const o = ORIGINALS.get(client) ?? {}; o[name] = (...a: any[]) => fn.apply(client, a); ORIGINALS.set(client, o); wrappedAny = true;
    } catch { stats.unwrappedMethods++; /* a lazy or frozen double that cannot be read or assigned is left unwrapped; counted in guardStats().unwrappedMethods and reflected in guardStorageClient's return */ }
  };
  wrapMethod('set', (t, th, [key, ...rest]) => rejecting(() => { check({ kind: 'KVS', key }, getMode()); return fenced(key, () => Reflect.apply(t, th, [key, ...rest])); }));
  wrapMethod('setSecret', (t, th, [key, ...rest]) => rejecting(() => { check({ kind: 'SECRET', key }, getMode()); return Reflect.apply(t, th, [key, ...rest]); }));
  wrapMethod('batchSet', (t, th, [items, ...rest]) => rejecting(() => { if (Array.isArray(items)) for (const it of items) check({ kind: 'KVS', key: batchKey(it) }, getMode()); return fenced(Array.isArray(items) ? items.map(batchKey).find((k) => typeof k === 'string' && legacyFamilyOfKey(k) !== null) : undefined, () => Reflect.apply(t, th, [items, ...rest])); }));
  wrapMethod('entity', (t, th, [name, ...rest]) => wrapEntity(Reflect.apply(t, th, [name, ...rest]), name, getMode));
  wrapMethod('transact', (t, th, args) => wrapTransaction(Reflect.apply(t, th, args), getMode));
  if (wrappedAny) WRAPPED_CLIENTS.add(client);
  return wrappedAny;
}

let currentMode: GuardMode | null = null;
export const guardMode = (): GuardMode => currentMode ?? defaultGuardMode();
/** Tests switch the mode for the process; `null` returns to the default. */
export function setGuardMode(m: GuardMode | null): void { currentMode = m; stats.mode = m ?? defaultGuardMode(); }
export function installStorageWriteGuard(clients: ReadonlyArray<AnyObj | null | undefined>): number {
  stats.mode = guardMode();
  let n = 0; for (const c of clients) if (guardStorageClient(c, guardMode)) n++;
  return n;
}
