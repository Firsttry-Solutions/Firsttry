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
import { eraseActorFromAuditorLedger, auditorLedgerRefCounts, type AuditorGrantStore } from '../../domain/enterprise/auditorGrants';
import { RECORD_KINDS, validateGovernanceRecord, type GovernanceRecord, type PayloadValidators } from '../../domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../domain/enterprise/campaigns/payloads';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { KEY_FAMILIES, actorLinkKey, familyForKey, ttlOrNull } from '../../domain/enterprise/storageKeys';
import { canonicalJson } from '../../domain/enterprise/canonical';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { LinkLedger } from '../../domain/enterprise/remediationDiscovery/types';
import type { AuditEvent } from '../../domain/enterprise/sharedContracts';
import type { ActorLinkStore } from './actorLinkStore';
import { eraseActorFromRoleLedger, roleLedgerRefCounts, type RoleAssignmentStore } from '../../domain/enterprise/roleAssignments';
import { eraseActorAttribution } from './actorErasure';
import { ERASED_ACTOR_REF } from '../../domain/enterprise/roleAssignments';
import { slotLinkId, tombstoneOf, validateStoredLink } from '../../domain/enterprise/attributionBinding';
/** R77 ATTR: id shape of a customer verification-policy change link (customerVerificationPolicy.changeRecordId). */
const VPC_LINK_ID = /^vpc_[0-9a-f]{32}$/;
import { exlEscalationKey, exlPolicyKey } from '../../domain/enterprise/storageKeys';
import { isGovernedChange, redactChange, redactRecommendation, refsIn, type Json } from '../../domain/enterprise/identitySeal';
import { redactApproval, redactDecision } from '../../domain/enterprise/opintel/recertSource';
import { redactPolicyApproval, redactPolicyDefinition, redactPolicyException, redactPolicyLink } from '../../domain/enterprise/opintel/policyEnforcement';
import { lineageRootOf, resumePendingLineage, transformLineage, type TransformPorts } from './identityTransformationService';

