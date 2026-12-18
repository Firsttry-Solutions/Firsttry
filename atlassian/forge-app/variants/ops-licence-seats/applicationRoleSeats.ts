/**
 * VARIANT-ONLY (never imported from src/): read-only reader of Jira application-role SEAT FACTS over GET /rest/api/3/applicationrole, which needs the granular scope read:application-role:jira ONLY
 * (never manage:jira-configuration). Default OFF (ENTERPRISE_LICENCE_SEATS exactly 'true'); not in the shipped manifest; no production activation. It states what the platform REPORTS and separates it from what is NOT measured:
 *   reportedSeats      numberOfSeats as reported for the role (an entitlement figure from the platform, not a contract)
 *   consumedSeats      userCount as reported for the role (what Jira counts against the role)
 *   remainingSeats     remainingSeats as reported
 *   accountActivity / billableUsers / contractualExpenditure / realisedSavings   ALWAYS 'NOT_MEASURED' here: account activity comes from the inactivity report, billable users and spend need a billing source this app does not read, and no saving is claimed.
 * Complete-or-unknown: a malformed answer, a non-OK outcome or an unexpected shape is UNKNOWN for that role (never zero, never invented).
 */
import type { PortOutcome } from '../../src/domain/enterprise/writes/writePort';

export const LICENCE_SEATS_FLAG = 'ENTERPRISE_LICENCE_SEATS' as const;
export const REQUIRED_SCOPE = 'read:application-role:jira' as const;
export const licenceSeatsEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[LICENCE_SEATS_FLAG] === 'true';
export type GetJson = (path: string) => Promise<PortOutcome<unknown>>;
const NM = 'NOT_MEASURED' as const; const MAX_ROLES = 50;
export interface RoleSeatFacts { readonly key: string; readonly reportedSeats: number | 'UNLIMITED' | 'UNKNOWN'; readonly consumedSeats: number | 'UNKNOWN'; readonly remainingSeats: number | 'UNLIMITED' | 'UNKNOWN'; readonly seatsConsistent: boolean | 'UNKNOWN' }
export interface SeatReport { readonly status: 'READ' | 'UNKNOWN'; readonly reason?: string; readonly roles: readonly RoleSeatFacts[]; readonly accountActivity: typeof NM; readonly billableUsers: typeof NM; readonly contractualExpenditure: typeof NM; readonly realisedSavings: typeof NM; readonly statement: string }
const STATEMENT = 'Seat figures are what Jira reports per application role. They are not billable users, not a contract, not spend and not a saving; none of those is measured here and no saving is claimed.';
const nat = (v: unknown): number | 'UNKNOWN' => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 'UNKNOWN');
const base = { accountActivity: NM, billableUsers: NM, contractualExpenditure: NM, realisedSavings: NM, statement: STATEMENT } as const;
const unknown = (reason: string): SeatReport => ({ status: 'UNKNOWN', reason, roles: [], ...base });

export async function readApplicationRoleSeats(getJson: GetJson): Promise<SeatReport> {
  const r = await getJson('/rest/api/3/applicationrole'); if (r.status !== 'OK') return unknown(r.status === 'FORBIDDEN' ? 'SCOPE_OR_PERMISSION_MISSING' : 'READ_FAILED');
  const body = r.value; if (!Array.isArray(body) || body.length > MAX_ROLES) return unknown('UNEXPECTED_SHAPE');
  const roles: RoleSeatFacts[] = []; const seen = new Set<string>();
  for (const x of body) {
    const o = x as Record<string, unknown>; if (!o || typeof o !== 'object' || typeof o.key !== 'string' || !/^[a-z0-9._-]{1,80}$/i.test(o.key) || seen.has(o.key)) return unknown('UNEXPECTED_SHAPE'); seen.add(o.key);
    const unlimited = o.hasUnlimitedSeats === true; const total = unlimited ? 'UNLIMITED' as const : nat(o.numberOfSeats); const used = nat(o.userCount); const left = unlimited ? 'UNLIMITED' as const : nat(o.remainingSeats);
    const consistent = typeof total === 'number' && typeof used === 'number' && typeof left === 'number' ? total - used === left : 'UNKNOWN' as const;
    roles.push({ key: o.key, reportedSeats: total, consumedSeats: used, remainingSeats: left, seatsConsistent: consistent });
  }
  return { status: 'READ', roles: roles.sort((a, b) => a.key.localeCompare(b.key)), ...base };
}
