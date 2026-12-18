/**
 * WS6 (XP22 rank 4) GitHub MAPPERS over fake fixtures: repository collaborators -> NormalisedGrant, Copilot seats -> licence holders. FIXTURE CONTRACT ONLY; no platform support is claimed.
 * Forge has no egress: a real collection needs an owner-approved hosted architecture (gate G-GH/G-ARCH). docs.github.com is NOT reachable from this session; shapes come from
 * priv/xplat/github_feasibility.md (earlier-session verification, NOT re-fetched now):
 *  - GET /repos/{owner}/{repo}/collaborators   [{id,login,type,site_admin,permissions{...},role_name}]  "role_name is the highest role assigned ... after considering all sources of grants ... There is presently
 *    not a way to differentiate between an organization level grant and a repository level grant" (quoted in the research note) => every grant is source=UNKNOWN.
 *  - GET /orgs/{org}/copilot/billing/seats      {total_seats, seats:[{created_at,updated_at,pending_cancellation_date,last_activity_at,last_activity_editor,plan_type,assignee{id,login,type}}]}
 *    UNVERIFIED in full: the seat shape is from general knowledge of the API and was not confirmed against the docs; total_seats counts ASSIGNED seats, not purchased ones, so purchased units are unknown.
 * Privacy: numeric ids become platform-qualified pseudonyms; login, e-mail, avatar and html urls are never copied.
 */
import { derivePlatformActor, makeResourceRef, type Coverage } from '../contracts';
import type { ActorHmac } from '../../enterprise/actorRef';
import { parseUtcIso } from '../../enterprise/canonical';
import type { LicenceHolder, LicenceProduct } from '../licenceWaste';
import type { GrantMapResult, NormalisedGrant } from '../normalised';
import { ownField as own, sortGrants } from '../normalised';

export const GITHUB_MAX_RECORDS = 10_000;
export const COPILOT_SEAT_PRODUCT = 'github.copilot.seat';
export interface GithubMapContext { readonly org: string; readonly nowUtc: string; readonly hmac: ActorHmac; /** false when the response had a further page that was not supplied (Link header rel=next). */ readonly pageComplete: boolean }
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const numId = (v: unknown): string | null => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : null);
const LEVEL = /^[A-Za-z0-9_ -]{1,50}$/;

export function mapCollaborators(repo: { readonly id: number; readonly name: string }, body: unknown, c: GithubMapContext): GrantMapResult {
  if (!Array.isArray(body)) return { grants: [], skipped: 0, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const rid = numId(repo.id); if (!rid) throw new Error('REPO_ID_INVALID');
  const resource = makeResourceRef('GITHUB', c.org, 'CONTAINER', 'github.repository', rid, repo.name);
  const reasons = new Set<string>(); const grants: NormalisedGrant[] = []; let skipped = 0;
  const rows = body.length > GITHUB_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), body.slice(0, GITHUB_MAX_RECORDS)) : body;
  for (const r of rows) {
    const o = obj(r); const id = numId(own(o, 'id')); const role = own(o, 'role_name');
    if (!o || !id || typeof role !== 'string' || !LEVEL.test(role)) { skipped++; continue; }
    grants.push(Object.freeze({ platform: 'GITHUB', principal: derivePlatformActor('GITHUB', c.org, id, c.hmac), resource, effectiveLevel: role, source: 'UNKNOWN', activation: 'NOT_APPLICABLE', dataset: 'repository-collaborators', observedAtUtc: c.nowUtc, coverage: 'COMPLETE' as Coverage }));
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED'); if (!c.pageComplete) reasons.add('MORE_PAGES_NOT_FETCHED');
  const coverage: Coverage = reasons.size === 0 ? 'COMPLETE' : grants.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  return { grants: sortGrants(grants).map((g) => (coverage === 'COMPLETE' ? g : { ...g, coverage })), skipped, coverage, reasons: [...reasons].sort() };
}

export interface SeatParse { readonly product: LicenceProduct; readonly holders: readonly LicenceHolder[]; readonly pendingCancellation: number; readonly skipped: number; readonly coverage: Coverage; readonly reasons: readonly string[] }
/** Seats already scheduled for cancellation are not waste candidates (excluded, counted). A null last_activity_at is activity UNKNOWN (the activity window is not documented in the fetched material), never inactive. */
export function mapCopilotSeats(body: unknown, c: GithubMapContext): SeatParse {
  const seats = own(body, 'seats'); const empty = { product: { id: COPILOT_SEAT_PRODUCT, label: 'Copilot seat', enabledUnits: null, consumedUnits: null } as LicenceProduct, holders: [], pendingCancellation: 0, skipped: 0 };
  if (!Array.isArray(seats)) return { ...empty, coverage: 'FAILED', reasons: ['PAGE_SHAPE_INVALID'] };
  const reasons = new Set<string>(); const holders: LicenceHolder[] = []; let skipped = 0; let pending = 0;
  const rows = seats.length > GITHUB_MAX_RECORDS ? (reasons.add('RECORD_LIMIT_REACHED'), seats.slice(0, GITHUB_MAX_RECORDS)) : seats;
  for (const r of rows) {
    const o = obj(r); const a = obj(own(o, 'assignee')); const id = numId(own(a, 'id'));
    if (!o || !id) { skipped++; continue; }
    if (typeof own(o, 'pending_cancellation_date') === 'string') { pending++; continue; }
    const la = own(o, 'last_activity_at'); const t = typeof la === 'string' ? parseUtcIso(la) : null;
    if (typeof la === 'string' && t === null) { reasons.add('ACTIVITY_DATE_INVALID'); }
    holders.push({ principal: derivePlatformActor('GITHUB', c.org, id, c.hmac), productIds: [COPILOT_SEAT_PRODUCT], lastActivityUtc: t === null ? null : (la as string), activityKnown: t !== null });
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED'); if (!c.pageComplete) reasons.add('MORE_PAGES_NOT_FETCHED');
  const coverage: Coverage = reasons.size === 0 ? 'COMPLETE' : holders.length > 0 || skipped === 0 ? 'PARTIAL' : 'FAILED';
  return { product: { id: COPILOT_SEAT_PRODUCT, label: 'Copilot seat', enabledUnits: null, consumedUnits: holders.length }, holders, pendingCancellation: pending, skipped, coverage, reasons: [...reasons].sort() };
}