/** Re-exported for the resumable stepper below. */
export interface ActorErasureReport {
  ledgerCellsScrubbed: number; ledgerCellsUnreadable: number; ledgerResidual: number; recordsUnattributed: number; linksRemoved: number; conflicts: number; audit: AuditEvent[];
  /** R76F: lineages rewritten by an authorised transformation, and lineages left MIGRATION_PENDING (never counted as erased). */
  lineagesTransformed?: number; migrationPending?: number; migrationUnreadable?: number;
  /** Formal record cells that could not be parsed and so were not checked for the actor (present only when > 0). */
  recordsUnreadable?: number;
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


// ---- R76 (continuation B): resumable, bounded erasure steps + a read-only population scan, used by the administrator resolver (ft_privacyErase*_v1) and the verification pass ----------------
export type ErasurePhase = 'LEDGER' | 'RECORDS' | 'LINKS' | 'DONE';
/** Where the next step resumes. `kindIndex` is the index into RECORD_KINDS (phase RECORDS only); `listCursor` is the opaque list cursor of the current family (null = from the start). Holds no identity. */
export interface ErasureCursor { phase: ErasurePhase; kindIndex: number; listCursor: string | null }
export const ERASURE_START: ErasureCursor = Object.freeze({ phase: 'LEDGER', kindIndex: 0, listCursor: null });
/** `get` / `set` are needed only for the KVS-resident campaign record families (see KV_RECORD_PREFIXES); without them those families are not reached (the previous behaviour, reported incomplete by the scan). */
export type ErasureKv = Pick<KvStore, 'list'> & Partial<Pick<KvStore, 'get' | 'set'>>;
export type ErasureDeps = { store: GovernanceStore; kv: ErasureKv; links: ActorLinkStore; nowMs: number; /** R76F: lineage transformation (hashed v1 references). Absent: such records are reported, never claimed erased. */ transform?: TransformPorts };

/**
 * R76 IDENT ROOT-CAUSE FIX. The campaign, review-item and TEMPLATE records are person-attributed (`actor` = the administrator who created, transitioned or assigned them; audit events too) but live in plain KVS
 * (create-only string cells), NOT in the governance entity. The erasure read every family through `GovernanceStore.get`, which returns null for a KVS cell, so these records were silently skipped: not erased,
 * not counted, and the receipt said VERIFIED. They are now read and rewritten through the KvStore. The `actor` field is outside the content hash (governanceRecord.ts), so PSEUDONYM -> NONE leaves hash and lineage
 * valid (proved per rewrite). A record that cannot be validated is counted unreadable (the scan is then NOT_FULLY_ENUMERATED, never clean). Pseudonyms INSIDE the hashed payload (approvers, assignee) stay counted as
 * payloadReferences. Cells are create-only and never rewritten by the campaign service, so the overwrite cannot lose a concurrent change; the family TTL restarts on the rewrite (retention of an identity-free record).
 */
/** R77 ATTR (same root cause, one more instance): POLICY_EVAL records carrying a person actor (the policy-upgrade ACCEPT/DECLINE decision) are written through the plain KvStore (policyUpgradeService.putOnce), not the governance entity, so they are read and rewritten here through the KvStore too. */
export const KV_RECORD_PREFIXES: readonly string[] = Object.freeze([KEY_FAMILIES.CAMPAIGN.prefix, KEY_FAMILIES.REVIEW_ITEM.prefix, KEY_FAMILIES.TEMPLATE.prefix, KEY_FAMILIES.POLICY_EVAL.prefix]);
const isKvRecordPrefix = (prefix: string): boolean => KV_RECORD_PREFIXES.includes(prefix);
/** Every family whose records carry an `actor`: the governance record kinds, plus the TEMPLATE family (the template versions are CAMPAIGN-kind records stored under their own prefix). */
export const ERASURE_RECORD_PREFIXES: readonly string[] = Object.freeze([...RECORD_KINDS.map((k) => KEY_FAMILIES[k].prefix), KEY_FAMILIES.TEMPLATE.prefix, KEY_FAMILIES.TRANSFORM_CERT.prefix]);
/** R76F: the certificate family is walked in the RECORDS phase to RESUME a lineage whose transformation was interrupted (its records no longer carry the reference, so only the PENDING certificate reveals the work left). */
const CERT_PREFIX = KEY_FAMILIES.TRANSFORM_CERT.prefix;
const kvValidators: PayloadValidators = campaignPayloadValidators;
async function readKvRecord(kv: ErasureKv, key: string): Promise<{ raw: Record<string, unknown>; rec: GovernanceRecord } | 'ABSENT' | 'UNREADABLE' | 'UNREACHABLE'> {
  if (typeof kv.get !== 'function' || typeof kv.set !== 'function') return 'UNREACHABLE';
  const v = await kv.get(key); if (v === undefined || v === null) return 'ABSENT';
  let raw: unknown; try { raw = typeof v === 'string' ? JSON.parse(v) : v; } catch { return 'UNREADABLE'; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'UNREADABLE';
  const ok = validateGovernanceRecord(raw, { payloadValidators: kvValidators });
  return ok.ok ? { raw: raw as Record<string, unknown>, rec: ok.value } : 'UNREADABLE';
}
async function unattributeKvRecordKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  let r = await readKvRecord(deps.kv, key); if (r === 'ABSENT' || r === 'UNREACHABLE') return;
  if (r !== 'UNREADABLE' && deps.transform) {
    const root = lineageRootOf(r.rec);
    if (root !== null && (ref === null ? /ap1_[0-9a-f]{16}/.test(JSON.stringify(r.rec.payload)) : JSON.stringify(r.rec.payload).includes(ref))) {
      const t = await transformLineage(deps.transform, r.rec, ref);
      if (t.status === 'TRANSFORMED') rep.lineagesTransformed = (rep.lineagesTransformed ?? 0) + 1;
      else if (t.status === 'MIGRATION_PENDING') rep.migrationPending = (rep.migrationPending ?? 0) + 1;
      else if (t.status === 'UNREADABLE') rep.migrationUnreadable = (rep.migrationUnreadable ?? 0) + 1;
      r = await readKvRecord(deps.kv, key); if (r === 'ABSENT' || r === 'UNREACHABLE') return;
    }
  }
  if (r === 'UNREADABLE') { rep.ledgerCellsUnreadable++; return; }
  if (r.rec.actor.kind !== 'PSEUDONYM' || (ref !== null && r.rec.actor.ref !== ref)) return;
  const next = { ...r.raw, actor: NO_ACTOR };
  const again = validateGovernanceRecord(next, { payloadValidators: kvValidators });
  if (!again.ok || again.value.contentHash !== r.rec.contentHash) { rep.conflicts++; return; }   // the hash must be unchanged by construction; never write otherwise
  const family = familyKeyOf(key);
  await (deps.kv.set as NonNullable<ErasureKv['set']>)(key, canonicalJson(next), family === null ? undefined : { ttl: family });
  rep.recordsUnattributed++;
}
const familyKeyOf = (key: string): { unit: 'DAYS'; value: number } | null => { const f = familyForKey(key); if (f === null) return null; const t = ttlOrNull(f); return t === null ? null : t; };
const emptyReport = (): ActorErasureReport => ({ lineagesTransformed: 0, migrationPending: 0, migrationUnreadable: 0, ledgerCellsScrubbed: 0, ledgerCellsUnreadable: 0, ledgerResidual: 0, recordsUnattributed: 0, linksRemoved: 0, conflicts: 0, audit: [] });
const checkRef = (ref: string | null): void => { if (ref !== null && !/^ap1_[0-9a-f]{16}$/.test(ref)) throw new Error('ACTOR_REF_INVALID'); };

async function scrubLedgerKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const cell = await deps.store.get(key); if (!cell) return;
    let l: LinkLedger; try { l = JSON.parse(cell.value) as LinkLedger; } catch { rep.ledgerCellsUnreadable++; return; }
    if (!l || !Array.isArray(l.links)) { rep.ledgerCellsUnreadable++; return; }
    const s = scrubLedgerActor(l, ref);
    if (s.changed > 0) {
      const t = await deps.store.transact([{ key, expectVersion: cell.version, value: canonicalJson(s.ledger) }]);
      if (t.status !== 'COMMITTED') { if (attempt === ATTEMPTS - 1) rep.conflicts++; continue; }
      rep.ledgerCellsScrubbed++;
    }
    const after = s.changed > 0 ? canonicalJson(s.ledger) : cell.value;
    if (ref !== null ? after.includes(ref) : /ap1_[0-9a-f]{16}/.test(after)) rep.ledgerResidual++;
    return;
  }
}
/**
 * R76F: scrubs the governance-by-exception escalation cells (policy: authorisedBy, escalators[]; escalation: escalatedBy; revocation: revokedBy). These plain cells carried a pseudonym that no erasure pass reached.
 * Each matching reference becomes ERASED_ACTOR_REF; an erased escalator is no longer one of the policy's escalators, so an escalation by an erased identity stops being valid (fail closed).
 */
