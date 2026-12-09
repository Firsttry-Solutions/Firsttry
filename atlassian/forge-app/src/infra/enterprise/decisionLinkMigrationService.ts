/**
 * R77 C3: migration of the v1 actor links of ONE record family, DECISION (`dec_...`), to the keyed, bound, link-first scheme (domain/enterprise/attributionMigration.ts, ACT slot). No Forge import.
 * Same guarantees as the remediation migration (attributionMigrationService.ts): VERSIONED (cursor `mig2.cursor`), BOUNDED (maxLinks, default 40, max 200), RESUMABLE (cursor persisted per page),
 * WRITE-AHEAD / IDEMPOTENT (unsealed bound cell written first, sealed, verified; the v1 link is deleted ONLY after the bound link verifies; a re-run converges), MIGRATION_PENDING is never success,
 * HOSTILE (a v1 link that does not match its record is never bound; a bound cell is never overwritten; an erased record or slot gets/keeps a tombstone: no resurrection; an open erasure job defers the pass).
 * Not wired into the scheduled maintenance step: running it on live data is an owner-gated action.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { RECORD_ID_PREFIX, validateGovernanceRecord, type GovernanceRecord, type RecordKind } from '../../domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import { KEY_FAMILIES, actorLinkKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { sealLink, type BoundLink } from '../../domain/enterprise/attributionBinding';
import { ACT_SLOT, HIST_PURPOSE, ATTRIBUTION_BINDING_ID, actCtx, v1RecordLinkMatches, verifyBoundRecordActor, type MigrationReport } from '../../domain/enterprise/attributionMigration';
import type { ActorLinkStore } from './actorLinkStore';
import type { BindingKeyStore, SlotLinkStore } from './attributionStore';

export interface DecisionMigrationPorts {
  readonly store: GovernanceStore; readonly kv: KvStore; readonly links: ActorLinkStore; readonly slots: SlotLinkStore; readonly keys: BindingKeyStore;
  readonly scopeDigest: string;
  readonly allowed: () => Promise<boolean>;
  readonly maxLinks?: number;
  /** Test hook: throws between steps to prove interrupted-migration recovery. Production: absent. */
  readonly afterStep?: (step: 'BOUND_WRITTEN' | 'BOUND_SEALED' | 'V1_DISPOSED') => Promise<void> | void;
}
/** Record families whose v1 links this service migrates (one family per R77 commit; the cursor of each family is its own cell). */
export const MIGRATABLE_FAMILIES: readonly RecordKind[] = Object.freeze(['DECISION', 'APPROVAL', 'EXCEPTION', 'VERIFICATION'] as RecordKind[]);
export const DECISION_CURSOR_ID = 'mig2.cursor';
export const cursorIdOf = (kind: RecordKind): string => (kind === 'DECISION' ? DECISION_CURSOR_ID : `mig2.${RECORD_ID_PREFIX[kind]}`);
const cursorKey = (kind: RecordKind): string => actorLinkKey(cursorIdOf(kind));
interface Cursor { readonly m: typeof ATTRIBUTION_BINDING_ID; readonly c: string | null; readonly examined: number; readonly migrated: number; readonly alreadyBound: number; readonly skipped: Readonly<Record<string, number>> }
const START: Cursor = Object.freeze({ m: ATTRIBUTION_BINDING_ID, c: null, examined: 0, migrated: 0, alreadyBound: 0, skipped: {} });
const readCursor = async (kv: KvStore, kind: RecordKind): Promise<Cursor> => {
  const v = await kv.get(cursorKey(kind)); if (v === undefined || v === null) return START;
  const o = v as Partial<Cursor>; return o && o.m === ATTRIBUTION_BINDING_ID && typeof o.examined === 'number' && typeof o.migrated === 'number' && (o.c === null || typeof o.c === 'string') && o.skipped && typeof o.skipped === 'object' ? (o as Cursor) : START;
};
const writeCursor = (kv: KvStore, kind: RecordKind, c: Cursor): Promise<void> => kv.set(cursorKey(kind), c, { ttl: ttlFor('ACTOR_LINK') });

