/**
 * R76 complete identity erasure (owner decision a): erases ONE pseudonym (or every pseudonym, `actorRef: null`) from the operational remediation ledger AND every formal record, through ports.
 *  1. Operational ledger (family rdl:, every cell: per-item `rvw_` cells, the authoritative finding-scope `fsc_` cells, inherited/seed cells): TaskLink.confirmedByRef -> null, one conditional write
 *     per cell on the exact version read (a concurrent saver gets VERSION_CONFLICT and reloads the scrubbed cell; the eraser retries). Scrubbing the SOURCE is what prevents restoration: the service
 *     seeds a shared cell from a per-item cell and derives not-yet-anchored history events from the ledger, so a ref left in any ledger cell would be re-introduced. There is no tombstone to keep.
 *  2. Formal records (every record family incl. REMEDIATION history, DECISION, APPROVAL, EXCEPTION, VERIFICATION): actor PSEUDONYM -> NONE via eraseActorAttribution (actor is outside the content hash).
 *  3. Actor links (incl. orphan links left by an interrupted bind): deleted.
 * Order is ledger, records, links: an interruption leaves nothing that can re-derive the identity, and a re-run completes (every step is idempotent). A residual check re-reads each ledger cell and
 * reports (never hides) any occurrence of the ref that the scrub did not remove. NOT covered: see docs/enterprise/REMEDIATION_HISTORY.md (campaign assignee/approver refs inside hashed payloads, platform logs, backups).
 */
import { RECORD_KINDS, validateGovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { canonicalJson } from '../../domain/enterprise/canonical';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { LinkLedger } from '../../domain/enterprise/remediationDiscovery/types';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import type { ActorLinkStore } from './actorLinkStore';
import { eraseActorAttribution } from './actorErasure';

export interface ActorErasureReport {
  ledgerCellsScrubbed: number; ledgerCellsUnreadable: number; ledgerResidual: number; recordsUnattributed: number; linksRemoved: number; conflicts: number; audit: AuditEvent[];
}
const PAGE = 50, ATTEMPTS = 4;
async function* keysOf(kv: Pick<KvStore, 'list'>, prefix: string): AsyncGenerator<string> {
  let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, PAGE); for (const k of pg.keys) yield k; cursor = pg.nextCursor; } while (cursor !== null);
}
/** Pure: the ledger with `confirmedByRef` cleared where it names the target (null target = every ref). */
export function scrubLedgerActor(l: LinkLedger, actorRef: string | null): { ledger: LinkLedger; changed: number } {
  let changed = 0;
  const links = l.links.map(k => (k.confirmedByRef !== null && k.confirmedByRef !== undefined && (actorRef === null || k.confirmedByRef === actorRef) ? (changed++, { ...k, confirmedByRef: null }) : k));
  return { ledger: changed === 0 ? l : { ...l, links }, changed };
}

export async function eraseActorEverywhere(deps: { store: GovernanceStore; kv: Pick<KvStore, 'list'>; links: ActorLinkStore; nowMs: number }, target: { actorRef: string | null }): Promise<ActorErasureReport> {
  const ref = target.actorRef;
  if (ref !== null && !/^ap1_[0-9a-f]{16}$/.test(ref)) throw new Error('ACTOR_REF_INVALID');
  const rep: ActorErasureReport = { ledgerCellsScrubbed: 0, ledgerCellsUnreadable: 0, ledgerResidual: 0, recordsUnattributed: 0, linksRemoved: 0, conflicts: 0, audit: [] };
  // 1. operational ledger cells
  for await (const key of keysOf(deps.kv, KEY_FAMILIES.REMEDIATION_LINK.prefix)) {
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const cell = await deps.store.get(key); if (!cell) break;
      let l: LinkLedger; try { l = JSON.parse(cell.value) as LinkLedger; } catch { rep.ledgerCellsUnreadable++; break; }
      if (!l || !Array.isArray(l.links)) { rep.ledgerCellsUnreadable++; break; }
      const s = scrubLedgerActor(l, ref);
      if (s.changed > 0) {
        const t = await deps.store.transact([{ key, expectVersion: cell.version, value: canonicalJson(s.ledger) }]);
        if (t.status !== 'COMMITTED') { if (attempt === ATTEMPTS - 1) rep.conflicts++; continue; }
        rep.ledgerCellsScrubbed++;
      }
      const after = s.changed > 0 ? canonicalJson(s.ledger) : cell.value;
      if (ref !== null ? after.includes(ref) : /ap1_[0-9a-f]{16}/.test(after)) rep.ledgerResidual++;
      break;
    }
  }
  // 2. formal records carrying a person actor
  for (const kind of RECORD_KINDS) {
    for await (const key of keysOf(deps.kv, KEY_FAMILIES[kind].prefix)) {
      const cell = await deps.store.get(key); if (!cell) continue;
      let raw: unknown; try { raw = JSON.parse(cell.value); } catch { continue; }
      const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS });
      if (!v.ok || v.value.actor.kind !== 'PSEUDONYM' || (ref !== null && v.value.actor.ref !== ref)) continue;
      const e = await eraseActorAttribution({ store: deps.store, links: deps.links, nowMs: deps.nowMs }, v.value.recordId);
      if (e.status === 'UNATTRIBUTED') rep.recordsUnattributed++; else if (e.status === 'CONFLICT') rep.conflicts++;
      if (e.audit) rep.audit.push(e.audit); if (e.linkRemoved) rep.linksRemoved++;
    }
  }
  // 3. remaining actor links (orphans of an interrupted bind, links whose record expired)
  for await (const key of keysOf(deps.kv, KEY_FAMILIES.ACTOR_LINK.prefix)) {
    const recordId = key.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length);
    const l = await deps.links.get(recordId);
    if (l === null || (ref !== null && l.actorRef !== ref)) continue;
    const e = await eraseActorAttribution({ store: deps.store, links: deps.links, nowMs: deps.nowMs }, recordId);
    if (e.status === 'UNATTRIBUTED') rep.recordsUnattributed++; else if (e.status === 'CONFLICT') rep.conflicts++;
    if (e.audit) rep.audit.push(e.audit); if (e.linkRemoved) rep.linksRemoved++;
  }
  return rep;
}