export function scrubExlValue(v: unknown, ref: string | null): { value: unknown; changed: number } {
  let changed = 0;
  const hit = (r: unknown): boolean => typeof r === 'string' && r !== ERASED_ACTOR_REF && /^ap1_[0-9a-f]{16}$/.test(r) && (ref === null || r === ref);
  const actor = (a: unknown): unknown => { const x = a as { kind?: string; ref?: unknown } | null; if (x && x.kind === 'PSEUDONYM' && hit(x.ref)) { changed++; return { kind: 'PSEUDONYM', ref: ERASED_ACTOR_REF }; } return a; };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { value: v, changed: 0 };
  const o = { ...(v as Record<string, unknown>) };
  for (const f of ['authorisedBy', 'escalatedBy', 'revokedBy']) if (f in o) o[f] = actor(o[f]);
  if (Array.isArray(o.escalators)) o.escalators = (o.escalators as unknown[]).map((r) => { if (hit(r)) { changed++; return ERASED_ACTOR_REF; } return r; });
  return { value: o, changed };
}
/** R77 OPS-JOURNEY 3 (sealed redaction, domain/enterprise/identitySeal.ts): the record families of the independent-approval journeys and the recertification ledger. */
const EXL = KEY_FAMILIES.EXCEPTION_LEDGER.prefix;
export const SEALED_PREFIXES: readonly { readonly prefix: string; readonly classId: string; readonly family: 'WRITE_CHANGE' | 'EXCEPTION_LEDGER' }[] = Object.freeze([
  { prefix: KEY_FAMILIES.WRITE_CHANGE.prefix, classId: 'WRITE_CHANGE_PLAN_ACTORS', family: 'WRITE_CHANGE' }, { prefix: `${EXL}rec:r:`, classId: 'RECOMMENDATION_LIFECYCLE_ACTORS', family: 'EXCEPTION_LEDGER' }, { prefix: `${EXL}rcd:`, classId: 'RECERT_DECISION_ACTOR', family: 'EXCEPTION_LEDGER' }, { prefix: `${EXL}rca:`, classId: 'RECERT_APPROVAL_ACTOR', family: 'EXCEPTION_LEDGER' },
  // R77 item 14 POLICY ENFORCEMENT: policy definition (definedBy), exception request (requestedBy, inside the request hash: sealed), exception approval (approvedBy) and promotion link (promotedBy)
  { prefix: `${EXL}pep:`, classId: 'POLICY_DEFINITION_ACTOR', family: 'EXCEPTION_LEDGER' }, { prefix: `${EXL}pex:`, classId: 'POLICY_EXCEPTION_ACTOR', family: 'EXCEPTION_LEDGER' }, { prefix: `${EXL}pea:`, classId: 'POLICY_EXCEPTION_APPROVAL_ACTOR', family: 'EXCEPTION_LEDGER' }, { prefix: `${EXL}pel:`, classId: 'POLICY_PROMOTION_LINK_ACTOR', family: 'EXCEPTION_LEDGER' },
]);
const sealedOf = (key: string) => SEALED_PREFIXES.find((x) => key.startsWith(x.prefix)) ?? null;
const asObject = (v: unknown): Json | null => { const x = typeof v === 'string' ? safeParse(v) : v; return x && typeof x === 'object' && !Array.isArray(x) ? (x as Json) : null; };
/** Pure dispatch: the redaction that applies to a stored value of a sealed family (null = not a record this family redacts). */
export function redactSealed(key: string, v: unknown, ref: string | null): { value: Json; changed: number } | null {
  const f = sealedOf(key); const o = asObject(v); if (f === null || o === null) return null;
  if (f.classId === 'WRITE_CHANGE_PLAN_ACTORS') return isGovernedChange(o) ? redactChange(o, ref) : null;
  if (f.classId === 'RECOMMENDATION_LIFECYCLE_ACTORS') return redactRecommendation(o, ref);
  if (f.classId === 'RECERT_APPROVAL_ACTOR') return redactApproval(o, ref);
  if (f.classId === 'POLICY_DEFINITION_ACTOR') return redactPolicyDefinition(o, ref);
  if (f.classId === 'POLICY_EXCEPTION_ACTOR') return redactPolicyException(o, ref);
  if (f.classId === 'POLICY_EXCEPTION_APPROVAL_ACTOR') return redactPolicyApproval(o, ref);
  if (f.classId === 'POLICY_PROMOTION_LINK_ACTOR') return redactPolicyLink(o, ref);
  return redactDecision(o, ref);
}
async function scrubSealedKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  const get = deps.kv.get; const set = deps.kv.set; if (typeof get !== 'function' || typeof set !== 'function') return;
  const v = await get(key); if (v === undefined || v === null) return;
  const r = redactSealed(key, v, ref); if (r === null) { if (sealedOf(key)?.classId !== 'WRITE_CHANGE_PLAN_ACTORS' && asObject(v) === null) rep.ledgerCellsUnreadable++; return; }
  if (r.changed === 0) return;
  await set(key, typeof v === 'string' ? canonicalJson(r.value) : r.value, { ttl: ttlOrNull(sealedOf(key)!.family) ?? undefined } as never);
  rep.ledgerCellsScrubbed++;
  const back = await get(key); const left = back === undefined || back === null ? [] : refsIn(back).filter((x) => ref === null || x === ref);   // residual check: re-read, never assume
  if (left.length > 0) rep.ledgerResidual++;
}
async function scrubExlKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  if (sealedOf(key) !== null) return scrubSealedKey(deps, key, ref, rep);
  const get = deps.kv.get; const set = deps.kv.set; if (typeof get !== 'function' || typeof set !== 'function') return;
  const v = await get(key); if (v === undefined || v === null) return;
  const s = scrubExlValue(typeof v === 'string' ? safeParse(v) : v, ref);
  if (s.changed === 0) return;
  await set(key, typeof v === 'string' ? canonicalJson(s.value) : s.value, { ttl: ttlOrNull('EXCEPTION_LEDGER') ?? undefined } as never);
  rep.ledgerCellsScrubbed++;
}
const safeParse = (t: string): unknown => { try { return JSON.parse(t); } catch { return null; } };
void exlEscalationKey; void exlPolicyKey;

