/**
 * S0 probe engine (NON-PRODUCTION). Pure: every effect goes through the injected transport and sleep, so the same code runs in tests and in the variant build.
 * The caller supplies a probe id, fixture parameters and subject ALIASES only; the path, query, method and body are built here from the probe table and validated values. The build label is NOT an input of the caller (the module passes the label derived from the generated build configuration).
 * Subject aliases are resolved to account ids from the owner's deployment configuration; an id is placed in a request body and compared in memory for the duration of one invocation and is never part of any result.
 * Bounds: at most MAX_PAGES pages, MAX_REQUESTS requests and MAX_RETRIES retries (429 only) per invocation; a bound that stops a walk makes it INCOMPLETE, never complete.
 */
import { createHash } from 'node:crypto';
import { CAUSE_CANDIDATES, keysOfPage, parsePermissionGrants, probeById, sanitiseWalk, S0_SUBJECT_ALIAS, type S0ExceptionClass, type S0IntegrityFault, type S0Membership, type S0Page, type S0Param, type S0Probe, type S0Result } from './s0ProbePlan';
export const LIMITS = Object.freeze({ MAX_PAGES: 5, MAX_REQUESTS: 8, MAX_RETRIES: 1, MAX_PAGE_SIZE: 50, DEFAULT_PAGE_SIZE: 2, RETRY_DELAY_MS: 1000, MAX_LIST: 10 });
export interface S0Request { readonly method: 'GET' | 'POST'; readonly path: string; readonly body?: string }
export interface S0Response { readonly status: number | null; readonly json?: unknown; readonly malformed?: boolean; readonly exception?: S0ExceptionClass }
/** `classify` is supplied by the Forge wiring and decides by real `instanceof` checks against the installed @forge/api error classes. Without it (or if it throws or returns anything unexpected) an exception is UNCLASSIFIED: no class is ever inferred from a name or a message. */
export interface S0Ports { readonly classify?: (err: unknown) => S0ExceptionClass; readonly transport: (principal: 'app' | 'user', req: S0Request) => Promise<S0Response>; readonly sleep: (ms: number) => Promise<void> }
export interface S0Input { readonly probeId: unknown; readonly principal: unknown; readonly build: unknown; readonly params?: unknown; readonly pageSize?: unknown; readonly subjects?: Readonly<Record<string, string>> }
export type S0Refusal = 'PROBE_UNKNOWN' | 'PRINCIPAL_INVALID' | 'BUILD_LABEL_INVALID' | 'PARAM_UNKNOWN' | 'PARAM_MISSING' | 'PARAM_INVALID' | 'PAGE_SIZE_INVALID' | 'SUBJECT_UNKNOWN' | 'SUBJECT_NOT_CONFIGURED';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/; const INT = /^\d{1,12}$/;
const valueOf = (k: S0Param, v: unknown): string[] | null => {
  const one = (x: unknown): string | null => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? String(x) : typeof x === 'string' ? x : null;
  if (k.kind === 'int') { const s = one(v); return s !== null && INT.test(s) ? [s] : null; }
  if (k.kind === 'uuid') return typeof v === 'string' && UUID.test(v) ? [v] : null;
  if (k.kind === 'alias') return typeof v === 'string' && S0_SUBJECT_ALIAS.test(v) ? [v] : null;
  if (!Array.isArray(v) || v.length === 0 || v.length > LIMITS.MAX_LIST) return null;
  const out = v.map(one); if (out.some((s) => s === null)) return null;
  if (k.kind === 'intList') return out.every((s) => INT.test(s as string)) ? out as string[] : null;
  return out.every((s) => (k.values ?? []).includes(s as string)) ? out as string[] : null;   // enumList: allow-listed names only
};
const EXC: readonly string[] = ['AUTH_REQUIRED', 'PLATFORM_REJECTED', 'NOT_ALLOWED', 'FETCH_FAILED', 'UNCLASSIFIED'];
const safeClassify = (ports: S0Ports, e: unknown): S0ExceptionClass => { try { const c = ports.classify ? ports.classify(e) : 'UNCLASSIFIED'; return EXC.includes(c) ? c : 'UNCLASSIFIED'; } catch { return 'UNCLASSIFIED'; } };
export interface Planned { readonly probe: S0Probe; readonly principal: 'app' | 'user'; readonly build: string; readonly pageSize: number; readonly pathPart: string; readonly query: readonly (readonly [string, string])[]; readonly body: Readonly<Record<string, unknown>> | null; readonly fixtureDigest: string }
export function plan(input: S0Input): Planned | { readonly refused: S0Refusal } {
  const probe = probeById(input.probeId); if (!probe) return { refused: 'PROBE_UNKNOWN' };
  if (input.principal !== 'app' && input.principal !== 'user') return { refused: 'PRINCIPAL_INVALID' };
  if (typeof input.build !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(input.build)) return { refused: 'BUILD_LABEL_INVALID' };
  const ps = input.pageSize === undefined ? LIMITS.DEFAULT_PAGE_SIZE : input.pageSize; if (typeof ps !== 'number' || !Number.isInteger(ps) || ps < 1 || ps > LIMITS.MAX_PAGE_SIZE) return { refused: 'PAGE_SIZE_INVALID' };
  const given = input.params === undefined ? {} : input.params; if (given === null || typeof given !== 'object' || Array.isArray(given)) return { refused: 'PARAM_INVALID' };
  const g = given as Record<string, unknown>; const names = probe.params.map((p) => p.name);
  if (Object.keys(g).some((k) => !names.includes(k))) return { refused: 'PARAM_UNKNOWN' };
  let pathPart = probe.path; const query: [string, string][] = []; const vals: Record<string, string[]> = {};
  for (const p of probe.params) {
    const raw = g[p.name]; if (raw === undefined) { if (p.required) return { refused: 'PARAM_MISSING' }; continue; }
    const v = valueOf(p, raw); if (!v) return { refused: p.kind === 'alias' ? 'SUBJECT_UNKNOWN' : 'PARAM_INVALID' };
    vals[p.name] = v; if (p.in === 'path') pathPart = pathPart.replace(`{${p.name}}`, v[0]!); else if (p.in === 'query') for (const x of v) query.push([p.name, x]);
  }
  let body: Record<string, unknown> | null = null;
  if (probe.method === 'POST') {
    // bulk permission check: at least one question; project permissions and projects travel together; the subject is an alias (resolved in runPlanned) or the executing principal
    const gp = vals.globalPermissions; const pp = vals.projectPermissions; const pr = vals.projects;
    if (!gp && !pp) return { refused: 'PARAM_MISSING' }; if (!!pp !== !!pr) return { refused: 'PARAM_MISSING' };
    const subject = vals.subject?.[0]; if (subject && subject !== 'executing' && input.subjects && input.subjects[subject] === undefined) return { refused: 'SUBJECT_NOT_CONFIGURED' };
    if (subject && subject !== 'executing' && !input.subjects) return { refused: 'SUBJECT_NOT_CONFIGURED' };
    body = { ...(subject && subject !== 'executing' ? { accountId: input.subjects![subject] } : {}), ...(gp ? { globalPermissions: gp } : {}), ...(pp && pr ? { projectPermissions: [{ permissions: pp, projects: pr.map(Number) }] } : {}) };
  }
  // digest of the fixture REQUEST (probe, validated values, aliases, page size) - no account id and NO PRINCIPAL enter it, so the same request issued as app and as user is comparable; the principal is a separate result field
  const fixtureDigest = createHash('sha256').update(JSON.stringify({ p: probe.id, v: vals, ps: probe.paging === 'none' ? 0 : ps })).digest('hex').slice(0, 16);
  return { probe, principal: input.principal, build: input.build, pageSize: ps, pathPart, query, body, fixtureDigest };
}
const urlOf = (pl: Planned, startAt: number): string => {
  const q = [...pl.query];
  if (pl.probe.paging === 'startAt/maxResults') q.push(['startAt', String(startAt)], ['maxResults', String(pl.pageSize)]); else if (pl.probe.paging === 'start/limit') q.push(['start', String(startAt)], ['limit', String(pl.pageSize)]);
  return q.length ? `${pl.pathPart}?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}` : pl.pathPart;
};
const claimsLast = (p: S0Probe, body: unknown): boolean => { const o = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; return !!o && (p.paging === 'start/limit' ? o.isLastPage === true : o.isLast === true); };
const totalOf = (p: S0Probe, body: unknown): number | null => { const o = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; return p.paging === 'startAt/maxResults' && o && typeof o.total === 'number' && Number.isFinite(o.total) ? o.total : null; };
const lenOf = (body: unknown): number => { const o = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; return o && Array.isArray(o.values) ? o.values.length : o && Array.isArray(o.records) ? o.records.length : o && Array.isArray(o.results) ? o.results.length : 0; };
export interface S0RunOptions { readonly expectDigest?: string; /** Expected identity keys (a:<accountId>, i:<id>, k:<key>), resolved from aliases by the caller of the engine; compared in memory only. */ readonly expectedKeys?: ReadonlySet<string>; readonly implSha256?: string; readonly siteDigest?: string | null }
export interface S0Outcome { readonly result: S0Result; readonly granted?: Readonly<Record<string, boolean>>; readonly projectGranted?: Readonly<Record<string, readonly boolean[]>> }
/** Runs one planned probe. Never throws: a transport failure is an observed NETWORK outcome. */
export async function runPlanned(pl: Planned, ports: S0Ports, opt: S0RunOptions = {}): Promise<S0Outcome> {
  const pages: S0Page[] = []; let startAt = 0; let requests = 0; let retries = 0; let ended = false;
  const paged = pl.probe.paging === 'startAt/maxResults' || pl.probe.paging === 'start/limit';
  const faults = new Set<S0IntegrityFault>(); const seen = new Set<string>(); let prevKeys: string[] | null = null; let walked = 0;
  while (pages.length < LIMITS.MAX_PAGES && requests < LIMITS.MAX_REQUESTS) {
    let res: S0Response; requests++;
    try { res = await ports.transport(pl.principal, { method: pl.probe.method, path: urlOf(pl, startAt), ...(pl.body ? { body: JSON.stringify(pl.body) } : {}) }); } catch (e) { res = { status: null, exception: safeClassify(ports, e) }; }
    if (res.status === 429 && retries < LIMITS.MAX_RETRIES && requests < LIMITS.MAX_REQUESTS) { retries++; try { await ports.sleep(LIMITS.RETRY_DELAY_MS); } catch { /* proceed to the retry; the request bound still applies */ } continue; }
    pages.push({ status: res.status, body: res.json, ...(res.malformed ? { malformed: true } : {}), ...(res.status === null && res.exception ? { exception: res.exception } : {}) });
    if (res.status === null || res.status < 200 || res.status >= 300 || res.malformed) break;
    if (!paged) { for (const k of keysOfPage(pl.probe, res.json).keys) seen.add(k); break; }
    const { keys, unkeyed } = keysOfPage(pl.probe, res.json); const len = lenOf(res.json);
    if (unkeyed) faults.add('UNKEYED_ITEM');
    if (prevKeys && keys.length > 0 && keys.length === prevKeys.length && keys.every((k, i) => k === prevKeys![i])) faults.add('REPEATED_PAGE');
    for (const k of keys) { if (seen.has(k)) faults.add('DUPLICATE_IDENTITY'); seen.add(k); }
    prevKeys = keys; walked += len;
    if (faults.has('REPEATED_PAGE') || faults.has('DUPLICATE_IDENTITY')) break;   // the walk is not progressing correctly: stop, never loop to the bound
    const total = totalOf(pl.probe, res.json); const claim = claimsLast(pl.probe, res.json);
    if (claim && total !== null && startAt + len < total) { faults.add('LAST_PAGE_CLAIM_INCONSISTENT'); break; }
    if (claim || (total !== null && startAt + len >= total)) { ended = true; if (total !== null && walked < total) faults.add('TOTAL_NOT_REACHED'); break; }
    if (len === 0) break;   // no progress and no proof of the end: INCOMPLETE (never loop)
    startAt += len;
  }
  let membership: S0Membership | undefined;
  if (opt.expectedKeys) { const exp = opt.expectedKeys; let missing = 0; for (const k of exp) if (!seen.has(k)) missing++; let unexpected = 0; for (const k of seen) if (!exp.has(k)) unexpected++; membership = { expected: exp.size, observed: seen.size, missing, unexpected }; }
  const result = sanitiseWalk(pl.probe, pl.principal, pl.build, pages, retries, ended, { integrity: [...faults].sort(), ...(membership ? { membership } : {}), ...(opt.implSha256 ? { implSha256: opt.implSha256 } : {}), fixtureDigest: pl.fixtureDigest, ...(opt.expectDigest ? { expectDigest: opt.expectDigest } : {}), ...(opt.siteDigest !== undefined ? { siteDigest: opt.siteDigest } : {}) });
  if (pl.probe.id === 'permissions-check' && result.outcome === 'OK') {
    const b = pl.body as { globalPermissions?: string[]; projectPermissions?: { permissions: string[]; projects: number[] }[] };
    const parsed = parsePermissionGrants(pages[0]!.body, { ...(b.globalPermissions ? { globalPermissions: b.globalPermissions } : {}), ...(b.projectPermissions ? { projectPermissions: b.projectPermissions } : {}) });
    // a body that does not honour the documented contract is SHAPE_MISMATCH evidence: never a denial and never a grant
    if (!parsed.ok) return { result: { ...result, outcome: 'SHAPE_MISMATCH', shape: 'INVALID', causeCandidates: CAUSE_CANDIDATES.SHAPE_MISMATCH!, completeness: 'NOT_EVALUABLE' } };
    const granted = parsed.granted; const projectGranted = parsed.projectGranted;
    return { result, ...(Object.keys(granted).length ? { granted } : {}), ...(Object.keys(projectGranted).length ? { projectGranted } : {}) };
  }
  return { result };
}
export const runProbe = async (input: S0Input, ports: S0Ports, opt: S0RunOptions = {}): Promise<S0Outcome | { readonly refused: S0Refusal }> => { const pl = plan(input); return 'refused' in pl ? pl : runPlanned(pl, ports, opt); };
