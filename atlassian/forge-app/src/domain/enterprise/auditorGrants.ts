/**
 * Delegated auditor access (G20, R76): the stored, administrator-granted, SERVER-SIDE source of read-only auditor authority for a person who is NOT a Jira administrator.
 * Pure: no I/O, no ambient clock, no module-level state. The platform cannot mint Atlassian credentials for the app, so a grant is an in-app record naming ONE Atlassian account
 * (as the installation-keyed `ap1_` pseudonym) and the evidence it may read. It is re-evaluated on EVERY resolver call by `evaluateAuditorAccess` against a fresh read of the ledger;
 * nothing the client sends (scope, class, expiry) is ever an authorisation input.
 *
 *  - ONE ledger per installation (storage is per installation) and every entry also names its `tenantId`, which must equal the installation of the invoking context.
 *  - A grant is IMMUTABLE. There is no widen, no extend and no edit: widening/extending is a revoke followed by a NEW grant (entitlement-gated); REDUCING scope is `planAuditorReduce` (atomic revoke + narrower grant, free-floor). A revoked or expired entry stays as history.
 *  - Evidence classes (read-only): SNAPSHOTS, PACKS (pack inventory), AUDIT_HISTORY, REMEDIATION_HISTORY. `exportAllowed` is a SEPARATE explicit permission (default false) and requires the
 *    scope: an export of a narrower grant is a SCOPED EXTRACT filtered to the intersection (domain/enterprise/exportScope.ts), never the unrestricted pack.
 *  - Optional campaign restriction (`campaigns`): valid only together with the single class AUDIT_HISTORY (the decisions list is the only DTO with a campaign dimension) and no export.
 *  - Explicit expiry is REQUIRED (no default): in the future, at most 90 days ahead. Self-grant is refused. An erased pseudonym is never a valid assignee and never matches.
 *  - Only business-operational data: an opaque pseudonym, class names, instants and request ids.
 */
import { parseActorRef, type ActorRef } from './actorRef';

const DAY_MS = 86_400_000;
export const AUDITOR_EVIDENCE_CLASSES = ['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY'] as const;
export type AuditorEvidenceClass = typeof AUDITOR_EVIDENCE_CLASSES[number];
export const AUDITOR_MAX_DAYS = 90;
export const AUDITOR_LEDGER_MAX_ENTRIES = 300;
export const AUDITOR_MAX_CAMPAIGNS = 10;
export const AUDITOR_ERASED_REF = 'ap1_0000000000000000';
const REQ = /^[A-Za-z0-9._:-]{8,128}$/;
const ACTOR = /^ap1_[0-9a-f]{16}$/;
const CAMPAIGN = /^[A-Za-z0-9._:-]{3,64}$/;
const TENANT = /^[A-Za-z0-9._:-]{1,128}$/;

export interface AuditorGrantEntry {
  readonly grantId: string;                       // `ag_<n>` (position in the ledger)
  readonly tenantId: string;                      // installation the grant belongs to
  readonly actor: string;                         // ap1_ pseudonym of the auditor
  readonly classes: readonly AuditorEvidenceClass[];
  readonly campaigns: readonly string[];          // empty = no campaign restriction
  readonly exportAllowed: boolean;
  readonly grantedAtMs: number;
  readonly expiresAtMs: number;
  readonly grantedBy: string;                     // ap1_ pseudonym of the administrator
  readonly grantRequestId: string;
  readonly revokedAtMs: number | null;
  readonly revokedBy: string | null;
  readonly revokeRequestId: string | null;
}
export interface AuditorLedger { readonly version: number; readonly entries: readonly AuditorGrantEntry[] }
export const EMPTY_AUDITOR_LEDGER: AuditorLedger = Object.freeze({ version: 0, entries: Object.freeze([]) as readonly AuditorGrantEntry[] });

