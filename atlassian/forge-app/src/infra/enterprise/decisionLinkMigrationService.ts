/**
 * R77 C3: migration of the v1 actor links of ONE record family, DECISION (`dec_...`), to the keyed, bound, link-first scheme (domain/enterprise/attributionMigration.ts, ACT slot). No Forge import.
 * Same guarantees as the remediation migration (attributionMigrationService.ts): VERSIONED (cursor `mig2.cursor`), BOUNDED (maxLinks, default 40, max 200), RESUMABLE (cursor persisted per page),
 * WRITE-AHEAD / IDEMPOTENT (unsealed bound cell written first, sealed, verified; the v1 link is deleted ONLY after the bound link verifies; a re-run converges), MIGRATION_PENDING is never success,
 * HOSTILE (a v1 link that does not match its record is never bound; a bound cell is never overwritten; an erased record or slot gets/keeps a tombstone: no resurrection; an open erasure job defers the pass).
 * Run by the maintenance step ONLY when ENTERPRISE_ATTRIBUTION_MIGRATION is exactly ON (default OFF; owner-gated). A migration SEALS a legacy link from now on (SEALING_BASIS); it never proves the legacy link was authentic when written.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { RECORD_ID_PREFIX, validateGovernanceRecord, type GovernanceRecord, type RecordKind } from '../../domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import { KEY_FAMILIES, actorLinkKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { sealLink, type BoundLink } from '../../domain/enterprise/attributionBinding';
import { validatePolicyVersion } from '../../domain/enterprise/policyVersion';
import { VERIFICATION_POLICY_ID } from '../../domain/enterprise/verificationPolicy';
import { ACT_SLOT, HIST_PURPOSE, ATTRIBUTION_BINDING_ID, SEALING_BASIS, actCtx, v1RecordLinkMatches, verifyBoundRecordActor, type MigrationReport } from '../../domain/enterprise/attributionMigration';
import type { ActorLinkStore } from './actorLinkStore';
import type { BindingKeyStore, SlotLinkStore } from './attributionStore';
/** A binding-key read that fails is treated as "no key yet": every caller then calls getOrCreate, and a failure there is returned as SKIP:BINDING_KEY_UNAVAILABLE. */
async function peekKey<K>(keys: { get(ref: string): Promise<K | null | undefined> }, ref: string): Promise<K | null> {
  try { return (await keys.get(ref)) ?? null; } catch {
    // AUDIT-ALLOW: an unreadable binding key is treated as absent; the caller then calls getOrCreate and returns SKIP:BINDING_KEY_UNAVAILABLE on failure
    return null;
  }
}

export interface DecisionMigrationPorts {
  readonly store: GovernanceStore; readonly kv: KvStore; readonly links: ActorLinkStore; readonly slots: SlotLinkStore; readonly keys: BindingKeyStore;
  readonly scopeDigest: string;
  readonly allowed: () => Promise<boolean>;
  readonly maxLinks?: number;
  /** Test hook: throws between steps to prove interrupted-migration recovery. Production: absent. */
  readonly afterStep?: (step: 'BOUND_WRITTEN' | 'BOUND_SEALED' | 'V1_DISPOSED') => Promise<void> | void;
}
/** Record families whose v1 links this service migrates (one family per R77 commit; the cursor of each family is its own cell). */
export const MIGRATABLE_FAMILIES: readonly RecordKind[] = Object.freeze(['DECISION', 'APPROVAL', 'EXCEPTION', 'VERIFICATION', 'POLICY_EVAL'] as RecordKind[]);
export const DECISION_CURSOR_ID = 'mig2.cursor';
export const cursorIdOf = (kind: RecordKind): string => (kind === 'DECISION' ? DECISION_CURSOR_ID : `mig2.${RECORD_ID_PREFIX[kind]}`);
const cursorKey = (cursorId: string): string => actorLinkKey(cursorId);
interface Cursor { readonly m: typeof ATTRIBUTION_BINDING_ID; readonly c: string | null; readonly examined: number; readonly migrated: number; readonly alreadyBound: number; readonly skipped: Readonly<Record<string, number>> }
const START: Cursor = Object.freeze({ m: ATTRIBUTION_BINDING_ID, c: null, examined: 0, migrated: 0, alreadyBound: 0, skipped: {} });
const readCursor = async (kv: KvStore, cursorId: string): Promise<Cursor> => {
  const v = await kv.get(cursorKey(cursorId)); if (v === undefined || v === null) return START;
  const o = v as Partial<Cursor>; return o && o.m === ATTRIBUTION_BINDING_ID && typeof o.examined === 'number' && typeof o.migrated === 'number' && (o.c === null || typeof o.c === 'string') && o.skipped && typeof o.skipped === 'object' ? (o as Cursor) : START;
};
const writeCursor = (kv: KvStore, cursorId: string, c: Cursor): Promise<void> => kv.set(cursorKey(cursorId), c, { ttl: ttlFor('ACTOR_LINK') });