async function resumeCertKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  if (!deps.transform) return;
  const r = await resumePendingLineage(deps.transform, key.slice(CERT_PREFIX.length), ref);
  if (r === null) return;
  if (r.status === 'TRANSFORMED') rep.lineagesTransformed = (rep.lineagesTransformed ?? 0) + 1;
  else if (r.status === 'MIGRATION_PENDING') rep.migrationPending = (rep.migrationPending ?? 0) + 1;
  else if (r.status === 'UNREADABLE') rep.migrationUnreadable = (rep.migrationUnreadable ?? 0) + 1;
}
async function unattributeRecordKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  const cell = await deps.store.get(key); if (!cell) return;
  let raw: unknown; try { raw = JSON.parse(cell.value); } catch { rep.recordsUnreadable = (rep.recordsUnreadable ?? 0) + 1; return; }   // an unparseable record could not be checked for the actor: counted, never silently skipped
  const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS });
  if (!v.ok || v.value.actor.kind !== 'PSEUDONYM' || (ref !== null && v.value.actor.ref !== ref)) return;
  const e = await eraseActorAttribution({ store: deps.store, links: deps.links, nowMs: deps.nowMs }, v.value.recordId);
  if (e.status === 'UNATTRIBUTED') rep.recordsUnattributed++; else if (e.status === 'CONFLICT') rep.conflicts++;
  if (e.audit) rep.audit.push(e.audit); if (e.linkRemoved) rep.linksRemoved++;
}
async function unlinkKey(deps: ErasureDeps, key: string, ref: string | null, rep: ActorErasureReport): Promise<void> {
  const recordId = key.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length);
  if (recordId.includes('.')) {   // R76F: a bound slot link `<recordId>.<slotId>`: replaced by an identity-free tombstone (the mapping is gone; a re-link is refused)
    const raw = typeof deps.kv.get === 'function' ? await deps.kv.get(key) : undefined; const l = raw === undefined || raw === null ? null : validateStoredLink(raw);
    if (l !== null && !('erased' in l) && (ref === null || l.actorRef === ref) && typeof deps.kv.set === 'function') { await deps.kv.set(key, tombstoneOf(l.recordId, l.slotId), { ttl: ttlOrNull('ACTOR_LINK') ?? undefined } as never); rep.linksRemoved++; }
    return;
  }
  const l = await deps.links.get(recordId);
  if (l === null || (ref !== null && l.actorRef !== ref)) return;
  if (VPC_LINK_ID.test(recordId)) {   // R77 ATTR: the verification-policy change link has no governance record to unattribute (the version holds no identity): the link is removed and its bound slot tombstoned so a later migration can never re-link it
    await deps.links.erase(recordId); if (typeof deps.kv.set === 'function') await deps.kv.set(actorLinkKey(slotLinkId(recordId, 'act')), tombstoneOf(recordId, 'act'), { ttl: ttlOrNull('ACTOR_LINK') ?? undefined } as never); rep.linksRemoved++; return;
  }
  const e = await eraseActorAttribution({ store: deps.store, links: deps.links, nowMs: deps.nowMs }, recordId);
  if (e.status === 'UNATTRIBUTED') rep.recordsUnattributed++; else if (e.status === 'CONFLICT') rep.conflicts++;
  if (e.audit) rep.audit.push(e.audit); if (e.linkRemoved) rep.linksRemoved++;
}
/** R76F: the plain-cell ledgers scrubbed in the LEDGER phase (the cursor's kindIndex selects the prefix): the remediation link ledger and the governance-by-exception escalation cells. */
export const LEDGER_PREFIXES: readonly string[] = Object.freeze([KEY_FAMILIES.REMEDIATION_LINK.prefix, `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}esc:`, `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}escx:`, `${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}pol:`, ...SEALED_PREFIXES.map((x) => x.prefix)]);
const prefixOf = (c: ErasureCursor): string => (c.phase === 'LEDGER' ? LEDGER_PREFIXES[c.kindIndex] : c.phase === 'RECORDS' ? ERASURE_RECORD_PREFIXES[c.kindIndex] : KEY_FAMILIES.ACTOR_LINK.prefix);

