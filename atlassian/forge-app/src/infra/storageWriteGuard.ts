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
 * `FT_STORAGE_GUARD=strict|detect|off` overrides the default. The log carries the write kind and the first key token only (writeShape): no value, no full key, no person data.
 */
import { isDeclaredWrite, writeShape, type WriteDescriptor } from '../domain/enterprise/storageWritePolicy';

export type GuardMode = 'STRICT' | 'DETECT' | 'OFF';
export const MAX_LOGGED_SHAPES = 20;
export class UndeclaredStorageWriteError extends Error {
  readonly code = 'FT_UNDECLARED_STORAGE_WRITE';
  constructor(readonly shape: string) { super(`FT_UNDECLARED_STORAGE_WRITE: a persistent write to an undeclared storage key space (${shape}); register the key in the storage registry`); this.name = 'UndeclaredStorageWriteError'; }
}
export interface GuardStats { mode: GuardMode; checked: number; undeclared: number; byShape: Record<string, number>; overflow: number }

const stats: GuardStats = { mode: 'DETECT', checked: 0, undeclared: 0, byShape: {}, overflow: 0 };
let sink: (line: string) => void = (l) => { try { console.warn(l); } catch { /* AUDIT-ALLOW: logging must never break a write */ } };
export const guardStats = (): GuardStats => ({ ...stats, byShape: { ...stats.byShape } });
export function resetGuardStats(): void { stats.checked = 0; stats.undeclared = 0; stats.byShape = {}; stats.overflow = 0; }
export function setGuardLogSink(f: ((line: string) => void) | null): void { sink = f ?? ((l) => { try { console.warn(l); } catch { /* AUDIT-ALLOW: see above */ } }); }

export function defaultGuardMode(env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}): GuardMode {
  const v = (env.FT_STORAGE_GUARD ?? '').toLowerCase();
  if (v === 'strict') return 'STRICT'; if (v === 'detect') return 'DETECT'; if (v === 'off') return 'OFF';
  return env.VITEST !== undefined || env.NODE_ENV === 'test' ? 'STRICT' : 'DETECT';
}

function check(w: WriteDescriptor, mode: GuardMode): void {
  if (mode === 'OFF') return;
  stats.checked++;
  if (isDeclaredWrite(w)) return;
  const shape = writeShape(w);
  stats.undeclared++;
  if (shape in stats.byShape) stats.byShape[shape]++;
  else if (Object.keys(stats.byShape).length < MAX_LOGGED_SHAPES) { stats.byShape[shape] = 1; sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'UNDECLARED_WRITE', shape, mode })}`); }
  else { if (stats.overflow++ === 0) sink(`[FT_STORAGE_GUARD] ${JSON.stringify({ code: 'UNDECLARED_WRITE_OVERFLOW', mode })}`); }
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
  const wrapMethod = (name: string, apply: (target: (...a: any[]) => any, thisArg: unknown, args: any[]) => unknown): void => {
    let orig: unknown;
    try { orig = client[name]; } catch { return; }
    if (typeof orig !== 'function') return;
    const fn = orig as (...a: any[]) => any;
    try {
      client[name] = new Proxy(fn, { apply: (t, thisArg, args) => apply(t, thisArg, args) });
      const o = ORIGINALS.get(client) ?? {}; o[name] = (...a: any[]) => fn.apply(client, a); ORIGINALS.set(client, o); wrappedAny = true;
    } catch { /* AUDIT-ALLOW: a frozen client cannot be wrapped; the return value reports it */ }
  };
  wrapMethod('set', (t, th, [key, ...rest]) => rejecting(() => { check({ kind: 'KVS', key }, getMode()); return Reflect.apply(t, th, [key, ...rest]); }));
  wrapMethod('setSecret', (t, th, [key, ...rest]) => rejecting(() => { check({ kind: 'SECRET', key }, getMode()); return Reflect.apply(t, th, [key, ...rest]); }));
  wrapMethod('batchSet', (t, th, [items, ...rest]) => rejecting(() => { if (Array.isArray(items)) for (const it of items) check({ kind: 'KVS', key: batchKey(it) }, getMode()); return Reflect.apply(t, th, [items, ...rest]); }));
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