const ENTRY_KEYS = 'actor,campaigns,classes,expiresAtMs,exportAllowed,grantId,grantRequestId,grantedAtMs,grantedBy,revokeRequestId,revokedAtMs,revokedBy,tenantId';
export function validateAuditorLedger(v: unknown): { ok: true; value: AuditorLedger } | { ok: false; errors: string[] } {
  const bad = (e: string) => ({ ok: false as const, errors: [e] });
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('LEDGER_NOT_AN_OBJECT');
  const o = v as { version?: unknown; entries?: unknown };
  if (Object.keys(o).sort().join(',') !== 'entries,version') return bad('LEDGER_FIELDS_INVALID');
  if (!Number.isInteger(o.version) || (o.version as number) < 0) return bad('LEDGER_VERSION_INVALID');
  if (!Array.isArray(o.entries) || o.entries.length > AUDITOR_LEDGER_MAX_ENTRIES) return bad('LEDGER_ENTRIES_INVALID');
  const seen = new Set<string>();
  for (const e of o.entries as Array<Record<string, unknown>>) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return bad('ENTRY_NOT_AN_OBJECT');
    if (Object.keys(e).sort().join(',') !== ENTRY_KEYS) return bad('ENTRY_FIELDS_INVALID');
    if (typeof e.grantId !== 'string' || seen.has(e.grantId)) return bad('ENTRY_ID_INVALID'); seen.add(e.grantId);
    if (typeof e.tenantId !== 'string' || !TENANT.test(e.tenantId)) return bad('ENTRY_TENANT_INVALID');
    if (typeof e.actor !== 'string' || !ACTOR.test(e.actor) || typeof e.grantedBy !== 'string' || !ACTOR.test(e.grantedBy)) return bad('ENTRY_ACTOR_INVALID');
    if (!Array.isArray(e.classes) || e.classes.length < 1 || e.classes.some((c) => !(AUDITOR_EVIDENCE_CLASSES as readonly string[]).includes(c as string)) || new Set(e.classes).size !== e.classes.length) return bad('ENTRY_CLASSES_INVALID');
    if (!Array.isArray(e.campaigns) || e.campaigns.length > AUDITOR_MAX_CAMPAIGNS || e.campaigns.some((c) => typeof c !== 'string' || !CAMPAIGN.test(c))) return bad('ENTRY_CAMPAIGNS_INVALID');
    if (typeof e.exportAllowed !== 'boolean') return bad('ENTRY_EXPORT_INVALID');
    if (!Number.isInteger(e.grantedAtMs) || !Number.isInteger(e.expiresAtMs) || (e.expiresAtMs as number) <= (e.grantedAtMs as number) || (e.expiresAtMs as number) - (e.grantedAtMs as number) > AUDITOR_MAX_DAYS * DAY_MS) return bad('ENTRY_EXPIRY_INVALID');
    if (typeof e.grantRequestId !== 'string' || !REQ.test(e.grantRequestId)) return bad('ENTRY_REQUEST_INVALID');
    const revoked = e.revokedAtMs !== null;
    if (revoked ? !(Number.isInteger(e.revokedAtMs) && typeof e.revokedBy === 'string' && ACTOR.test(e.revokedBy) && typeof e.revokeRequestId === 'string' && REQ.test(e.revokeRequestId))
      : !(e.revokedBy === null && e.revokeRequestId === null)) return bad('ENTRY_REVOCATION_INVALID');
  }
  return { ok: true, value: v as AuditorLedger };
}

export type AuditorPlan = { status: 'PLANNED'; ledger: AuditorLedger; entry: AuditorGrantEntry } | { status: 'REPLAY'; entry: AuditorGrantEntry } | { status: 'REFUSED'; code: string };
const refuse = (code: string): AuditorPlan => ({ status: 'REFUSED', code });
const refOf = (a: ActorRef): string | null => { const p = parseActorRef(a); return p.ok && p.value.kind === 'PSEUDONYM' && p.value.ref !== AUDITOR_ERASED_REF ? (p.value.ref as string) : null; };
const live = (e: AuditorGrantEntry, nowMs: number): boolean => e.revokedAtMs === null && e.grantedAtMs <= nowMs && nowMs < e.expiresAtMs;