/**
 * ONE bounded step: processes up to `maxPages` list pages (each <= 50 keys) from `cursor` and returns the new cursor. The cursor advances only AFTER a page has been fully processed, so a kill mid-page
 * re-processes that page on resume (every per-key operation is idempotent). Phases run LEDGER, RECORDS (every kind), LINKS, then DONE (same order and guarantees as eraseActorEverywhere).
 */
export async function eraseActorStep(deps: ErasureDeps, target: { actorRef: string | null }, cursor: ErasureCursor, opts: { maxPages: number; onPage?: (next: ErasureCursor) => Promise<void> }): Promise<{ cursor: ErasureCursor; report: ActorErasureReport }> {
  checkRef(target.actorRef);
  const rep = emptyReport(); let c = cursor;
  for (let pages = 0; pages < opts.maxPages && c.phase !== 'DONE'; pages++) {
    const pg = await deps.kv.list(prefixOf(c), c.listCursor, PAGE);
    for (const k of pg.keys) {
      if (c.phase === 'LEDGER') await (c.kindIndex === 0 ? scrubLedgerKey : scrubExlKey)(deps, k, target.actorRef, rep);
      else if (c.phase === 'RECORDS') await (prefixOf(c) === CERT_PREFIX ? resumeCertKey : isKvRecordPrefix(prefixOf(c)) ? unattributeKvRecordKey : unattributeRecordKey)(deps, k, target.actorRef, rep);
      else await unlinkKey(deps, k, target.actorRef, rep);
    }
    if (pg.nextCursor !== null) c = { ...c, listCursor: pg.nextCursor };
    else if (c.phase === 'LEDGER') c = c.kindIndex + 1 < LEDGER_PREFIXES.length ? { phase: 'LEDGER', kindIndex: c.kindIndex + 1, listCursor: null } : { phase: 'RECORDS', kindIndex: 0, listCursor: null };
    else if (c.phase === 'RECORDS') c = c.kindIndex + 1 < ERASURE_RECORD_PREFIXES.length ? { phase: 'RECORDS', kindIndex: c.kindIndex + 1, listCursor: null } : { phase: 'LINKS', kindIndex: 0, listCursor: null };
    else c = { phase: 'DONE', kindIndex: 0, listCursor: null };
    if (opts.onPage) await opts.onPage(c);
  }
  return { cursor: c, report: rep };
}