async function loadRecord(store: GovernanceStore, kind: RecordKind, id: string): Promise<GovernanceRecord | 'ABSENT' | 'UNREADABLE'> {
  const cell = await store.get(recordKey(kind, id)); if (!cell) return 'ABSENT';
  let raw: unknown; try { raw = JSON.parse(cell.value); } catch { return 'UNREADABLE'; }
  const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS }); return v.ok && v.value.recordId === id ? v.value : 'UNREADABLE';
}
type Outcome = 'MIGRATED' | 'ALREADY_BOUND' | 'ERASED_DURING' | `SKIP:${string}`;
async function migrateOne(p: DecisionMigrationPorts, kind: RecordKind, id: string): Promise<Outcome> {
  const rec = await loadRecord(p.store, kind, id);
  if (rec === 'ABSENT') return 'SKIP:RECORD_ABSENT'; if (rec === 'UNREADABLE') return 'SKIP:RECORD_UNREADABLE';
  const v1 = await p.links.get(id);
  if (rec.actor.kind !== 'PSEUDONYM') { if (v1 !== null || (await p.slots.get(id, ACT_SLOT)) !== null) { await p.slots.tombstone(id, ACT_SLOT); await p.links.erase(id); return 'ERASED_DURING'; } return 'ALREADY_BOUND'; }   // an unattributed record never gets a link
  const ctx = actCtx(p.scopeDigest, id);
  const bound = await p.slots.get(id, ACT_SLOT);
  if (bound === 'UNREADABLE') return 'SKIP:BOUND_LINK_INVALID';
  if (bound !== null && 'erased' in bound) { if (v1 !== null) await p.links.erase(id); return 'ALREADY_BOUND'; }   // an erased slot is never re-attributed
  const b = bound as BoundLink | null;
  if (v1 === null) return b !== null ? 'ALREADY_BOUND' : 'SKIP:V1_LINK_UNREADABLE';
  const m = v1RecordLinkMatches(v1, rec); if (!('link' in m)) return `SKIP:${m.code}`;
  let key = await p.keys.get(m.link.actorRef).catch(() => null);
  if (b !== null) {
    if (b.actorRef !== m.link.actorRef || b.nonce !== m.link.nonce || b.purpose !== HIST_PURPOSE) return 'SKIP:BOUND_LINK_INVALID';
    if (b.mac !== null) { if (verifyBoundRecordActor(ctx, rec.contentHash, b, key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID'; await p.links.erase(id); await p.afterStep?.('V1_DISPOSED'); return 'ALREADY_BOUND'; }
  } else {
    try { key = await p.keys.getOrCreate(m.link.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; }
    const fresh: BoundLink = Object.freeze({ v: 2, recordId: id, slotId: ACT_SLOT, actorRef: m.link.actorRef, nonce: m.link.nonce, purpose: HIST_PURPOSE, mac: null });
    await p.slots.put(fresh); await p.afterStep?.('BOUND_WRITTEN');
  }
  if (key === null) { try { key = await p.keys.getOrCreate(m.link.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; } }
  const cur = await p.slots.get(id, ACT_SLOT);
  if (cur !== null && cur !== 'UNREADABLE' && 'erased' in cur) { await p.links.erase(id); return 'ERASED_DURING'; }   // an erasure tombstoned the slot while the migration ran: it stands
  if (cur === null || cur === 'UNREADABLE' || 'erased' in cur) return 'SKIP:BOUND_LINK_INVALID';
  const again = await loadRecord(p.store, kind, id);   // erasure DURING the migration: re-read the record before sealing
  if (again === 'ABSENT' || again === 'UNREADABLE' || again.actor.kind !== 'PSEUDONYM' || again.actor.ref !== m.link.actorRef || !(await p.allowed())) {
    if (again !== 'ABSENT' && again !== 'UNREADABLE' && again.actor.kind !== 'PSEUDONYM') { await p.slots.tombstone(id, ACT_SLOT); await p.links.erase(id); return 'ERASED_DURING'; }
    return 'SKIP:DEFERRED_RECHECK';
  }
  const sealed = await p.slots.seal(sealLink(key, ctx, rec.contentHash, cur)); if (sealed === 'REFUSED') return 'SKIP:BOUND_LINK_INVALID';
  await p.afterStep?.('BOUND_SEALED');
  if (verifyBoundRecordActor(ctx, rec.contentHash, await p.slots.get(id, ACT_SLOT), key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID';
  await p.links.erase(id); await p.afterStep?.('V1_DISPOSED');
  return 'MIGRATED';
}

/** ONE bounded invocation of the DECISION-family migration. Idempotent; a completed pass restarts from the beginning on the next call so late-written v1 links are found. */
export async function runRecordLinkMigration(p: DecisionMigrationPorts, kind: RecordKind): Promise<MigrationReport & { blocked: 'ERASURE_OPEN' | null }> {
  const report = (c: Cursor, passComplete: boolean, blocked: 'ERASURE_OPEN' | null): MigrationReport & { blocked: 'ERASURE_OPEN' | null } => {
    const skippedN = Object.values(c.skipped).reduce((a, b) => a + b, 0); const done = passComplete && skippedN === 0;
    return { status: done ? 'COMPLETE' : 'MIGRATION_PENDING', nextAction: done ? null : passComplete ? 'RESOLVE_SKIPPED_LINKS' : 'RESUME_MIGRATION', examined: c.examined, migrated: c.migrated, alreadyBound: c.alreadyBound, skipped: c.skipped, outOfScope: 0, passComplete, blocked };
  };
  if (!MIGRATABLE_FAMILIES.includes(kind)) throw new Error('FAMILY_NOT_MIGRATABLE');
  const prefix = `${RECORD_ID_PREFIX[kind]}_`; let cur = await readCursor(p.kv, kind); const initial = JSON.stringify(cur);
  if (!(await p.allowed())) return report(cur, false, 'ERASURE_OPEN');
  const budget = Math.max(1, Math.min(p.maxLinks ?? 40, 200)); let n = 0, passComplete = false;
  const skipped: Record<string, number> = { ...cur.skipped }; let { examined, migrated, alreadyBound } = cur; let listCursor = cur.c;
  while (n < budget) {
    const pg = await p.kv.list(KEY_FAMILIES.ACTOR_LINK.prefix, listCursor, Math.max(1, Math.min(50, budget - n)));
    for (const k of pg.keys) {
      const id = k.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length); if (id.includes('.')) continue;   // slot links and cursor cells are not v1 links
      n++; if (!id.startsWith(prefix)) continue;   // other families: not this pass (neither counted nor touched)
      examined++;
      let o: Outcome; try { o = await migrateOne(p, kind, id); } catch (e) { if (e instanceof Error && e.message.startsWith('TEST_KILL')) throw e; o = 'SKIP:STEP_FAILED'; }
      if (o === 'MIGRATED') migrated++; else if (o === 'ALREADY_BOUND' || o === 'ERASED_DURING') alreadyBound++; else { const code = o.slice(5); skipped[code] = (skipped[code] ?? 0) + 1; }
    }
    listCursor = pg.nextCursor;
    if (listCursor === null) { passComplete = true; break; }
    cur = { m: ATTRIBUTION_BINDING_ID, c: listCursor, examined, migrated, alreadyBound, skipped }; await writeCursor(p.kv, kind, cur);
  }
  const final: Cursor = { m: ATTRIBUTION_BINDING_ID, c: passComplete ? null : listCursor, examined, migrated, alreadyBound, skipped };
  if (passComplete) { const rep = report(final, true, null); if (initial !== JSON.stringify(START)) await writeCursor(p.kv, kind, START); return rep; }
  await writeCursor(p.kv, kind, final); return report(final, false, null);
}

/** The DECISION family (R77 C3). */
export const runDecisionLinkMigration = (p: DecisionMigrationPorts) => runRecordLinkMigration(p, 'DECISION');
