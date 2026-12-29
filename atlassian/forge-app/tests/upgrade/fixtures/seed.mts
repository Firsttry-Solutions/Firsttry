/**
 * Upgrade-compatibility helpers: load stored-data fixtures of older released versions, seed them into a harness world (FakeKvs), and take byte-level
 * snapshots so a test can prove that a read path did not rewrite, re-encode, expire or delete a legacy record.
 * `.mts` on purpose (the vitest config collects every tests/**\/*.ts as a test file).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FixtureRecord { key: string; value: unknown; expireAtMs: number | null }
export interface V300Fixture {
  provenance: { label: string; sourceSha: string; how: string; caveats: string[] };
  records: FixtureRecord[];
  reference: {
    latestSnapshotKey: string; firstSnapshotKey: string;
    export: { ok: boolean; snapshotId: string; canonicalHash: string; zipSha256: string; zipBytes: number; filename: string; fileCount: number };
    deleteAll: { finalStatus: string; steps: unknown[]; keysLeftAfterDeleteAll: string[] };
  };
}
export const loadV300 = (): V300Fixture => JSON.parse(readFileSync(join(__dirname, 'v300_store.json'), 'utf8'));
/** The virtual time at which the 3.0.0 code wrote the second snapshot (the fixture's own clock). */
export const V300_WRITTEN_AT_MS = Date.UTC(2026, 11, 5, 11, 0, 0);

/** Minimal structural view of the harness world used here (avoids a type import cycle). */
interface W { kvs: { rawSet(k: string, v: unknown, o?: { ttlMs?: number }): void; rawGet(k: string): any; rawKeys(p?: string): string[]; rawExpire(k: string): number | null; rawBytes(k: string): number | null }; clock: { now(): number } }

/** Seeds the records EXACTLY as the old code left them: same key, same value, same remaining lifetime relative to the (virtual) time now. */
export function seedRecords(world: W, recs: readonly FixtureRecord[], shiftMs = 0): void {
  for (const r of recs) world.kvs.rawSet(r.key, r.value, r.expireAtMs === null ? {} : { ttlMs: r.expireAtMs + shiftMs - world.clock.now() });
}
export const seedV300 = (world: W, shiftMs = 0): V300Fixture => { const f = loadV300(); seedRecords(world, f.records, shiftMs); return f; };

/** key -> canonical JSON text + expiry, for every plain-KVS record (the byte-compare unit). */
export function storeBytes(world: W): Map<string, string> {
  const m = new Map<string, string>();
  // Changed helper: claims on the installation read ledger (READ_BUDGET family, one-day TTL, not evidence) are not part of the evidence bytes: a reader that claims its storage units writes only those keys
  for (const k of world.kvs.rawKeys('')) if (!k.startsWith('ft:gov:v1:rbud:')) m.set(k, `${JSON.stringify(world.kvs.rawGet(k))}|exp=${world.kvs.rawExpire(k)}`);
  return m;
}
/** Keys whose bytes or expiry differ between two snapshots, plus keys added and removed. */
export function diffBytes(before: Map<string, string>, after: Map<string, string>): { changed: string[]; added: string[]; removed: string[] } {
  const changed: string[] = [], added: string[] = [], removed: string[] = [];
  for (const [k, v] of before) { if (!after.has(k)) removed.push(k); else if (after.get(k) !== v) changed.push(k); }
  for (const k of after.keys()) if (!before.has(k)) added.push(k);
  return { changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}
