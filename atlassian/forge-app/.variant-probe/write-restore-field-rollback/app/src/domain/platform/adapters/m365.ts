/**
 * WS6 (XP22, rank 3) Microsoft 365 licence-data MAPPER over fake fixtures. FIXTURE CONTRACT ONLY: no platform support is claimed. Forge has no egress, so a real collection needs an
 * owner-approved hosted architecture (gate G-ARCH/G-M365); this file only parses already-supplied documents.
 *
 * Documented shapes (Microsoft Graph v1.0; learn.microsoft.com is NOT reachable from this session, so these come from priv/xplat/microsoft_365_feasibility.md and entra_id_feasibility.md, which
 * record them as verified in an earlier session; they were NOT re-fetched now):
 *  - GET /subscribedSkus   (LicenseAssignment.Read.All)  {value:[{id,skuId,skuPartNumber,capabilityStatus,consumedUnits,prepaidUnits:{enabled,suspended,warning},appliesTo,servicePlans[]}]}
 *  - GET /reports/getOffice365ActiveUserDetail(period='D180')  (Reports.Read.All)  CSV with a header row; columns include `User Principal Name`, `Is Deleted`, `Has <workload> License`, `<workload> Last Activity Date`.
 *  - GET /users?$select=id,userPrincipalName,assignedLicenses   (User.Read.All)  {value:[{id,userPrincipalName,assignedLicenses:[{skuId,disabledPlans}]}]}
 * UNVERIFIED: exact column order and spelling in every tenant (the parser is header-driven and requires only the two named columns); that `prepaidUnits.enabled` is the billed quantity for every SKU
 * (free and trial SKUs also report enabled units, so unassigned units there are NOT waste: the calculator only attaches a price to a product the owner prices); the tenant privacy setting that
 * conceals user names in reports (then no row joins to a user and every holder is reported unattributed, never guessed).
 * Privacy: user principal names, display names and object ids never leave this module: holders carry a platform-qualified pseudonym only.
 */
import { derivePlatformActor } from '../contracts';
import type { ActorHmac } from '../../enterprise/actorRef';
import { parseUtcIso } from '../../enterprise/canonical';
import type { LicenceHolder, LicenceProduct } from '../licenceWaste';
import { ownField as own } from '../normalised';

export const M365_MAX_CSV_BYTES = 50 * 1024 * 1024;
export const M365_MAX_ROWS = 1_000_000;
export const M365_MAX_SKUS = 500;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export interface SkuParse { readonly products: readonly LicenceProduct[]; readonly skipped: number; readonly notComparable: readonly string[]; readonly reasons: readonly string[] }
/** Only an Enabled SKU has a billing-comparable unit count; Warning/Suspended/LockedOut/Deprovisioned keep consumed units but enabledUnits = null (no waste figure). */
export function parseSubscribedSkus(body: unknown): SkuParse {
  const v = own(body, 'value');
  if (!Array.isArray(v)) return { products: [], skipped: 0, notComparable: [], reasons: ['PAGE_SHAPE_INVALID'] };
  const products: LicenceProduct[] = []; const notComparable: string[] = []; let skipped = 0; const reasons = new Set<string>();
  const rows = v.length > M365_MAX_SKUS ? (reasons.add('SKU_LIMIT_REACHED'), v.slice(0, M365_MAX_SKUS)) : v;
  const seen = new Set<string>();
  for (const r of rows) {
    const o = obj(r); const skuId = own(o, 'skuId'); const pre = obj(own(o, 'prepaidUnits')); const part = own(o, 'skuPartNumber');
    if (!o || typeof skuId !== 'string' || !GUID.test(skuId) || seen.has(skuId.toLowerCase()) || typeof part !== 'string' || !/^[A-Za-z0-9_]{1,100}$/.test(part)) { skipped++; continue; }
    seen.add(skuId.toLowerCase());
    const status = own(o, 'capabilityStatus'); const enabled = pre ? own(pre, 'enabled') : undefined; const consumed = own(o, 'consumedUnits');
    const billable = status === 'Enabled';
    if (!billable) notComparable.push(part);
    products.push({ id: skuId.toLowerCase(), label: part, enabledUnits: billable && typeof enabled === 'number' ? enabled : null, consumedUnits: typeof consumed === 'number' ? consumed : null });
  }
  if (skipped) reasons.add('RECORDS_SKIPPED_MALFORMED');
  return { products, skipped, notComparable: notComparable.sort(), reasons: [...reasons].sort() };
}

export interface CsvParse { readonly header: readonly string[]; readonly rows: readonly (readonly string[])[]; readonly malformedRows: number; readonly truncated: boolean }
/** Minimal RFC 4180 reader: BOM, CRLF/LF, quoted fields with doubled quotes. Never evaluates anything; NUL bytes and oversize input are rejected. */
export function parseCsv(text: string): CsvParse | null {
  if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > M365_MAX_CSV_BYTES || text.includes('\u0000')) return null;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const all: string[][] = []; let row: string[] = []; let f = ''; let q = false; let bad = 0; let truncated = false;
  const endRow = () => { row.push(f); f = ''; if (!(row.length === 1 && row[0] === '')) all.push(row); row = []; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; continue; }
    if (ch === '"' && f === '') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; endRow(); if (all.length > M365_MAX_ROWS + 1) { truncated = true; break; } }
    else f += ch;
  }
  if (!truncated) { if (q) bad++; if (f !== '' || row.length > 0) endRow(); }
  if (all.length === 0) return null;
  const header = all[0].map((h) => h.trim());
  const rows = all.slice(1).filter((r) => { if (r.length !== header.length) { bad++; return false; } return true; });
  return { header, rows, malformedRows: bad, truncated };
}