/** G20: scrubs the delegated-auditor grant ledger (control record `auditors`) the same way: one compare-and-set per attempt, pseudonym fields replaced by ERASED_ACTOR_REF. */
export async function scrubAuditorLedger(auditors: AuditorGrantStore, ref: string | null): Promise<{ changed: number; conflicts: number }> {
  checkRef(ref);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const cur = await auditors.read(); const s = eraseActorFromAuditorLedger(cur, ref);
    if (s.changed === 0) return { changed: 0, conflicts: 0 };
    const w = await auditors.compareAndSet(cur.version, s.ledger);
    if (w.ok) return { changed: s.changed, conflicts: 0 };
  }
  return { changed: 0, conflicts: 1 };
}

/**
 * Scrubs the delegated role-assignment ledger (control record `roles`): the three pseudonym fields of every entry naming the target are replaced by ERASED_ACTOR_REF in ONE compare-and-set on the ledger
 * version (a concurrent grant/revoke makes it retry on the reloaded ledger). The entry itself stays as history; an erased entry grants nothing. Returns the number of entries changed.
 */
export async function scrubRoleLedger(roles: RoleAssignmentStore, ref: string | null): Promise<{ changed: number; conflicts: number }> {
  checkRef(ref);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const cur = await roles.read(); const s = eraseActorFromRoleLedger(cur, ref);
    if (s.changed === 0) return { changed: 0, conflicts: 0 };
    const w = await roles.compareAndSet(cur.version, s.ledger);
    if (w.ok) return { changed: s.changed, conflicts: 0 };
  }
  return { changed: 0, conflicts: 1 };
}

/** Counts of person attribution per storage location, for ONE pseudonym. Counts only. */
export interface ActorLocationCounts { ledgerCells: number; records: Record<string, number>; links: number; payloadReferences: number; /** entries of the delegated role-assignment ledger naming the pseudonym (actor, granted by, revoked by) */ roleEntries: number;
  /** R76F: escalation policy / escalation / revocation cells naming the pseudonym (erasable, scrubbed in the LEDGER phase) */ escalations: number;
  /** R76F: occurrences per identity record class (ids of identityRecordClasses.ts); the receipt derives the per-class erasure state from these */ classes: Record<string, number> }
export interface ActorPopulation {
  /** pseudonym -> counts. Server-side only: the refs never leave the resolver (the client receives selectors, labels and counts). */
  byRef: Map<string, ActorLocationCounts>;
  /** false = a listing hit the key cap or a cell was unreadable: absence from `byRef` is then NOT proof of absence (NOT_ENUMERABLE), never "clean". */
  complete: boolean; unreadableCells: number; scannedKeys: number;
  /** R76F: transformation certificates still PENDING (an interrupted migration): MIGRATION_PENDING, never success. */ pendingMigrations: number;
}
const REF_G = /ap1_[0-9a-f]{16}/g;
const bump = (c: ActorLocationCounts, id: string, n = 1): void => { c.classes[id] = (c.classes[id] ?? 0) + n; };
const slot = (m: Map<string, ActorLocationCounts>, ref: string): ActorLocationCounts => { let c = m.get(ref); if (!c) { c = { ledgerCells: 0, records: {}, links: 0, payloadReferences: 0, roleEntries: 0, escalations: 0, classes: {} }; m.set(ref, c); } return c; };
/**
 * Read-only scan of the WHOLE intended population (every ledger cell, every formal record family, every actor link). `payloadReferences` counts occurrences of a pseudonym inside a record OUTSIDE its `actor` field
 * (campaign assignee / approver refs inside hashed payloads: not erasable without breaking the chain, docs/enterprise/IDENTITY_IN_HASHED_PAYLOADS.md); they are reported, never hidden and never counted as erased.
 */
