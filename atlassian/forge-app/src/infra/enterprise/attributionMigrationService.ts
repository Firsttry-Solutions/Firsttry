/**
 * Attribution-binding migration service (R76 PRIV3, C6.3 / C6.7): migrates the UNBOUND v1 remediation-history actor links to the bound scheme (domain/enterprise/attributionMigration.ts). No Forge import.
 *
 *  VERSIONED   ATTRIBUTION_BINDING_ID 'attr-bind-v1'; the cursor cell states it, a different id restarts the scan.
 *  BOUNDED     at most `maxLinks` v1 links per invocation (default 40, pages of <= 50 keys); the cursor is persisted after every link batch so a killed invocation resumes where it was.
 *  IDEMPOTENT  per link: (1) a bound cell already sealed and verifying => only the v1 link is disposed; (2) an unsealed bound cell (crash after write) is sealed; (3) otherwise create-only write, seal, verify, then dispose the v1 link.
 *              The v1 link is deleted ONLY after the bound link verifies, so an interruption never leaves a record without any link, and a re-run converges.
 *  NEVER SUCCESS WHILE PENDING  the report is COMPLETE only for a full pass with nothing skipped; otherwise MIGRATION_PENDING with a nextAction (never rendered as success).
 *  HOSTILE    a v1 link that does not match its record (wrong record, actor, commitment) is never bound (skipped, counted); a forged / substituted bound cell is never overwritten (skipped BOUND_LINK_INVALID);
 *             a record erased (actor NONE) before or DURING the migration gets a tombstone, not a link (no resurrection); an open erasure job defers the whole pass.
 *  OUT OF SCOPE (stated, counted, not blocking): v1 links of other record kinds (decisions, approvals, exceptions, verifications) carry no commitment in a hashed payload and are not in the remediation-history class.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { RECORD_ID_PREFIX, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import { KEY_FAMILIES, actorLinkKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { sealLink, type BoundLink } from '../../domain/enterprise/attributionBinding';
import { HIST_PURPOSE, HIST_SLOT, ATTRIBUTION_BINDING_ID, histCtx, v1LinkMatchesRecord, verifyBoundAttribution, type MigrationReport } from '../../domain/enterprise/attributionMigration';
import type { ActorLinkStore } from './actorLinkStore';
import type { BindingKeyStore, SlotLinkStore } from './attributionStore';

export interface MigrationPorts {
  readonly store: GovernanceStore; readonly kv: KvStore; readonly links: ActorLinkStore; readonly slots: SlotLinkStore; readonly keys: BindingKeyStore;
  readonly scopeDigest: string;
  /** false = defer the pass (an erasure job is open). */
  readonly allowed: () => Promise<boolean>;
  readonly maxLinks?: number;
  /** Test hook: throws between steps to prove interrupted-migration recovery. Production: absent. */
  readonly afterStep?: (step: 'BOUND_WRITTEN' | 'BOUND_SEALED' | 'V1_DISPOSED') => Promise<void> | void;
}
const REM_PREFIX = `${RECORD_ID_PREFIX.REMEDIATION}_`;
/** The migration cursor lives in the ACTOR_LINK family (so delete-all and TTL cover it) under a dotted id that no v1 link or slot link can have; it holds a list cursor only, never an identity. */
export const CURSOR_ID = 'mig1.cursor';
const cursorKey = (): string => actorLinkKey(CURSOR_ID);
interface Cursor { readonly m: typeof ATTRIBUTION_BINDING_ID; readonly c: string | null; readonly examined: number; readonly migrated: number; readonly alreadyBound: number; readonly skipped: Readonly<Record<string, number>>; readonly outOfScope: number }
const START: Cursor = Object.freeze({ m: ATTRIBUTION_BINDING_ID, c: null, examined: 0, migrated: 0, alreadyBound: 0, skipped: {}, outOfScope: 0 });
const readCursor = async (kv: KvStore): Promise<Cursor> => {
  const v = await kv.get(cursorKey()); if (v === undefined || v === null) return START;
  const o = v as Partial<Cursor>; return o && o.m === ATTRIBUTION_BINDING_ID && typeof o.examined === 'number' && typeof o.migrated === 'number' && (o.c === null || typeof o.c === 'string') && o.skipped && typeof o.skipped === 'object' ? (o as Cursor) : START;
};
const writeCursor = (kv: KvStore, c: Cursor): Promise<void> => kv.set(cursorKey(), c, { ttl: ttlFor('ACTOR_LINK') });

