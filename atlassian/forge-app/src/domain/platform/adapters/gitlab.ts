/**
 * WS6 (XP22 rank 5) GitLab MAPPERS over fake fixtures: group members/all -> NormalisedGrant, billable_members -> seat-waste holders. FIXTURE CONTRACT ONLY; no platform support is claimed.
 * docs.gitlab.com is NOT reachable from this session; shapes and quotes come from priv/xplat/gitlab_feasibility.md (earlier-session verification, NOT re-fetched now):
 *  - GET /groups/:id/members/all   [{id,username,name,state,access_level,created_at,expires_at,...}] "including inherited members ... only its membership with the highest access_level is returned.
 *    This represents the effective permission of the user" => no provenance => source=UNKNOWN. Access levels 0 none, 5 minimal, 10 guest, 15 planner, 20 reporter, 30 developer, 40 maintainer, 50 owner, 60 admin.
 *  - GET /groups/:id/billable_members   [{id,username,name,state,last_activity_on,membership_type,removable,created_at,last_login_at,...}]  top-level groups only; Owner role needed.
 *    UNVERIFIED: last_activity_on is a date (YYYY-MM-DD) and null means never active. Seats PURCHASED are not in this response, so enabledUnits is null and only inactive-seat counts are computed.
 * Privacy: numeric ids become platform-qualified pseudonyms; username, name, e-mail, avatar and web urls are never copied.
 */
import { derivePlatformActor, makeResourceRef, type Coverage } from '../contracts';
import type { ActorHmac } from '../../enterprise/actorRef';
import type { LicenceHolder, LicenceProduct } from '../licenceWaste';
import type { GrantMapResult, NormalisedGrant } from '../normalised';
import { ownField as own, sortGrants } from '../normalised';

export const GITLAB_ACCESS_LEVELS: Readonly<Record<string, string>> = Object.freeze({ '0': 'NO_ACCESS', '5': 'MINIMAL', '10': 'GUEST', '15': 'PLANNER', '20': 'REPORTER', '30': 'DEVELOPER', '40': 'MAINTAINER', '50': 'OWNER', '60': 'ADMIN' });
export const GITLAB_MAX_RECORDS = 10_000;
export const GITLAB_SEAT_PRODUCT = 'gitlab.seat';
/** A billable member with null last_activity_on has never been active, so no report window bounds the evidence: callers use this as `activityWindowDays`. */
export const GITLAB_ACTIVITY_WINDOW_DAYS = 3650;
export interface GitlabMapContext { readonly group: { readonly id: number; readonly path: string }; readonly nowUtc: string; readonly hmac: ActorHmac; readonly pageComplete: boolean }
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const numId = (v: unknown): string | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : null);
const scopeOf = (g: { id: number }) => `group-${g.id}`;

export function mapMembersAll(body: unknown, c: GitlabMapContext): GrantMapResult {
  if (!Array.isArray(body)) return { grants: [], skipped: 0, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const gid = numId(c.group.id); if (!gid) throw new Error('GROUP_ID_INVALID');
  const resource = makeResourceRef('GITLAB', scopeOf(c.group), 'CONTAINER', 'gitlab.group', gid, c.group.path);
  const reasons = new Set<string>(); const grants: NormalisedGrant[] = []; let skipped = 0;
  const rows = body.length > GITLAB_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), body.slice(0, GITLAB_MAX_RECORDS)) : body;
  for (const r of rows) {
    const o = obj(r); const id = numId(own(o, 'id')); const lvl = own(o, 'access_level');
    if (!o || !id || typeof lvl !== 'number' || !Object.prototype.hasOwnProperty.call(GITLAB_ACCESS_LEVELS, String(lvl))) { skipped++; continue; }
    const state = own(o, 'state'); if (state !== undefined && state !== 'active') { reasons.add('NON_ACTIVE_MEMBERS_EXCLUDED'); continue; }
    grants.push(Object.freeze({ platform: 'GITLAB', principal: derivePlatformActor('GITLAB', scopeOf(c.group), id, c.hmac), resource, effectiveLevel: GITLAB_ACCESS_LEVELS[String(lvl)], source: 'UNKNOWN', activation: 'NOT_APPLICABLE', dataset: 'group-members-all', observedAtUtc: c.nowUtc, coverage: 'COMPLETE' as Coverage }));
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED'); if (!c.pageComplete) reasons.add('MORE_PAGES_NOT_FETCHED');
  const partial = reasons.has('RECORDS_SKIPPED_MALFORMED') || reasons.has('MORE_PAGES_NOT_FETCHED') || reasons.has('RECORD_LIMIT_REACHED') || reasons.has('NON_ACTIVE_MEMBERS_EXCLUDED');
  const coverage: Coverage = !partial ? 'COMPLETE' : grants.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  return { grants: sortGrants(grants).map((g) => (coverage === 'COMPLETE' ? g : { ...g, coverage })), skipped, coverage, reasons: [...reasons].sort() };
}

export interface BillableParse { readonly product: LicenceProduct; readonly holders: readonly LicenceHolder[]; readonly skipped: number; readonly coverage: Coverage; readonly reasons: readonly string[] }
export function mapBillableMembers(body: unknown, c: GitlabMapContext): BillableParse {
  const product = (n: number | null): LicenceProduct => ({ id: GITLAB_SEAT_PRODUCT, label: 'Billable seat', enabledUnits: null, consumedUnits: n });
  if (!Array.isArray(body)) return { product: product(null), holders: [], skipped: 0, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const reasons = new Set<string>(); const holders: LicenceHolder[] = []; let skipped = 0; const seen = new Set<string>();
  const rows = body.length > GITLAB_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), body.slice(0, GITLAB_MAX_RECORDS)) : body;
  for (const r of rows) {
    const o = obj(r); const id = numId(own(o, 'id'));
    if (!o || !id || seen.has(id) || !Object.prototype.hasOwnProperty.call(o, 'last_activity_on')) { skipped++; continue; }
    seen.add(id);
    const la = own(o, 'last_activity_on'); let when: string | null = null; let known = true;
    if (la === null) when = null;
    else if (typeof la === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(la) && !Number.isNaN(Date.parse(`${la}T00:00:00Z`))) when = `${la}T00:00:00Z`;
    else { known = false; reasons.add('ACTIVITY_DATE_INVALID'); }
    holders.push({ principal: derivePlatformActor('GITLAB', scopeOf(c.group), id, c.hmac), productIds: [GITLAB_SEAT_PRODUCT], lastActivityUtc: when, activityKnown: known });
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED'); if (!c.pageComplete) reasons.add('MORE_PAGES_NOT_FETCHED');
  const coverage: Coverage = reasons.size === 0 ? 'COMPLETE' : holders.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  return { product: product(holders.length), holders, skipped, coverage, reasons: [...reasons].sort() };
}