export async function scanActorPopulation(deps: { store: GovernanceStore; kv: ErasureKv; links: ActorLinkStore; roles?: RoleAssignmentStore; auditors?: AuditorGrantStore; /** R76 AUDITLOG: the persisted audit trail's attribution links and pending intents are counted as links (an incomplete scan is NOT clean). */ audit?: { readonly store: Pick<import('./auditStore').AuditStore, 'attributionPopulation'> } }, opts: { maxKeys?: number } = {}): Promise<ActorPopulation> {
  const max = opts.maxKeys ?? 20_000; const byRef = new Map<string, ActorLocationCounts>(); let complete = true, unreadable = 0, scanned = 0;
  const each = async (prefix: string, f: (key: string) => Promise<void>): Promise<void> => {
    let cursor: string | null = null;
    do {
      const pg: { keys: string[]; nextCursor: string | null } = await deps.kv.list(prefix, cursor, PAGE);
      for (const k of pg.keys) { if (++scanned > max) { complete = false; return; } await f(k); }
      cursor = pg.nextCursor;
    } while (cursor !== null);
  };
  await each(KEY_FAMILIES.REMEDIATION_LINK.prefix, async (key) => {
    const cell = await deps.store.get(key); if (!cell) return;
    let l: LinkLedger | null = null; try { l = JSON.parse(cell.value) as LinkLedger; } catch { l = null; }
    if (!l || !Array.isArray(l.links)) { unreadable++; return; }
    for (const ref of new Set(cell.value.match(REF_G) ?? [])) { const c = slot(byRef, ref); c.ledgerCells++; bump(c, 'REMEDIATION_LEDGER_CONFIRMED_BY'); }
  });
  for (const prefix of ERASURE_RECORD_PREFIXES.filter((x) => x !== CERT_PREFIX)) {
    const kind = RECORD_KINDS.find((k) => KEY_FAMILIES[k].prefix === prefix) ?? 'CAMPAIGN';   // the TEMPLATE family holds CAMPAIGN-kind records
    await each(prefix, async (key) => {
      let raw: unknown; let own: string | null;
      if (isKvRecordPrefix(prefix)) {
        const r = await readKvRecord(deps.kv, key);
        if (r === 'ABSENT' || r === 'UNREACHABLE') return;
        if (r === 'UNREADABLE') { unreadable++; return; }
        raw = r.raw; own = r.rec.actor.kind === 'PSEUDONYM' ? r.rec.actor.ref : null;
      } else {
        const cell = await deps.store.get(key); if (!cell) return;
        try { raw = JSON.parse(cell.value); } catch { unreadable++; return; }
        const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS });
        if (!v.ok) { unreadable++; return; }
        own = v.value.actor.kind === 'PSEUDONYM' ? v.value.actor.ref : null;
      }
      const text = JSON.stringify({ ...(raw as Record<string, unknown>), actor: null });
      for (const ref of new Set(text.match(REF_G) ?? [])) { if (ref === ERASED_ACTOR_REF) continue; const c = slot(byRef, ref); c.payloadReferences++; bump(c, kind === 'CAMPAIGN' ? 'CAMPAIGN_APPROVERS_V1' : kind === 'REVIEW_ITEM' ? 'REVIEW_ITEM_ASSIGNEE_V1' : 'PAYLOAD_OTHER'); }
      if (own !== null) { const c = slot(byRef, own); c.records[kind] = (c.records[kind] ?? 0) + 1; bump(c, 'RECORD_ENVELOPE_ACTOR'); }
    });
  }
  await each(KEY_FAMILIES.ACTOR_LINK.prefix, async (key) => {
    const id = key.slice(KEY_FAMILIES.ACTOR_LINK.prefix.length);
    if (id.includes('.')) { const raw = typeof deps.kv.get === 'function' ? await deps.kv.get(key) : undefined; const sl = raw === undefined || raw === null ? null : validateStoredLink(raw); if (sl !== null && !('erased' in sl)) { const c = slot(byRef, sl.actorRef); c.links++; bump(c, 'ACTOR_LINK'); } return; }
    const l = await deps.links.get(id); if (l !== null) { const c = slot(byRef, l.actorRef); c.links++; bump(c, 'ACTOR_LINK'); }
  });
  for (const prefix of LEDGER_PREFIXES.slice(1, 4)) await each(prefix, async (key) => {   // R76F: escalation policy / escalation / revocation cells
    const raw = typeof deps.kv.get === 'function' ? await deps.kv.get(key) : undefined; if (raw === undefined || raw === null) return;
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw); if (typeof raw === 'string' && safeParse(raw) === null) { unreadable++; return; }
    for (const ref of new Set(text.match(REF_G) ?? [])) { if (ref === ERASED_ACTOR_REF) continue; const c = slot(byRef, ref); c.escalations++; bump(c, prefix.endsWith('pol:') ? 'ESCALATION_POLICY' : 'HUMAN_ESCALATION'); }
  });
  for (const sp of SEALED_PREFIXES) await each(sp.prefix, async (key) => {   // R77 OPS-JOURNEY 3: sealed-redaction families; a value that is not a record of the family is unreadable (never clean)
    const raw = typeof deps.kv.get === 'function' ? await deps.kv.get(key) : undefined; if (raw === undefined || raw === null) return;
    const o = asObject(raw); if (o === null) { unreadable++; return; }
    if (sp.classId === 'WRITE_CHANGE_PLAN_ACTORS' && !isGovernedChange(o)) return;   // day counters and the kill-switch chain hold no identity
    for (const ref of refsIn(o)) { const c = slot(byRef, ref); c.ledgerCells++; bump(c, sp.classId); }
  });
  let pendingMigrations = 0;
  await each(KEY_FAMILIES.TRANSFORM_CERT.prefix, async (key) => { const raw = typeof deps.kv.get === 'function' ? await deps.kv.get(key) : undefined; const o = typeof raw === 'string' ? safeParse(raw) : raw; if (!o || (o as { state?: string }).state !== 'COMPLETE') pendingMigrations++; });
  if (deps.audit) { try { const a = await deps.audit.store.attributionPopulation(); for (const [ref, n] of a.byRef) { const c = slot(byRef, ref); c.links += n; bump(c, 'AUDIT_ATTRIBUTION_LINK', n); } unreadable += a.unreadable; if (!a.complete && a.unreadable === 0) complete = false; } catch { unreadable++; } }   // R76 AUDITLOG
  if (deps.auditors) { try { for (const [ref, n] of auditorLedgerRefCounts(await deps.auditors.read())) { const c = slot(byRef, ref); c.roleEntries += n; bump(c, 'AUDITOR_GRANT_LEDGER', n); } } catch { unreadable++; } }   // G20: auditor grants are counted with the delegated role entries; unreadable is NOT clean
  if (deps.roles) { try { for (const [ref, n] of roleLedgerRefCounts(await deps.roles.read())) { const c = slot(byRef, ref); c.roleEntries += n; bump(c, 'ROLE_ASSIGNMENT_LEDGER', n); } } catch { unreadable++; } }   // an unreadable role ledger is NOT clean
  return { byRef, complete: complete && unreadable === 0, unreadableCells: unreadable, scannedKeys: scanned, pendingMigrations };
}

