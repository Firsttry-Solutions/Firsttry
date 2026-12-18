/**
 * Serve identity check: is the UI bundle that is executing the one that was deployed, and does it agree with the backend?
 *
 * The deployed entry script is a stable name (./app.js, no hash in the filename), so the filename cannot carry the SHA. A
 * filename-SHA comparison is therefore only meaningful when the loaded script name does carry a hash (app.<hex>.js); when it does not,
 * the filename check is reported as UNVERIFIABLE (never as a mismatch). A real mismatch is still reported when:
 *  - a hashed entry filename disagrees with the bundled SHA, or
 *  - the backend reports a build SHA that disagrees with the bundled UI SHA.
 * Pure function: no DOM, no logging. The result is for console / sanitised backend relay only, never for customer rendering.
 */
export type ServeIdentityStatus = 'OK' | 'MISMATCH' | 'UNVERIFIABLE';

export interface ServeIdentityResult {
  status: ServeIdentityStatus;
  filenameCheck: 'MATCH' | 'MISMATCH' | 'NOT_APPLICABLE';
  backendCheck: 'MATCH' | 'MISMATCH' | 'NOT_AVAILABLE';
  reason: string;
}

const HASHED_ENTRY = /\/app\.([0-9a-f]{7,40})\.js(?:[?#]|$)/i;

function shaAgrees(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
}

export function evaluateServeIdentity(input: { runtimeSha: string | null | undefined; scriptSrcs: string[]; backendSha?: string | null }): ServeIdentityResult {
  const runtime = (input.runtimeSha || '').trim();
  if (!runtime || runtime === 'UNKNOWN' || runtime === 'UNSET') {
    return { status: 'UNVERIFIABLE', filenameCheck: 'NOT_APPLICABLE', backendCheck: 'NOT_AVAILABLE', reason: 'bundled SHA unavailable' };
  }
  let filenameCheck: ServeIdentityResult['filenameCheck'] = 'NOT_APPLICABLE';
  for (const src of input.scriptSrcs) {
    const m = HASHED_ENTRY.exec(src || '');
    if (m) { filenameCheck = shaAgrees(runtime, m[1]) ? 'MATCH' : 'MISMATCH'; break; }
  }
  let backendCheck: ServeIdentityResult['backendCheck'] = 'NOT_AVAILABLE';
  const backend = (input.backendSha || '').trim();
  if (backend && backend !== 'UNSET' && backend !== 'unknown') backendCheck = shaAgrees(runtime, backend) ? 'MATCH' : 'MISMATCH';

  if (filenameCheck === 'MISMATCH' || backendCheck === 'MISMATCH') {
    return { status: 'MISMATCH', filenameCheck, backendCheck, reason: filenameCheck === 'MISMATCH' ? 'entry filename hash differs from bundled SHA' : 'backend build SHA differs from bundled SHA' };
  }
  if (filenameCheck === 'MATCH' || backendCheck === 'MATCH') return { status: 'OK', filenameCheck, backendCheck, reason: 'identity confirmed' };
  return { status: 'UNVERIFIABLE', filenameCheck, backendCheck, reason: 'entry filename carries no hash and no backend SHA was provided' };
}