/** POLICY_EVAL records (policy-upgrade decisions) live in the plain KvStore (policyUpgradeService.putOnce, an erased one is rewritten as a canonical JSON string); every other migratable family lives in the governance store. */
const KV_RESIDENT: readonly RecordKind[] = ['POLICY_EVAL'];
async function loadRecord(p: Pick<DecisionMigrationPorts, 'store' | 'kv'>, kind: RecordKind, id: string): Promise<GovernanceRecord | 'ABSENT' | 'UNREADABLE'> {
  let raw: unknown;
  if (KV_RESIDENT.includes(kind)) { const v = await p.kv.get(recordKey(kind, id)); if (v === undefined || v === null) return 'ABSENT'; try { raw = typeof v === 'string' ? JSON.parse(v) : v; } catch { return 'UNREADABLE'; } }
  else { const cell = await p.store.get(recordKey(kind, id)); if (!cell) return 'ABSENT'; try { raw = JSON.parse(cell.value); } catch { return 'UNREADABLE'; } }
  const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS }); return v.ok && v.value.recordId === id ? v.value : 'UNREADABLE';
}
type Outcome = 'MIGRATED' | 'ALREADY_BOUND' | 'ERASED_DURING' | `SKIP:${string}`;
async function migrateOne(p: DecisionMigrationPorts, kind: RecordKind, id: string): Promise<Outcome> {
  const rec = await loadRecord(p, kind, id);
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
  let key = await peekKey(p.keys, m.link.actorRef);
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
  const again = await loadRecord(p, kind, id);   // erasure DURING the migration: re-read the record before sealing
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

export type FamilyPassReport = MigrationReport & { blocked: 'ERASURE_OPEN' | null; readonly sealing: typeof SEALING_BASIS };
/**
 * The ONE bounded, resumable pass shared by every link family (record kinds and the verification-policy change links). Idempotent; a completed pass restarts from the beginning on the next call so late-written v1 links are found.
 * `migrate` decides one v1 link; the driver owns the budget, the cursor, the erasure deferral and the report. A report NEVER claims historical authenticity: `sealing` states what a migration is.
 */
async function runFamilyPass(p: Pick<DecisionMigrationPorts, 'kv' | 'allowed' | 'maxLinks'>, cursorId: string, idPrefix: string, migrate: (id: string) => Promise<Outcome>): Promise<FamilyPassReport> {
  const report = (c: Cursor, passComplete: boolean, blocked: 'ERASURE_OPEN' | null): FamilyPassReport => {
    const skippedN = Object.values(c.skipped).reduce((a, b) => a + b, 0); const done = passComplete && skippedN === 0;
    return { status: done ? 'COMPLETE' : 'MIGRATION_PENDING', nextAction: done ? null : passComplete ? 'RESOLVE_SKIPPED_LINKS' : 'RESUME_MIGRATION', examined: c.examined, migrated: c.migrated, alreadyBound: c.alreadyBound, skipped: c.skipped, outOfScope: 0, passComplete, blocked, sealing: SEALING_BASIS };
  };
  let cur = await readCursor(p.kv, cursorId); const initial = JSON.stringify(cur);
  if (!(await p.allowed())) return report(cur, false, 'ERASURE_OPEN');
  const budget = Math.max(1, Math.min(p.maxLinks ?? 40, 200)); let n = 0, passComplete = false;
  const skipped: Record<string, number> = { ...cur.skipped }; let { examined, migrated, alreadyBound } = cur; let listCursor = cur.c;
  while (n < budget) {
    const pg = await p.kv.list(KEY_FAMILIES.ACTOR_LINK.prefix, listCursor, Math.max(1, Math.min(50, budget - n)));
    for (const k of pg.keys) {
      const id = k.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length); if (id.includes('.')) continue;   // slot links and cursor cells are not v1 links
      n++; if (!id.startsWith(idPrefix)) continue;   // other families: not this pass (neither counted nor touched)
      examined++;
      let o: Outcome; try { o = await migrate(id); } catch (e) { if (e instanceof Error && e.message.startsWith('TEST_KILL')) throw e; o = 'SKIP:STEP_FAILED'; }
      if (o === 'MIGRATED') migrated++; else if (o === 'ALREADY_BOUND' || o === 'ERASED_DURING') alreadyBound++; else { const code = o.slice(5); skipped[code] = (skipped[code] ?? 0) + 1; }
    }
    listCursor = pg.nextCursor;
    if (listCursor === null) { passComplete = true; break; }
    cur = { m: ATTRIBUTION_BINDING_ID, c: listCursor, examined, migrated, alreadyBound, skipped }; await writeCursor(p.kv, cursorId, cur);
  }
  const final: Cursor = { m: ATTRIBUTION_BINDING_ID, c: passComplete ? null : listCursor, examined, migrated, alreadyBound, skipped };
  if (passComplete) { const rep = report(final, true, null); if (initial !== JSON.stringify(START)) await writeCursor(p.kv, cursorId, START); return rep; }
  await writeCursor(p.kv, cursorId, final); return report(final, false, null);
}