export async function eraseActorEverywhere(deps: { store: GovernanceStore; kv: ErasureKv; links: ActorLinkStore; nowMs: number; transform?: TransformPorts }, target: { actorRef: string | null }): Promise<ActorErasureReport> {
  const ref = target.actorRef;
  if (ref !== null && !/^ap1_[0-9a-f]{16}$/.test(ref)) throw new Error('ACTOR_REF_INVALID');
  const rep: ActorErasureReport = emptyReport();
  const d: ErasureDeps = { store: deps.store, kv: deps.kv, links: deps.links, nowMs: deps.nowMs, ...(deps.transform ? { transform: deps.transform } : {}) };
  for (const [i, lp] of LEDGER_PREFIXES.entries()) for await (const key of keysOf(deps.kv, lp)) await (i === 0 ? scrubLedgerKey : scrubExlKey)(d, key, ref, rep);   // 1. operational ledger cells and escalation cells
  for (const prefix of ERASURE_RECORD_PREFIXES) for await (const key of keysOf(deps.kv, prefix)) await (prefix === CERT_PREFIX ? resumeCertKey : isKvRecordPrefix(prefix) ? unattributeKvRecordKey : unattributeRecordKey)(d, key, ref, rep);   // 2. formal records carrying a person actor (governance entity families and the KVS campaign families)
  for await (const key of keysOf(deps.kv, KEY_FAMILIES.ACTOR_LINK.prefix)) await unlinkKey(d, key, ref, rep);                                  // 3. remaining actor links (orphans of an interrupted bind, links whose record expired)
  return rep;
}