export interface AuditorGrantRequest {
  readonly requestId: unknown; readonly actor: ActorRef; readonly classes: unknown; readonly campaigns?: unknown; readonly exportAllowed?: unknown; readonly expiresAtMs: unknown; readonly tenantId: unknown;
}
/** Plan a grant. Pure: returns the next ledger (version + 1) for the store to write with a compare-and-set. The GRANTOR must be a verified administrator (decided by the caller, never here). */
export function planAuditorGrant(ledger: AuditorLedger, req: AuditorGrantRequest, grantedBy: ActorRef, nowMs: number): AuditorPlan {
  if (!req || typeof req.requestId !== 'string' || !REQ.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  if (typeof req.tenantId !== 'string' || !TENANT.test(req.tenantId)) return refuse('TENANT_INVALID');
  const target = refOf(req.actor), by = refOf(grantedBy);
  if (target === null) return refuse('ASSIGNEE_INVALID');
  if (by === null) return refuse('GRANTOR_NOT_ATTRIBUTED');
  if (target === by) return refuse('SELF_GRANT_REFUSED');
  if (!Number.isInteger(nowMs) || nowMs < 0) return refuse('NOW_INVALID');
  if (!Array.isArray(req.classes) || req.classes.length < 1 || req.classes.some((c) => !(AUDITOR_EVIDENCE_CLASSES as readonly string[]).includes(c as string)) || new Set(req.classes as string[]).size !== req.classes.length) return refuse('CLASSES_INVALID');
  const classes = [...(req.classes as AuditorEvidenceClass[])].sort() as AuditorEvidenceClass[];
  const campaignsIn = req.campaigns === undefined ? [] : req.campaigns;
  if (!Array.isArray(campaignsIn) || campaignsIn.length > AUDITOR_MAX_CAMPAIGNS || campaignsIn.some((c) => typeof c !== 'string' || !CAMPAIGN.test(c))) return refuse('CAMPAIGNS_INVALID');
  const campaigns = [...new Set(campaignsIn as string[])].sort();
  const exportAllowed = req.exportAllowed === undefined ? false : req.exportAllowed;
  if (typeof exportAllowed !== 'boolean') return refuse('EXPORT_FLAG_INVALID');
  if (campaigns.length > 0 && !(classes.length === 1 && classes[0] === 'AUDIT_HISTORY')) return refuse('CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY');
  if (typeof req.expiresAtMs !== 'number' || !Number.isInteger(req.expiresAtMs)) return refuse('EXPIRY_INVALID');
  if (req.expiresAtMs <= nowMs) return refuse('EXPIRY_IN_THE_PAST');
  if (req.expiresAtMs - nowMs > AUDITOR_MAX_DAYS * DAY_MS) return refuse('EXPIRY_BEYOND_MAXIMUM');
  const prior = ledger.entries.find((e) => e.grantRequestId === req.requestId);
  if (prior) return prior.actor === target && prior.grantedBy === by && prior.tenantId === req.tenantId && prior.expiresAtMs === req.expiresAtMs && prior.exportAllowed === exportAllowed
    && prior.classes.join(',') === classes.join(',') && prior.campaigns.join(',') === campaigns.join(',') ? { status: 'REPLAY', entry: prior } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_GRANT');
  if (ledger.entries.length >= AUDITOR_LEDGER_MAX_ENTRIES) return refuse('LEDGER_FULL');
  if (ledger.entries.some((e) => e.actor === target && e.tenantId === req.tenantId && live(e, nowMs))) return refuse('ALREADY_GRANTED_REVOKE_FIRST');   // no silent widening or extension
  const entry: AuditorGrantEntry = Object.freeze({
    grantId: `ag_${ledger.entries.length + 1}`, tenantId: req.tenantId, actor: target, classes: Object.freeze(classes), campaigns: Object.freeze(campaigns), exportAllowed,
    grantedAtMs: nowMs, expiresAtMs: req.expiresAtMs, grantedBy: by, grantRequestId: req.requestId, revokedAtMs: null, revokedBy: null, revokeRequestId: null,
  });
  return { status: 'PLANNED', entry, ledger: Object.freeze({ version: ledger.version + 1, entries: Object.freeze([...ledger.entries, entry]) }) };
}

export interface AuditorRevokeRequest { readonly requestId: unknown; readonly grantId: unknown; readonly tenantId: unknown }
/** Plan a revocation by grant id. The entry stays in the ledger as history. Revocation is allowed in every licence state. */
export function planAuditorRevoke(ledger: AuditorLedger, req: AuditorRevokeRequest, revokedBy: ActorRef, nowMs: number): AuditorPlan {
  if (!req || typeof req.requestId !== 'string' || !REQ.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  const by = refOf(revokedBy);
  if (by === null) return refuse('REVOKER_NOT_ATTRIBUTED');
  if (typeof req.grantId !== 'string' || !/^ag_[0-9]{1,4}$/.test(req.grantId)) return refuse('GRANT_ID_INVALID');
  if (typeof req.tenantId !== 'string') return refuse('TENANT_INVALID');
  if (!Number.isInteger(nowMs) || nowMs < 0) return refuse('NOW_INVALID');
  const prior = ledger.entries.find((e) => e.revokeRequestId === req.requestId);
  if (prior) return prior.grantId === req.grantId ? { status: 'REPLAY', entry: prior } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_REVOCATION');
  const idx = ledger.entries.findIndex((e) => e.grantId === req.grantId && e.tenantId === req.tenantId && e.revokedAtMs === null && nowMs < e.expiresAtMs);
  if (idx < 0) return refuse('NO_ACTIVE_GRANT');
  const next: AuditorGrantEntry = Object.freeze({ ...ledger.entries[idx], revokedAtMs: nowMs, revokedBy: by, revokeRequestId: req.requestId });
  return { status: 'PLANNED', entry: next, ledger: Object.freeze({ version: ledger.version + 1, entries: Object.freeze(ledger.entries.map((e, i) => (i === idx ? next : e))) }) };
}


export interface AuditorReduceRequest { readonly requestId: unknown; readonly grantId: unknown; readonly tenantId: unknown; readonly classes?: unknown; readonly campaigns?: unknown; readonly exportAllowed?: unknown }
/**
 * Plan a scope REDUCTION: atomically revoke the live grant and append a NEW grant for the same account whose scope is a subset (classes subset, campaigns no wider, export not added) with
 * the SAME expiry (never later). A change that does not strictly narrow something is refused (NOT_A_REDUCTION); any widening is refused (SCOPE_WIDENING_REFUSED: use revoke + a new, entitled grant).
 * The new grant id differs, so every export session bound to the old grant ends at its next page. Pure; free-floor (the caller never checks the licence).
 */
export function planAuditorReduce(ledger: AuditorLedger, req: AuditorReduceRequest, by: ActorRef, nowMs: number): AuditorPlan {
  if (!req || typeof req.requestId !== 'string' || !REQ.test(req.requestId)) return refuse('REQUEST_ID_INVALID');
  const who = refOf(by); if (who === null) return refuse('REDUCER_NOT_ATTRIBUTED');
  if (typeof req.grantId !== 'string' || !/^ag_[0-9]{1,4}$/.test(req.grantId)) return refuse('GRANT_ID_INVALID');
  if (typeof req.tenantId !== 'string' || !TENANT.test(req.tenantId)) return refuse('TENANT_INVALID');
  if (!Number.isInteger(nowMs) || nowMs < 0) return refuse('NOW_INVALID');
  const prior = ledger.entries.find((e) => e.grantRequestId === req.requestId);
  if (prior) { const old = ledger.entries.find((e) => e.revokeRequestId === req.requestId); return old && old.grantId === req.grantId ? { status: 'REPLAY', entry: prior } : refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_REDUCTION'); }
  if (ledger.entries.some((e) => e.revokeRequestId === req.requestId)) return refuse('REQUEST_ID_REUSED_FOR_DIFFERENT_REDUCTION');
  const idx = ledger.entries.findIndex((e) => e.grantId === req.grantId && e.tenantId === req.tenantId && live(e, nowMs));
  if (idx < 0) return refuse('NO_ACTIVE_GRANT');
  const old = ledger.entries[idx];
  const classesIn = req.classes === undefined ? [...old.classes] : req.classes;
  if (!Array.isArray(classesIn) || classesIn.length < 1 || classesIn.some((c) => !(AUDITOR_EVIDENCE_CLASSES as readonly string[]).includes(c as string)) || new Set(classesIn as string[]).size !== classesIn.length) return refuse('CLASSES_INVALID');
  const classes = [...(classesIn as AuditorEvidenceClass[])].sort() as AuditorEvidenceClass[];
  const campIn = req.campaigns === undefined ? [...old.campaigns] : req.campaigns;
  if (!Array.isArray(campIn) || campIn.length > AUDITOR_MAX_CAMPAIGNS || campIn.some((c) => typeof c !== 'string' || !CAMPAIGN.test(c))) return refuse('CAMPAIGNS_INVALID');
  const campaigns = [...new Set(campIn as string[])].sort();
  const exportAllowed = req.exportAllowed === undefined ? old.exportAllowed : req.exportAllowed;
  if (typeof exportAllowed !== 'boolean') return refuse('EXPORT_FLAG_INVALID');
  if (classes.some((c) => !old.classes.includes(c))) return refuse('SCOPE_WIDENING_REFUSED');
  if (exportAllowed && !old.exportAllowed) return refuse('SCOPE_WIDENING_REFUSED');
  if (old.campaigns.length > 0 && (campaigns.length === 0 || campaigns.some((c) => !old.campaigns.includes(c)))) return refuse('SCOPE_WIDENING_REFUSED');
  if (campaigns.length > 0 && !(classes.length === 1 && classes[0] === 'AUDIT_HISTORY')) return refuse('CAMPAIGN_SCOPE_ONLY_WITH_AUDIT_HISTORY');
  const narrower = classes.length < old.classes.length || (old.exportAllowed && !exportAllowed) || (campaigns.length > 0 && (old.campaigns.length === 0 || campaigns.length < old.campaigns.length));
  if (!narrower) return refuse('NOT_A_REDUCTION');
  if (ledger.entries.length >= AUDITOR_LEDGER_MAX_ENTRIES) return refuse('LEDGER_FULL');
  const revoked: AuditorGrantEntry = Object.freeze({ ...old, revokedAtMs: nowMs, revokedBy: who, revokeRequestId: req.requestId });
  const entry: AuditorGrantEntry = Object.freeze({ grantId: `ag_${ledger.entries.length + 1}`, tenantId: old.tenantId, actor: old.actor, classes: Object.freeze(classes), campaigns: Object.freeze(campaigns), exportAllowed,
    grantedAtMs: nowMs, expiresAtMs: old.expiresAtMs, grantedBy: who, grantRequestId: req.requestId, revokedAtMs: null, revokedBy: null, revokeRequestId: null });
  return { status: 'PLANNED', entry, ledger: Object.freeze({ version: ledger.version + 1, entries: Object.freeze([...ledger.entries.map((e, i) => (i === idx ? revoked : e)), entry]) }) };
}

/** `ANY` = the actor's own "my access" view (any live grant of this installation). `campaignDeferred` = the guard admits a campaign-restricted grant and the HANDLER must re-check with the request's `campaignId` (the decisions list). */
export type AuditorNeed = { readonly evidenceClass: AuditorEvidenceClass | 'ANY'; readonly export?: boolean; readonly campaignId?: string; readonly campaignDeferred?: boolean };
export type AuditorDecision =
  | { allow: true; entry: AuditorGrantEntry }
  | { allow: false; code: 'NO_ACTOR' | 'NO_GRANT' | 'EXPIRED' | 'REVOKED' | 'OUT_OF_SCOPE' | 'EXPORT_NOT_GRANTED' | 'CAMPAIGN_OUT_OF_SCOPE' | 'CAMPAIGN_FILTER_REQUIRED' };
/**
 * The ONE authorisation decision for an auditor call, recomputed from the ledger on every call (never cached, never from the client). Entries of another installation or of another actor
 * are invisible. Codes distinguish revoked/expired for the audit trail; the caller shows a person who holds no grant at all only the generic refusal.
 */
export function evaluateAuditorAccess(ledger: AuditorLedger, actor: ActorRef, tenantId: string, nowMs: number, need: AuditorNeed): AuditorDecision {
  const ref = refOf(actor);
  if (ref === null || typeof tenantId !== 'string' || !Number.isInteger(nowMs)) return { allow: false, code: 'NO_ACTOR' };
  const mine = ledger.entries.filter((e) => e.actor === ref && e.tenantId === tenantId);
  if (mine.length === 0) return { allow: false, code: 'NO_GRANT' };
  const liveOnes = mine.filter((e) => live(e, nowMs));
  if (liveOnes.length === 0) return { allow: false, code: mine.some((e) => e.revokedAtMs !== null) && !mine.some((e) => e.revokedAtMs === null && nowMs >= e.expiresAtMs) ? 'REVOKED' : 'EXPIRED' };
  let code: Exclude<AuditorDecision, { allow: true }>['code'] = 'OUT_OF_SCOPE';
  for (const e of liveOnes) {
    if (need.evidenceClass !== 'ANY' && !e.classes.includes(need.evidenceClass)) continue;
    if (need.export === true && !e.exportAllowed) { code = 'EXPORT_NOT_GRANTED'; continue; }
    if (e.campaigns.length > 0 && need.evidenceClass !== 'ANY' && need.campaignDeferred !== true) {
      if (need.campaignId === undefined) { code = 'CAMPAIGN_FILTER_REQUIRED'; continue; }
      if (!e.campaigns.includes(need.campaignId)) { code = 'CAMPAIGN_OUT_OF_SCOPE'; continue; }
    }
    return { allow: true, entry: e };
  }
  return { allow: false, code };
}
/** The live entries of an actor for the auditor's own "my access" view (no other actor's entry is ever returned). */
export function liveGrantsOf(ledger: AuditorLedger, actor: ActorRef, tenantId: string, nowMs: number): readonly AuditorGrantEntry[] {
  const ref = refOf(actor); if (ref === null) return [];
  return ledger.entries.filter((e) => e.actor === ref && e.tenantId === tenantId && live(e, nowMs));
}

// ---- identity erasure (R76 B) ----------------------------------------------------------------------------------------------------------------------------
/** The three pseudonym fields of every entry naming `ref` (all pseudonyms when null) become AUDITOR_ERASED_REF; the entry stays as history and an erased entry grants nothing to anyone. Pure. */
export function eraseActorFromAuditorLedger(l: AuditorLedger, ref: string | null): { ledger: AuditorLedger; changed: number } {
  const hit = (v: string | null): boolean => v !== null && v !== AUDITOR_ERASED_REF && (ref === null || v === ref);
  let changed = 0;
  const entries = l.entries.map((e) => {
    if (!(hit(e.actor) || hit(e.grantedBy) || hit(e.revokedBy))) return e;
    changed++;
    return { ...e, actor: hit(e.actor) ? AUDITOR_ERASED_REF : e.actor, grantedBy: hit(e.grantedBy) ? AUDITOR_ERASED_REF : e.grantedBy, revokedBy: e.revokedBy !== null && hit(e.revokedBy) ? AUDITOR_ERASED_REF : e.revokedBy };
  });
  return { ledger: changed === 0 ? l : { version: l.version + 1, entries }, changed };
}
export function auditorLedgerRefCounts(l: AuditorLedger): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of l.entries) for (const r of new Set([e.actor, e.grantedBy, e.revokedBy])) if (r !== null && r !== AUDITOR_ERASED_REF) m.set(r, (m.get(r) ?? 0) + 1);
  return m;
}

export type AuditorCas = { ok: true } | { ok: false; current: AuditorLedger };
/** Port of the ledger store (defined in the domain so the registry and infra depend on the domain only). */
export interface AuditorGrantStore {
  /** Always a fresh read: authority is never served from a cache. A stored ledger that fails validation THROWS (fail closed). */
  read(): Promise<AuditorLedger>;
  compareAndSet(expectedVersion: number, next: AuditorLedger): Promise<AuditorCas>;
}