/** ONE bounded invocation of one record family's migration. */
export async function runRecordLinkMigration(p: DecisionMigrationPorts, kind: RecordKind): Promise<FamilyPassReport> {
  if (!MIGRATABLE_FAMILIES.includes(kind)) throw new Error('FAMILY_NOT_MIGRATABLE');
  return runFamilyPass(p, cursorIdOf(kind), `${RECORD_ID_PREFIX[kind]}_`, (id) => migrateOne(p, kind, id));
}

/** The DECISION family (R77 C3). */
export const runDecisionLinkMigration = (p: DecisionMigrationPorts) => runRecordLinkMigration(p, 'DECISION');

// ---- R77 ATTR: the customer verification-policy change links (`vpc_<hash32 of the policy version>`) ---------------------------------------------------
export const VPC_CURSOR_ID = 'mig2.vpc';
export interface PolicyChangeMigrationPorts { readonly kv: KvStore; readonly links: ActorLinkStore; readonly slots: SlotLinkStore; readonly keys: BindingKeyStore; readonly scopeDigest: string; readonly allowed: () => Promise<boolean>; readonly maxLinks?: number; readonly afterStep?: DecisionMigrationPorts['afterStep'] }
/** Finds the stored verification-policy version whose content hash the link id names (bounded scan of the immutable, create-only version keys). */
async function versionOfChangeLink(kv: KvStore, id: string): Promise<{ contentHash: string } | null> {
  const want = id.slice('vpc_'.length); let cursor: string | null = null, seen = 0;
  do {
    const pg = await kv.list(`${KEY_FAMILIES.POLICY_VERSION.prefix}${VERIFICATION_POLICY_ID}:`, cursor, 50);
    for (const k of pg.keys) { seen++; const v = validatePolicyVersion(await kv.get(k)); if (v.ok && v.value.policyId === VERIFICATION_POLICY_ID && v.value.contentHash.slice(0, 32) === want) return { contentHash: v.value.contentHash }; }
    cursor = pg.nextCursor;
  } while (cursor !== null && seen < 1000);
  return null;
}
async function migrateChangeLink(p: PolicyChangeMigrationPorts, id: string): Promise<Outcome> {
  const v1 = await p.links.get(id); const bound = await p.slots.get(id, ACT_SLOT);
  if (bound === 'UNREADABLE') return 'SKIP:BOUND_LINK_INVALID';
  if (bound !== null && 'erased' in bound) { if (v1 !== null) await p.links.erase(id); return 'ALREADY_BOUND'; }   // an erased slot is never re-attributed: no resurrection
  if (v1 === null) return bound !== null ? 'ALREADY_BOUND' : 'SKIP:V1_LINK_UNREADABLE';
  if (v1.recordId !== id) return 'SKIP:LINK_FOR_OTHER_RECORD';
  const ver = await versionOfChangeLink(p.kv, id); if (ver === null) return 'SKIP:VERSION_ABSENT';   // an orphan (interrupted propose) or expired version: nothing to seal it to
  const ctx = actCtx(p.scopeDigest, id); const b = bound as BoundLink | null; let key = await peekKey(p.keys, v1.actorRef);
  if (b !== null) {
    if (b.actorRef !== v1.actorRef || b.nonce !== v1.nonce || b.purpose !== HIST_PURPOSE) return 'SKIP:BOUND_LINK_INVALID';
    if (b.mac !== null) { if (verifyBoundRecordActor(ctx, ver.contentHash, b, key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID'; await p.links.erase(id); await p.afterStep?.('V1_DISPOSED'); return 'ALREADY_BOUND'; }
  } else {
    if (!(await p.allowed())) return 'SKIP:DEFERRED_RECHECK';
    try { key = await p.keys.getOrCreate(v1.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; }
    await p.slots.put(Object.freeze({ v: 2, recordId: id, slotId: ACT_SLOT, actorRef: v1.actorRef, nonce: v1.nonce, purpose: HIST_PURPOSE, mac: null }) as BoundLink); await p.afterStep?.('BOUND_WRITTEN');
  }
  if (key === null) { try { key = await p.keys.getOrCreate(v1.actorRef); } catch { return 'SKIP:BINDING_KEY_UNAVAILABLE'; } }
  const cur = await p.slots.get(id, ACT_SLOT);
  if (cur !== null && cur !== 'UNREADABLE' && 'erased' in cur) { await p.links.erase(id); return 'ERASED_DURING'; }   // erased while the migration ran: the tombstone stands
  if (cur === null || cur === 'UNREADABLE' || !(await p.allowed()) || (await p.links.get(id)) === null) return 'SKIP:DEFERRED_RECHECK';   // the v1 link vanished (erasure): never seal
  if ((await p.slots.seal(sealLink(key, ctx, ver.contentHash, cur as BoundLink))) === 'REFUSED') return 'SKIP:BOUND_LINK_INVALID';
  await p.afterStep?.('BOUND_SEALED');
  if (verifyBoundRecordActor(ctx, ver.contentHash, await p.slots.get(id, ACT_SLOT), key).state !== 'ATTRIBUTED') return 'SKIP:BOUND_LINK_INVALID';
  await p.links.erase(id); await p.afterStep?.('V1_DISPOSED'); return 'MIGRATED';
}
/** ONE bounded invocation of the verification-policy change-link migration (default OFF in the maintenance step). */
export const runPolicyChangeLinkMigration = (p: PolicyChangeMigrationPorts): Promise<FamilyPassReport> => runFamilyPass(p, VPC_CURSOR_ID, 'vpc_', (id) => migrateChangeLink(p, id));