export interface ActivityRow { readonly upn: string; readonly lastActivityDate: string | null; readonly deleted: boolean }
export interface UsageParse { readonly rows: readonly ActivityRow[]; readonly skipped: number; readonly reasons: readonly string[] }
/** Header-driven: requires `User Principal Name`; `Is Deleted` and every column ending in `Last Activity Date` are optional. Latest date across workloads wins; invalid dates are ignored (never guessed). */
export function parseActiveUserDetailCsv(text: string): UsageParse {
  const c = parseCsv(text);
  if (!c) return { rows: [], skipped: 0, reasons: ['CSV_INVALID'] };
  const iU = c.header.indexOf('User Principal Name'); const iD = c.header.indexOf('Is Deleted');
  if (iU < 0) return { rows: [], skipped: 0, reasons: ['CSV_HEADER_MISSING_USER_PRINCIPAL_NAME'] };
  const act = c.header.map((h, i) => (/ Last Activity Date$/.test(h) ? i : -1)).filter((i) => i >= 0);
  const reasons = new Set<string>(); if (act.length === 0) reasons.add('NO_ACTIVITY_COLUMNS');
  if (c.truncated) reasons.add('ROW_LIMIT_REACHED'); if (c.malformedRows) reasons.add('ROWS_SKIPPED_MALFORMED');
  const rows: ActivityRow[] = []; let skipped = c.malformedRows;
  for (const r of c.rows) {
    const upn = r[iU].trim().toLowerCase();
    if (upn === '' || upn.length > 320) { skipped++; continue; }
    let best: string | null = null;
    for (const i of act) { const d = r[i].trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { if (d !== '') { skipped++; reasons.add('ACTIVITY_DATE_INVALID'); } continue; } const iso = `${d}T00:00:00Z`; if (parseUtcIso(iso) === null) { reasons.add('ACTIVITY_DATE_INVALID'); continue; } if (best === null || iso > best) best = iso; }
    rows.push({ upn, lastActivityDate: best, deleted: iD >= 0 && r[iD].trim().toLowerCase() === 'true' });
  }
  return { rows, skipped, reasons: [...reasons].sort() };
}

export interface UserLicences { readonly byUpn: ReadonlyMap<string, { readonly objectId: string; readonly skuIds: readonly string[] }>; readonly skipped: number }
export function parseUsersWithLicences(body: unknown): UserLicences {
  const v = own(body, 'value'); const m = new Map<string, { objectId: string; skuIds: string[] }>(); let skipped = 0;
  if (!Array.isArray(v)) return { byUpn: m, skipped: 0 };
  for (const r of v) {
    const o = obj(r); const id = own(o, 'id'); const upn = own(o, 'userPrincipalName'); const al = own(o, 'assignedLicenses');
    if (!o || typeof id !== 'string' || !GUID.test(id) || typeof upn !== 'string' || upn.length === 0 || upn.length > 320 || !Array.isArray(al)) { skipped++; continue; }
    const skuIds = al.map((a) => own(a, 'skuId')).filter((x): x is string => typeof x === 'string' && GUID.test(x)).map((x) => x.toLowerCase());
    m.set(upn.toLowerCase(), { objectId: id.toLowerCase(), skuIds: [...new Set(skuIds)].sort() });
  }
  return { byUpn: m, skipped };
}

/** Joins activity rows with the user/licence list. A row with no matching user is a holder with unknown products; a licensed user with no activity row has unknown activity. Deleted users are excluded. */
export function buildHolders(scope: string, usage: UsageParse, users: UserLicences | null, hmac: ActorHmac): { holders: LicenceHolder[]; unmatchedActivityRows: number; usersWithoutActivityRow: number } {
  const holders: LicenceHolder[] = []; let unmatched = 0; const seen = new Set<string>();
  for (const r of usage.rows) {
    seen.add(r.upn);
    if (r.deleted) continue;
    const u = users?.byUpn.get(r.upn); if (users && !u) unmatched++;
    holders.push({ principal: derivePlatformActor('M365', scope, u ? u.objectId : r.upn, hmac), productIds: u ? u.skuIds : null, lastActivityUtc: r.lastActivityDate, activityKnown: true });
  }
  let without = 0;
  if (users) for (const [upn, u] of users.byUpn) { if (seen.has(upn) || u.skuIds.length === 0) continue; without++; holders.push({ principal: derivePlatformActor('M365', scope, u.objectId, hmac), productIds: u.skuIds, lastActivityUtc: null, activityKnown: false }); }
  return { holders, unmatchedActivityRows: unmatched, usersWithoutActivityRow: without };
}
