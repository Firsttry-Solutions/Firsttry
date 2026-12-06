/**
 * Server-side authorisation for privileged FirstTry operations (evidence collection, exports, scheduling).
 * Dashboard visibility is NOT authorisation: any user who can view a dashboard can call any resolver key through the bridge, so every
 * privileged resolver must call this itself. The check is the calling user's own Jira global ADMINISTER permission, read from Jira
 * (GET /rest/api/3/mypermissions) with the invoking user's identity. Fail closed: any error or ambiguity denies.
 */
import api from '@forge/api';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag
const { route } = require('@forge/api') as typeof import('@forge/api');

export const ADMIN_REQUIRED_MESSAGE = 'Jira administrator permission is required for this action.';

/**
 * ADMIN: Jira says the invoking user holds ADMINISTER. NOT_ADMIN: Jira says the user does not. UNAVAILABLE: the permission could not be established
 * (HTTP 429 or 5xx, timeout/exception, no response, or a response that does not state the permission). Anything but ADMIN is denied; the distinction
 * only lets the caller give the right reason (a rate-limited check is not "you are not an administrator").
 */
export type AdminCheck = 'ADMIN' | 'NOT_ADMIN' | 'UNAVAILABLE';

export async function checkJiraAdmin(): Promise<AdminCheck> {
  let resp: any;
  try {
    resp = await (api as any).asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, { headers: { Accept: 'application/json' } });
  } catch {
    return 'UNAVAILABLE';          // no invoking user, network error or timeout: not established
  }
  if (!resp) return 'UNAVAILABLE';
  if (resp.ok !== true) return (resp.status === 429 || resp.status === 408 || resp.status >= 500) ? 'UNAVAILABLE' : 'NOT_ADMIN';
  let body: any;
  try { body = await resp.json(); } catch { return 'UNAVAILABLE'; }
  // Jira returns permissions as an object keyed by permission key: { permissions: { ADMINISTER: { havePermission: true } } }
  const have = body?.permissions?.ADMINISTER?.havePermission;
  return have === true ? 'ADMIN' : have === false ? 'NOT_ADMIN' : 'UNAVAILABLE';
}

export async function isJiraAdmin(): Promise<boolean> {
  return (await checkJiraAdmin()) === 'ADMIN';
}

export const ADMIN_CHECK_UNAVAILABLE_MESSAGE = 'Jira administrator permission could not be verified right now (Jira is busy or unavailable). Nothing was read or changed. Try again shortly.';

export function forbiddenResult() {
  return { ok: false, status: 'FORBIDDEN', reason: ADMIN_REQUIRED_MESSAGE, debugCode: 'ADMIN_REQUIRED' };
}

/** Denial for a check that was not ADMIN: the reason follows what is known, never weakening the denial. */
export function deniedResult(check: AdminCheck) {
  return check === 'UNAVAILABLE'
    ? { ok: false, status: 'UNAVAILABLE', reason: ADMIN_CHECK_UNAVAILABLE_MESSAGE, debugCode: 'ADMIN_CHECK_UNAVAILABLE' }
    : forbiddenResult();
}