async function loadRecord(store: GovernanceStore, id: string): Promise<GovernanceRecord | 'ABSENT' | 'UNREADABLE'> {
  const cell = await store.get(recordKey('REMEDIATION', id)); if (!cell) return 'ABSENT';
  let raw: unknown; try { raw = JSON.parse(cell.value); } catch { return 'UNREADABLE'; }
  const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS }); return v.ok && v.value.recordId === id ? v.value : 'UNREADABLE';
}
const commitmentOfEvent = (r: GovernanceRecord): string | null => { const c = (r.payload as { attributionCommitment?: unknown }).attributionCommitment; return typeof c === 'string' ? c : null; };

type Outcome = 'MIGRATED' | 'ALREADY_BOUND' | 'ERASED_DURING' | `SKIP:${string}`;
async function migrateOne(p: MigrationPorts, id: string): Promise<Outcome> {
  const rec = await loadRecord(p.store, id);
  if (rec === 'ABSENT') return 'SKIP:RECORD_ABSENT'; if (rec === 'UNREADABLE') return 'SKIP:RECORD_UNREADABLE';
  const v1 = await p.links.get(id);   // validated; null = absent or malformed
  if (rec.actor.kind !== 'PSEUDONYM') { if (v1 !== null || (await p.slots.get(id, HIST_SLOT)) !== null) { await p.slots.tombstone(id, HIST_SLOT); await p.links.erase(id); return 'ERASED_DURING'; } return 'ALREADY_BOUND'; }   // a record without a person keeps no mapping and is never re-attributed
  const ctx = histCtx(p.scopeDigest, id); const commitment = commitmentOfEvent(rec);
  const bound = await p.slots.get(id, HIST_SLOT);
  if (bound === 'UNREADABLE') return 'SKIP:BOUND_LINK_INVALID';
  if (bound !== null && 'erased' in bound) { if (v1 !== null) await p.links.erase(id); return 'ALREADY_BOUND'; }   // an erased slot is never re-attributed: the stale v1 link goes
  const b: BoundLink | null = bound === null || 'erased' in bound ? null : bound;
  if (v1 === null) return b !== null ? 'ALREADY_BOUND' : 'SKIP:V1_LINK_UNREADABLE';
  const m = v1LinkMatchesRecord(v1, rec, commitment); if (!('link' in m)) return `SKIP:${m.code}`;
  let keyReadFailed = false;
  let key = await p.keys.get(m.link.actorRef).catch(() => { keyReadFailed = true; return null; });
  if (b !== null) {   // a bound cell exists: only a sealed, verifying one may finish the migration; never overwritten
    if (b.actorRef !== m.link.actorRef || b.nonce !== m.link.nonce || b.purpose !== HIST_PURPOSE) return 'SKIP:BOUND_LINK_INVALID';
    if (b.mac !== null) { if (keyReadFailed) return 'SKIP:BINDING_KEY_UNAVAILABLE'; if (verifyBoundAttribution(ctx, rec.contentHash, commitment as string, b, key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID'; await p.links.erase(id); await p.afterStep?.('V1_DISPOSED'); return 'ALREADY_BOUND'; }
  } else {
    try { key = await p.keys.getOrCreate(m.link.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; }
    const fresh: BoundLink = Object.freeze({ v: 2, recordId: id, slotId: HIST_SLOT, actorRef: m.link.actorRef, nonce: m.link.nonce, purpose: HIST_PURPOSE, mac: null });
    await p.slots.put(fresh); await p.afterStep?.('BOUND_WRITTEN');
  }
  if (key === null) { try { key = await p.keys.getOrCreate(m.link.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; } }
  const cur = await p.slots.get(id, HIST_SLOT);
  if (cur !== null && cur !== 'UNREADABLE' && 'erased' in cur) { await p.links.erase(id); return 'ERASED_DURING'; }   // an erasure tombstoned the slot while the migration ran: it stands, the v1 link goes
  if (cur === null || cur === 'UNREADABLE' || 'erased' in cur) return 'SKIP:BOUND_LINK_INVALID';
  // erasure DURING the migration: re-read the record; a record whose person was removed gets a tombstone (no seal, no link), and the v1 link is disposed
  const again = await loadRecord(p.store, id);
  if (again === 'ABSENT' || again === 'UNREADABLE' || again.actor.kind !== 'PSEUDONYM' || again.actor.ref !== m.link.actorRef || !(await p.allowed())) {
    if (again !== 'ABSENT' && again !== 'UNREADABLE' && again.actor.kind !== 'PSEUDONYM') { await p.slots.tombstone(id, HIST_SLOT); await p.links.erase(id); return 'ERASED_DURING'; }
    return 'SKIP:DEFERRED_RECHECK';
  }
  const sealed = await p.slots.seal(sealLink(key, ctx, rec.contentHash, cur)); if (sealed === 'REFUSED') return 'SKIP:BOUND_LINK_INVALID';
  await p.afterStep?.('BOUND_SEALED');
  const after = await p.slots.get(id, HIST_SLOT);
  if (verifyBoundAttribution(ctx, rec.contentHash, commitment as string, after, key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID';
  await p.links.erase(id); await p.afterStep?.('V1_DISPOSED');
  return 'MIGRATED';
}

/** ONE bounded invocation. Idempotent; safe to call repeatedly (a completed pass restarts from the beginning on the next call so late-written v1 links are found). */
export async function runAttributionMigration(p: MigrationPorts): Promise<MigrationReport & { blocked: 'ERASURE_OPEN' | null }> {
  const pending = (c: Cursor, passComplete: boolean, blocked: 'ERASURE_OPEN' | null): MigrationReport & { blocked: 'ERASURE_OPEN' | null } => {
    const skippedN = Object.values(c.skipped).reduce((a, b) => a + b, 0);
    const done = passComplete && skippedN === 0;
    return { status: done ? 'COMPLETE' : 'MIGRATION_PENDING', nextAction: done ? null : passComplete ? 'RESOLVE_SKIPPED_LINKS' : 'RESUME_MIGRATION', examined: c.examined, migrated: c.migrated, alreadyBound: c.alreadyBound, skipped: c.skipped, outOfScope: c.outOfScope, passComplete, blocked };
  };
  let cur = await readCursor(p.kv); const initial = JSON.stringify(cur);
  if (!(await p.allowed())) return pending(cur, false, 'ERASURE_OPEN');
  const budget = Math.max(1, Math.min(p.maxLinks ?? 40, 200)); let n = 0, passComplete = false;
  const skipped: Record<string, number> = { ...cur.skipped }; let { examined, migrated, alreadyBound, outOfScope } = cur;
  let listCursor = cur.c;
  while (n < budget) {
    const pg = await p.kv.list(KEY_FAMILIES.ACTOR_LINK.prefix, listCursor, Math.max(1, Math.min(50, budget - n)));
    for (const k of pg.keys) {
      const id = k.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length); if (id.includes('.')) continue;   // slot links and the cursor cell are not v1 links
      examined++; n++;
      if (!id.startsWith(REM_PREFIX)) { outOfScope++; continue; }
      let o: Outcome; try { o = await migrateOne(p, id); } catch (e) { if (e instanceof Error && e.message.startsWith('TEST_KILL')) throw e; o = 'SKIP:STEP_FAILED'; }
      if (o === 'MIGRATED') migrated++; else if (o === 'ALREADY_BOUND' || o === 'ERASED_DURING') alreadyBound++; else { const code = o.slice(5); skipped[code] = (skipped[code] ?? 0) + 1; }
    }
    listCursor = pg.nextCursor;
    if (listCursor === null) { passComplete = true; break; }
    cur = { m: ATTRIBUTION_BINDING_ID, c: listCursor, examined, migrated, alreadyBound, skipped, outOfScope }; await writeCursor(p.kv, cur);
  }
  const final: Cursor = { m: ATTRIBUTION_BINDING_ID, c: passComplete ? null : listCursor, examined, migrated, alreadyBound, skipped, outOfScope };
  if (passComplete) { const rep = pending(final, true, null); if (initial !== JSON.stringify(START)) await writeCursor(p.kv, START); return rep; }   // an idle pass writes NOTHING (root cause of cursor recreation after delete-all and of idle-pump writes: the restart cursor was rewritten on every pass)
  await writeCursor(p.kv, final); return pending(final, false, null);
}
