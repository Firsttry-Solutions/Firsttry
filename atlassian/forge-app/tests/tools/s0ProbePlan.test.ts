import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { refusals, manifestDelta, overlayRefusals } from '../../tools/variants/variant_guard.mjs';
// @ts-expect-error plain ESM tool
import { build } from '../../tools/variants/build_variant.mjs';
import { S0_PROBES, S0_PERMISSION_KEYS, sanitiseWalk, semanticVerdict, compareBuilds, comparePrincipals, outcomeOf, probeById, completeAccess, type S0Probe, type S0Page, type S0Extras } from '../../variants/s0-scope-probe/s0ProbePlan';
import { plan, runProbe, LIMITS, type S0Ports, type S0Request, type S0Response } from '../../variants/s0-scope-probe/s0Engine';
import { createS0Module } from '../../variants/s0-scope-probe/s0Module';
import { bindS0, parseSubjects, type S0BuildConfig } from '../../variants/s0-scope-probe/s0Context';

const P = (id: string): S0Probe => probeById(id)!;
const UUID = '11111111-2222-3333-4444-555555555555';
const APP = 'aaaaaaaa-1111-2222-3333-444444444444'; const INST = 'bbbbbbbb-1111-2222-3333-444444444444';
const H = (c: string) => c.repeat(64);
const ports = (script: (req: S0Request, n: number) => S0Response | Promise<S0Response>) => { const calls: S0Request[] = []; const slept: number[] = []; const p: S0Ports = { transport: async (_pr, req) => { calls.push(req); return script(req, calls.length - 1); }, sleep: async (ms) => { slept.push(ms); } }; return { p, calls, slept }; };
const page = (vals: unknown[], extra: object = {}) => ({ status: 200, json: { values: vals, ...extra } });
const acct = (id: string) => ({ accountId: id });
const run = async (id: string, input: Record<string, unknown>, t: ReturnType<typeof ports>, opt = {}) => { const r = await runProbe({ probeId: id, principal: 'user', build: 'baseline', ...input }, t.p, opt); if (!('result' in r)) throw new Error(`refused ${r.refused}`); return r; };
const X: S0Extras = { implSha256: H('a'), fixtureDigest: 'f1', siteDigest: 'site1', integrity: [] };

describe('S0 probe table', () => {
  it('S0-A is GET only; exactly one S0-B POST (the documented read-only bulk permission check); no write/manage scope anywhere', () => {
    expect(S0_PROBES.filter((p) => p.stage === 'S0-A').every((p) => p.method === 'GET')).toBe(true);
    expect(S0_PROBES.filter((p) => p.method === 'POST').map((p) => p.id)).toEqual(['permissions-check']); expect(P('permissions-check').stage).toBe('S0-B');
    expect(S0_PROBES.flatMap((p) => p.scopes).filter((s) => !/^read:/.test(s))).toEqual([]);
  });
  it('no probe parameter accepts an account id: subjects are aliases', () => {
    expect(S0_PROBES.flatMap((p) => p.params.map((q) => q.name)).filter((n) => /account|email/i.test(n))).toEqual([]); expect(P('permissions-check').params.find((q) => q.name === 'subject')!.kind).toBe('alias');
  });
  it('distinguishes the two JSM organisation scopes', () => {
    expect(P('jsm-org-global').scopes).toEqual(['read:organization:jira-service-management']); expect(P('jsm-org-per-desk').scopes).toEqual(['read:servicedesk.organization:jira-service-management']);
  });
});

describe('request planning', () => {
  it('refuses unknown probe, principal, label, unknown/missing/invalid parameters and page size', () => {
    const ok = { probeId: 'jsm-requesttype', principal: 'app', build: 'baseline', params: { serviceDeskId: 3 } };
    expect(plan(ok)).toMatchObject({ pathPart: '/rest/servicedeskapi/servicedesk/3/requesttype' });
    expect(plan({ ...ok, probeId: '/rest/api/3/myself' })).toEqual({ refused: 'PROBE_UNKNOWN' }); expect(plan({ ...ok, principal: 'admin' })).toEqual({ refused: 'PRINCIPAL_INVALID' }); expect(plan({ ...ok, build: 'Base Line!' })).toEqual({ refused: 'BUILD_LABEL_INVALID' });
    expect(plan({ ...ok, params: {} })).toEqual({ refused: 'PARAM_MISSING' }); expect(plan({ ...ok, params: { serviceDeskId: '3/../../myself' } })).toEqual({ refused: 'PARAM_INVALID' }); expect(plan({ ...ok, params: { serviceDeskId: 3, path: '/x' } })).toEqual({ refused: 'PARAM_UNKNOWN' });
    expect(plan({ ...ok, params: { serviceDeskId: 3 }, pageSize: 0 })).toEqual({ refused: 'PAGE_SIZE_INVALID' }); expect(plan({ ...ok, params: { serviceDeskId: 3 }, pageSize: LIMITS.MAX_PAGE_SIZE + 1 })).toEqual({ refused: 'PAGE_SIZE_INVALID' });
    expect(plan({ probeId: 'group-member', principal: 'user', build: 'x', params: { groupId: 'not-a-uuid' } })).toEqual({ refused: 'PARAM_INVALID' });
  });
  it('the permission check: allow-listed names only, at least one question, project permissions travel with projects, subject is an alias that must be configured', () => {
    const b = { probeId: 'permissions-check', principal: 'user', build: 'x' };
    expect(plan({ ...b, params: { globalPermissions: ['DELETE_ISSUES'] } })).toEqual({ refused: 'PARAM_INVALID' }); expect(plan({ ...b, params: {} })).toEqual({ refused: 'PARAM_MISSING' });
    expect(plan({ ...b, params: { projectPermissions: ['BROWSE_PROJECTS'] } })).toEqual({ refused: 'PARAM_MISSING' }); expect(plan({ ...b, params: { projects: [1], globalPermissions: ['ADMINISTER'] } })).toEqual({ refused: 'PARAM_MISSING' });
    expect(plan({ ...b, params: { subject: '5b10ac8d82e05b22cc7d4ef5', globalPermissions: ['ADMINISTER'] } })).toEqual({ refused: 'SUBJECT_UNKNOWN' });
    expect(plan({ ...b, params: { subject: 'ordinary', globalPermissions: ['ADMINISTER'] } })).toEqual({ refused: 'SUBJECT_NOT_CONFIGURED' });
    expect(plan({ ...b, subjects: { admin2: 'acct-admin2-xxxx' }, params: { subject: 'ordinary', globalPermissions: ['ADMINISTER'] } })).toEqual({ refused: 'SUBJECT_NOT_CONFIGURED' });
    expect(plan({ ...b, params: { subject: 'executing', globalPermissions: ['ADMINISTER'] } })).toMatchObject({ body: { globalPermissions: ['ADMINISTER'] } });
    const withSubject = plan({ ...b, subjects: { ordinary: 'acct-ordinary-xxxx' }, params: { subject: 'ordinary', projectPermissions: ['BROWSE_PROJECTS'], projects: [10000, 10001] } }) as { body: unknown; fixtureDigest: string };
    expect(withSubject.body).toEqual({ accountId: 'acct-ordinary-xxxx', projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], projects: [10000, 10001] }] }); expect(withSubject.fixtureDigest).not.toContain('ordinary-xxxx');
  });
  it('a caller cannot choose method, path, query or body, and cannot pass the build label through the module', async () => {
    const t = ports(() => ({ status: 200, json: [] }));
    expect(await runProbe({ probeId: 'application-role', principal: 'app', build: 'baseline', params: { method: 'DELETE' } }, t.p)).toEqual({ refused: 'PARAM_UNKNOWN' }); expect(t.calls).toEqual([]);
    await runProbe({ probeId: 'application-role', principal: 'app', build: 'baseline' }, t.p); expect(t.calls).toEqual([{ method: 'GET', path: '/rest/api/3/applicationrole' }]);
  });
});

describe('A-F classification and pagination', () => {
  it('401, 403, 404, 429, 5xx, network, malformed and shape mismatch are classified without inventing a cause', async () => {
    const cls = async (s: S0Response) => (await run('jsm-servicedesk-list', { principal: 'app' }, ports(() => s))).result;
    const r401 = await cls({ status: 401 }); expect(r401).toMatchObject({ outcome: 'HTTP_401', accessible: false }); expect(r401.causeCandidates.length).toBeGreaterThan(1);
    expect((await cls({ status: 403 })).causeCandidates).toEqual(expect.arrayContaining(['SCOPE_NOT_GRANTED_OR_NOT_CONSENTED', 'PRINCIPAL_LACKS_PERMISSION', 'PLAN_OR_PRODUCT_NOT_AVAILABLE']));
    expect((await cls({ status: 404 })).causeCandidates).toContain('PRODUCT_NOT_ENABLED_OR_UNSUPPORTED_PLAN');
    expect(await cls({ status: 429 })).toMatchObject({ outcome: 'HTTP_429', accessible: null }); expect(await cls({ status: 503 })).toMatchObject({ outcome: 'SERVER_ERROR', accessible: null }); expect(await cls({ status: null })).toMatchObject({ outcome: 'NETWORK', accessible: null });
    expect(await cls({ status: 200, malformed: true })).toMatchObject({ outcome: 'MALFORMED_BODY', accessible: true, shape: 'NOT_EVALUABLE' }); expect(await cls({ status: 200, json: { unexpected: true } })).toMatchObject({ outcome: 'SHAPE_MISMATCH', shape: 'INVALID' }); expect(outcomeOf(418)).toBe('OTHER_4XX');
  });
  it('a transport that throws is an observed NETWORK outcome', async () => {
    const r = await runProbe({ probeId: 'jsm-servicedesk-list', principal: 'app', build: 'b' }, { transport: async () => { throw new Error('boom acct-SECRET'); }, sleep: async () => {} }); expect('result' in r && r.result.outcome).toBe('NETWORK'); expect(JSON.stringify(r)).not.toContain('SECRET');
  });
  it('walks to a PROVEN last page and counts all pages', async () => {
    const t = ports((_r, n) => page(n < 2 ? [{ id: n * 2 }, { id: n * 2 + 1 }] : [{ id: 4 }], { isLastPage: n === 2 }));
    const r = (await run('jsm-servicedesk-list', { principal: 'app', pageSize: 2 }, t)).result; expect(r).toMatchObject({ outcome: 'OK', pages: 3, count: 5, completeness: 'COMPLETE', integrity: [] });
    expect(t.calls.map((c) => c.path)).toEqual(['/rest/servicedeskapi/servicedesk?start=0&limit=2', '/rest/servicedeskapi/servicedesk?start=2&limit=2', '/rest/servicedeskapi/servicedesk?start=4&limit=2']);
  });
  it('bounds: one retry on 429, then it stands; requests never exceed MAX_REQUESTS; a retried page can complete', async () => {
    const a = ports(() => ({ status: 429 })); const ra = (await run('jsm-servicedesk-list', { principal: 'app' }, a)).result; expect(ra).toMatchObject({ outcome: 'HTTP_429', retries: LIMITS.MAX_RETRIES }); expect(a.calls.length).toBe(1 + LIMITS.MAX_RETRIES); expect(a.slept).toEqual([LIMITS.RETRY_DELAY_MS]);
    const b = ports((_r, n) => n % 2 === 0 ? { status: 429 } : page([{ id: n }], { isLastPage: false })); await run('jsm-servicedesk-list', { principal: 'app' }, b); expect(b.calls.length).toBeLessThanOrEqual(LIMITS.MAX_REQUESTS);
    const c = ports((_r, n) => n === 0 ? { status: 429 } : page([{ id: 1 }], { isLastPage: true })); expect((await run('jsm-servicedesk-list', { principal: 'app' }, c)).result).toMatchObject({ outcome: 'OK', retries: 1, completeness: 'COMPLETE' });
  });
});

describe('membership sets and pagination negative controls (compared in memory; only counts and verdicts survive)', () => {
  const G = { groupId: UUID };
  const walk = (pages: object[], expectedKeys?: string[]) => { const t = ports((_r, n) => pages[Math.min(n, pages.length - 1)] as S0Response); return run('group-member', { params: G, pageSize: 2 }, t, expectedKeys ? { expectedKeys: new Set(expectedKeys) } : {}); };
  const A = ['acct-aaaaaaaa1', 'acct-bbbbbbbb2', 'acct-cccccccc3']; const K = (...x: string[]) => x.map((i) => `a:${i}`);
  it('POSITIVE: exact membership over three pages is COMPLETE and MATCHes', async () => {
    const o = await walk([page([acct(A[0]!), acct(A[1]!)], { startAt: 0, total: 3, isLast: false }), page([acct(A[2]!)], { startAt: 2, total: 3, isLast: true })], K(...A));
    expect(o.result).toMatchObject({ completeness: 'COMPLETE', integrity: [], membership: { expected: 3, observed: 3, missing: 0, unexpected: 0 } });
    const v = semanticVerdict(o.result, { members: ['u1'] }); expect(v).toBe('MATCH'); expect(completeAccess(o.result, v, { members: ['u1'] })).toBe('ESTABLISHED');
    expect(JSON.stringify(o)).not.toMatch(/acct-/);
  });
  it('NEGATIVE: correct COUNT but incorrect MEMBERSHIP is a MISMATCH, never complete access', async () => {
    const o = await walk([page([acct(A[0]!), acct(A[1]!)], { total: 2, isLast: true })], K(A[0]!, A[2]!));
    expect(o.result.membership).toMatchObject({ expected: 2, observed: 2, missing: 1, unexpected: 1 }); expect(o.result.count).toBe(2);
    const v = semanticVerdict(o.result, { count: 2, members: ['u1', 'u2'] }); expect(v).toBe('MISMATCH'); expect(completeAccess(o.result, v, { members: ['u1'] })).toBe('NOT_ESTABLISHED');
  });
  it('NEGATIVE: a missing expected identity, an unexpected identity, and a permission-FILTERED result (fewer than expected) all MISMATCH', async () => {
    expect((await walk([page([acct(A[0]!)], { total: 1, isLast: true })], K(...A))).result.membership).toMatchObject({ missing: 2, unexpected: 0 });
    expect((await walk([page([acct(A[0]!), acct('acct-zzzzzzzz9')], { total: 2, isLast: true })], K(A[0]!))).result.membership).toMatchObject({ missing: 0, unexpected: 1 });
    const filtered = await walk([page([acct(A[0]!), acct(A[1]!)], { total: 2, isLast: true })], K(...A)); expect(semanticVerdict(filtered.result, { members: ['u1'] })).toBe('MISMATCH');
  });
  it('NEGATIVE: a duplicate identity across pages is an integrity fault; the walk is INCOMPLETE and NOT_EVALUABLE', async () => {
    const o = await walk([page([acct(A[0]!), acct(A[1]!)], { total: 4, isLast: false }), page([acct(A[1]!), acct(A[2]!)], { total: 4, isLast: false })], K(...A));
    expect(o.result).toMatchObject({ completeness: 'INCOMPLETE' }); expect(o.result.integrity).toContain('DUPLICATE_IDENTITY'); expect(semanticVerdict(o.result, { members: ['u1'] })).toBe('NOT_EVALUABLE');
  });
  it('NEGATIVE: a repeated page stops the walk (no loop to the bound) and is not evidence', async () => {
    const t = ports(() => page([acct(A[0]!), acct(A[1]!)], { total: 9, isLast: false })); const o = await run('group-member', { params: G, pageSize: 2 }, t);
    expect(o.result.integrity).toEqual(expect.arrayContaining(['REPEATED_PAGE'])); expect(t.calls.length).toBeLessThanOrEqual(2); expect(o.result.completeness).toBe('INCOMPLETE');
  });
  it('NEGATIVE: an incorrect last-page indication (isLast true while the total says more) is a fault; so is a total that is not reached', async () => {
    const early = await walk([page([acct(A[0]!), acct(A[1]!)], { total: 3, isLast: true })], K(...A)); expect(early.result.integrity).toContain('LAST_PAGE_CLAIM_INCONSISTENT'); expect(early.result.completeness).toBe('INCOMPLETE'); expect(semanticVerdict(early.result, { members: ['u1'] })).toBe('NOT_EVALUABLE');
    const short = await walk([page([acct(A[0]!), acct(A[1]!)], { total: 2, isLast: false }), page([], { total: 3, isLast: true })]); expect(short.result.completeness).toBe('COMPLETE');
    const over = await walk([page([acct(A[0]!)], { total: 5, isLast: true, startAt: 0 })]); expect(over.result.integrity).toContain('LAST_PAGE_CLAIM_INCONSISTENT');
  });
  it('NEGATIVE: pagination that ends before the expected completeness (a COMPLETE short walk) is a MISMATCH, not a pass', async () => {
    const o = await walk([page([acct(A[0]!)], { total: 1, isLast: true })], K(...A)); expect(o.result.completeness).toBe('COMPLETE'); expect(semanticVerdict(o.result, { members: ['u1'], count: 3 })).toBe('MISMATCH');
  });
  it('NEGATIVE: bound exhaustion with a 2xx on every page is INCOMPLETE and can never be complete access', async () => {
    let n = 0; const t = ports(() => page([acct(`acct-gen-${n++}-xxxxx`), acct(`acct-gen-${n++}-xxxxx`)], { total: 1000, isLast: false }));
    const o = await run('group-member', { params: G, pageSize: 2 }, t, { expectedKeys: new Set(['a:acct-nope-xxxxx']) });
    expect(o.result).toMatchObject({ outcome: 'OK', accessible: true, pages: LIMITS.MAX_PAGES, completeness: 'INCOMPLETE' }); const v = semanticVerdict(o.result, { members: ['u1'] }); expect(v).toBe('NOT_EVALUABLE'); expect(completeAccess(o.result, v, { members: ['u1'] })).toBe('NOT_ESTABLISHED');
  });
  it('NEGATIVE: a successful HTTP response with no expectation never yields a complete-access verdict', async () => {
    const o = await walk([page([acct(A[0]!)], { total: 1, isLast: true })]); expect(o.result.completeness).toBe('COMPLETE'); const v = semanticVerdict(o.result, undefined); expect(v).toBe('NO_EXPECTATION'); expect(completeAccess(o.result, v, undefined)).toBe('NOT_ESTABLISHED');
  });
  it('non-personal ids (organisations, desks) are compared by their own ids; an unkeyed item is a fault', async () => {
    const t = ports(() => page([{ id: '11' }, { id: '12' }], { isLastPage: true })); const ok = await run('jsm-org-global', { principal: 'app' }, t, { expectedKeys: new Set(['i:11', 'i:12']) }); expect(semanticVerdict(ok.result, { ids: [11, 12] })).toBe('MATCH');
    const un = await run('jsm-org-global', { principal: 'app' }, ports(() => page([{ name: 'x' }], { isLastPage: true }))); expect(un.result.integrity).toContain('UNKEYED_ITEM');
  });
});

describe('other-user effective access (documented bulk permission check; ids transient)', () => {
  const SUBJ = { admin2: 'acct-admin2-xxxxx', ordinary: 'acct-ordinary-xxxx', contractor: 'acct-contract-xxx' };
  // an independent in-test model of the site (what the Permission Helper would say), keyed by account id; the executing principal is the real administrator
  const model: Record<string, { global: string[]; projects: Record<string, number[]> }> = {
    executing: { global: ['ADMINISTER', 'SYSTEM_ADMIN'], projects: { BROWSE_PROJECTS: [10000, 10001, 10002], ADMINISTER_PROJECTS: [10000, 10001, 10002] } },
    [SUBJ.admin2]: { global: ['ADMINISTER'], projects: { BROWSE_PROJECTS: [10000, 10001, 10002], ADMINISTER_PROJECTS: [10000] } },
    [SUBJ.ordinary]: { global: [], projects: { BROWSE_PROJECTS: [10000, 10001], ADMINISTER_PROJECTS: [] } },
    [SUBJ.contractor]: { global: [], projects: { BROWSE_PROJECTS: [10000], ADMINISTER_PROJECTS: [] } },
  };
  const site = () => ports((req) => { const b = JSON.parse(req.body!) as { accountId?: string; globalPermissions?: string[]; projectPermissions?: { permissions: string[]; projects: number[] }[] }; const m = model[b.accountId ?? 'executing']!;
    return { status: 200, json: { globalPermissions: (b.globalPermissions ?? []).filter((g) => m.global.includes(g)), projectPermissions: (b.projectPermissions ?? []).flatMap((q) => q.permissions.map((p) => ({ permission: p, projects: q.projects.filter((x) => (m.projects[p] ?? []).includes(x)) }))) } }; });
  const check = async (subject: string, expected: object, params: object = {}) => { const t = site(); const o = await run('permissions-check', { params: { subject, globalPermissions: ['ADMINISTER', 'SYSTEM_ADMIN'], projectPermissions: ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'], projects: [10000, 10001, 10002], ...params }, subjects: SUBJ }, t); return { o, v: semanticVerdict(o.result, expected, o), t }; };
  it('executing principal, other administrator, ordinary user and restricted contractor: allowed AND denied, global AND project permissions, agree with the independent fixture', async () => {
    const cases: [string, object][] = [
      ['executing', { granted: { ADMINISTER: true, SYSTEM_ADMIN: true }, projectGranted: { BROWSE_PROJECTS: [true, true, true], ADMINISTER_PROJECTS: [true, true, true] } }],
      ['admin2', { granted: { ADMINISTER: true, SYSTEM_ADMIN: false }, projectGranted: { BROWSE_PROJECTS: [true, true, true], ADMINISTER_PROJECTS: [true, false, false] } }],
      ['ordinary', { granted: { ADMINISTER: false, SYSTEM_ADMIN: false }, projectGranted: { BROWSE_PROJECTS: [true, true, false], ADMINISTER_PROJECTS: [false, false, false] } }],
      ['contractor', { granted: { ADMINISTER: false, SYSTEM_ADMIN: false }, projectGranted: { BROWSE_PROJECTS: [true, false, false], ADMINISTER_PROJECTS: [false, false, false] } }],
    ];
    for (const [s, e] of cases) { const { v, o } = await check(s, e); expect(v, s).toBe('MATCH'); expect(completeAccess(o.result, v, e)).toBe('ESTABLISHED'); }
  });
  it('a wrong expectation (alternative grant path not honoured, or Permission Helper disagreement) is a MISMATCH', async () => {
    expect((await check('ordinary', { projectGranted: { BROWSE_PROJECTS: [true, true, true] } })).v).toBe('MISMATCH');
    expect((await check('contractor', { granted: { ADMINISTER: true } })).v).toBe('MISMATCH');
  });
  it('the account id reaches only the request body; no result, verdict or digest contains it', async () => {
    const { o, t } = await check('ordinary', { granted: { ADMINISTER: false } }); expect(t.calls[0]!.body).toContain(SUBJ.ordinary); expect(JSON.stringify(o)).not.toContain('ordinary-xxxx'); expect(JSON.stringify(o)).not.toMatch(/acct-/);
  });
  it('permission rows for a project the subject cannot see are false, never absent-as-true', async () => {
    const t = ports(() => ({ status: 200, json: { globalPermissions: [], projectPermissions: [] } })); const o = await run('permissions-check', { params: { projectPermissions: ['BROWSE_PROJECTS'], projects: [10000, 10001] } }, t); expect(o.projectGranted).toEqual({ BROWSE_PROJECTS: [false, false] });
  });
});

describe('B/C comparisons need genuinely equivalent observations', () => {
  const mk = (build: string, principal: 'app' | 'user', status: number, x: S0Extras = X) => sanitiseWalk(P('jsm-org-global'), principal, build, [{ status, body: { values: [{ id: 1 }], isLastPage: true } } as S0Page], 0, true, x);
  it('scope sufficiency only from baseline/expanded LABELS with the same implementation, fixture and site; denied in both is INDETERMINATE', () => {
    expect(compareBuilds(mk('baseline', 'user', 403), mk('expanded', 'user', 200))).toBe('SCOPE_SUFFICIENT_ESTABLISHED'); expect(compareBuilds(mk('baseline', 'user', 403), mk('expanded', 'user', 403))).toBe('INDETERMINATE_DENIED_IN_BOTH');
    expect(compareBuilds(mk('baseline', 'user', 200), mk('expanded', 'user', 200))).toBe('SCOPE_NOT_REQUIRED_ACCESSIBLE_IN_BASELINE'); expect(compareBuilds(mk('baseline', 'user', 200), mk('expanded', 'user', 403))).toBe('EXPANDED_WORSE_THAN_BASELINE');
    expect(compareBuilds(mk('baseline', 'user', 429), mk('expanded', 'user', 200))).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(compareBuilds(mk('baseline', 'app', 403), mk('expanded', 'user', 200))).toBe('INDETERMINATE_NOT_COMPARABLE');
  });
  it('NOT comparable: a caller-declared label alone, same label twice, swapped labels, different implementation, fixture or site, missing provenance, or an integrity fault', () => {
    const e = (b: string, x: S0Extras = X) => mk(b, 'user', 200, x);
    expect(compareBuilds(mk('expanded', 'user', 403), e('baseline'))).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(compareBuilds(e('baseline'), e('baseline'))).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(compareBuilds(e('expanded'), e('expanded'))).toBe('INDETERMINATE_NOT_COMPARABLE');
    const d = (x: Partial<S0Extras>) => compareBuilds(mk('baseline', 'user', 403), mk('expanded', 'user', 200, { ...X, ...x }));
    expect(d({ implSha256: H('b') })).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(d({ fixtureDigest: 'other' })).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(d({ siteDigest: 'other' })).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(d({ siteDigest: null })).toBe('INDETERMINATE_NOT_COMPARABLE');
    expect(compareBuilds(mk('baseline', 'user', 403, { integrity: [] }), mk('expanded', 'user', 200, { integrity: [] }))).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(d({ integrity: ['REPEATED_PAGE'] })).toBe('INDETERMINATE_NOT_COMPARABLE');
  });
  it('principal permission only from asApp vs asUser on the same build, fixture and site', () => {
    const a = (s: number) => mk('expanded', 'app', s); const u = (s: number) => mk('expanded', 'user', s);
    expect(comparePrincipals(a(403), u(200))).toBe('ASUSER_ONLY'); expect(comparePrincipals(a(200), u(403))).toBe('ASAPP_ONLY'); expect(comparePrincipals(a(200), u(200))).toBe('BOTH_ACCESSIBLE'); expect(comparePrincipals(a(403), u(403))).toBe('NEITHER_ACCESSIBLE');
    expect(comparePrincipals(a(200), mk('baseline', 'user', 200))).toBe('INDETERMINATE_NOT_COMPARABLE'); expect(comparePrincipals(a(200), mk('expanded', 'user', 200, { ...X, fixtureDigest: 'z' }))).toBe('INDETERMINATE_NOT_COMPARABLE');
  });
});

describe('runtime isolation: trusted context binding, default OFF, fail closed', () => {
  const BUILD: S0BuildConfig = { schema: 'ft.s0-build/1', label: 'expanded', variant: 's0-scope-probe', environment: 'development', appId: APP, implSha256: H('c'), scopesSha256: H('d') };
  const ENV = { FT_S0_PROBE: 'ON', FT_S0_SYNTHETIC_SITE: 'CONFIRMED', FT_S0_INSTALLATION: INST, FT_S0_SUBJECTS: 'ordinary=acct-ordinary-xxxx, contractor=acct-contract-xxx, junk=1, u9=acct-nine-xxxxxx' };
  const CTX = { appId: APP, environmentType: 'DEVELOPMENT', installationId: INST, cloudId: 'cloud-site-1', appVersion: '3.1' };
  const b = (o: { build?: Partial<S0BuildConfig>; ctx?: object | (() => never); env?: Record<string, string> } = {}) => bindS0({ build: { ...BUILD, ...o.build }, context: typeof o.ctx === 'function' ? o.ctx : () => ({ ...CTX, ...o.ctx }), env: { ...ENV, ...o.env } });
  it('binds only when flags, generated build config, trusted app id, environment and the authorised installation all agree; echoes no id', () => {
    const r = b(); expect(r).toMatchObject({ ok: true, binding: { label: 'expanded', environmentType: 'DEVELOPMENT' } }); const s = JSON.stringify(r); expect(s).not.toContain(APP); expect(s).not.toContain(INST); expect(s).not.toContain('cloud-site-1');
  });
  it('fails closed: flags, unset/invalid build config, unreadable or incomplete context, production or other environment, app mismatch, installation missing/different/malformed', () => {
    const code = (x: ReturnType<typeof b>) => ('code' in x ? x.code : 'BOUND');
    expect(code(b({ env: { FT_S0_PROBE: 'OFF' } }))).toBe('S0_NOT_ENABLED'); expect(code(b({ env: { FT_S0_SYNTHETIC_SITE: 'yes' } }))).toBe('S0_NOT_ENABLED');
    expect(code(b({ build: { label: 'UNSET' } }))).toBe('S0_BUILD_CONFIG_MISSING'); expect(code(b({ build: { appId: 'UNSET' } }))).toBe('S0_BUILD_CONFIG_MISSING'); expect(code(b({ build: { label: 'whatever' } }))).toBe('S0_BUILD_CONFIG_MISSING');
    expect(code(b({ ctx: () => { throw new Error('no runtime'); } }))).toBe('S0_CONTEXT_UNAVAILABLE'); expect(code(b({ ctx: { environmentType: undefined } }))).toBe('S0_CONTEXT_UNAVAILABLE'); expect(code(b({ ctx: { installationId: undefined } }))).toBe('S0_CONTEXT_UNAVAILABLE');
    for (const t of ['PRODUCTION', 'production', 'STAGING', '', 'DEV']) expect(code(b({ ctx: { environmentType: t } })), t).toBe('S0_ENVIRONMENT_NOT_ALLOWED');
    expect(code(b({ build: { environment: 'staging' }, ctx: { environmentType: 'STAGING' } }))).toBe('BOUND'); expect(code(b({ ctx: { appId: 'cccccccc-1111-2222-3333-444444444444' } }))).toBe('S0_APP_MISMATCH');
    expect(code(b({ env: { FT_S0_INSTALLATION: '' } }))).toBe('S0_INSTALLATION_NOT_AUTHORISED'); expect(code(b({ env: { FT_S0_INSTALLATION: 'cccccccc-1111-2222-3333-444444444444' } }))).toBe('S0_INSTALLATION_NOT_AUTHORISED'); expect(code(b({ env: { FT_S0_INSTALLATION: 'not-a-uuid' } }))).toBe('S0_INSTALLATION_NOT_AUTHORISED');
  });
  it('subject configuration accepts only alias=id pairs with a known alias and a plausible id', () => { expect(parseSubjects(ENV)).toEqual({ ordinary: 'acct-ordinary-xxxx', contractor: 'acct-contract-xxx' }); expect(parseSubjects({})).toEqual({}); });
  const module = (ctx: object = CTX, build: Partial<S0BuildConfig> = {}, t = ports(() => page([], { isLastPage: true }))) => ({ t, h: createS0Module({ ports: () => t.p, build: () => ({ ...BUILD, ...build }), context: () => ({ ...CTX, ...ctx }) }).resolvers.ft_s0Probe_v1! });
  const call = (env: Record<string, string>) => ({ deps: { clock: { nowMs: () => 0 }, flagEnv: () => env }, key: 'ft_s0Probe_v1' } as never);
  it('is classified ADMIN/VIEW_EVIDENCE (free floor: reachable without a licence; the shared guard authorises the administrator) and registers exactly one key', () => {
    const m = createS0Module({ ports: () => ports(() => ({ status: 200 })).p, build: () => BUILD, context: () => CTX }); expect(Object.keys(m.resolvers)).toEqual(['ft_s0Probe_v1']); expect(m.classification.ft_s0Probe_v1).toEqual({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' });
  });
  it('makes NO request unless bound; the label in the answer comes from the build config even if the caller sends one', async () => {
    const m = module({ environmentType: 'PRODUCTION' }); expect(await m.h({ payload: { probeId: 'application-role', principal: 'app' } }, call(ENV))).toMatchObject({ ok: false, code: 'S0_ENVIRONMENT_NOT_ALLOWED' }); expect(m.t.calls).toEqual([]);
    const n = module(); expect(await n.h({ payload: { probeId: 'application-role', principal: 'app', build: 'baseline' } }, call(ENV))).toMatchObject({ ok: false, code: 'REQUEST_UNKNOWN_FIELD' }); expect(n.t.calls).toEqual([]);
    const r = await n.h({ payload: { probeId: 'jsm-servicedesk-list', principal: 'app' } }, call(ENV)) as { ok: boolean; result: { build: string }; binding: { label: string; implSha256: string } }; expect(r).toMatchObject({ ok: true, binding: { label: 'expanded' }, result: { build: 'expanded' } }); expect(r.binding.implSha256).toBe(H('c').slice(0, 16)); expect(JSON.stringify(r)).not.toContain(APP);
  });
  it('rejects unknown fields, bad expectations and unconfigured subject aliases before any request; resolves expected member aliases server-side', async () => {
    const m = module(); expect(await m.h({ payload: { probeId: 'application-role', principal: 'app', path: '/x' } }, call(ENV))).toMatchObject({ code: 'REQUEST_UNKNOWN_FIELD' }); expect(await m.h({ payload: { probeId: 'application-role', principal: 'app', expected: { count: -1 } } }, call(ENV))).toMatchObject({ code: 'EXPECTATION_INVALID' });
    expect(await m.h({ payload: { probeId: 'application-role', principal: 'app', expected: { members: ['5b10ac8d82e05b22cc7d4ef5'] } } }, call(ENV))).toMatchObject({ code: 'EXPECTATION_INVALID' }); expect(await m.h({ payload: { probeId: 'group-member', principal: 'user', params: { groupId: UUID }, expected: { members: ['u1'] } } }, call(ENV))).toMatchObject({ code: 'SUBJECT_NOT_CONFIGURED' }); expect(m.t.calls).toEqual([]);
    const ok = module(CTX, {}, ports(() => page([acct('acct-ordinary-xxxx')], { total: 1, isLast: true }))); const r = await ok.h({ payload: { probeId: 'group-member', principal: 'user', params: { groupId: UUID }, expected: { members: ['ordinary'] } } }, call(ENV)) as { verdict: string; completeAccess: string };
    expect(r).toMatchObject({ verdict: 'MATCH', completeAccess: 'ESTABLISHED' }); expect(JSON.stringify(r)).not.toContain('acct-ordinary');
  });
  it('uses no storage, schedule, fetch, external host or web trigger (comments excluded)', () => {
    const src = ['s0Module.ts', 's0Engine.ts', 's0ProbePlan.ts', 's0Context.ts'].map((f) => readFileSync(join('variants/s0-scope-probe', f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/\.kv\b|storage\.|\bfetch\s*\(|https?:\/\/|scheduledTrigger|setInterval|webtrigger|requestConfluence|requestBitbucket|console\.(log|error|warn)|method:\s*'(PUT|DELETE|PATCH)/i);
  });
});

describe('isolation of the variant from the production tree', () => {
  const registry = JSON.parse(readFileSync('tools/variants/variants.json', 'utf8'));
  const shipped = readFileSync('manifest.yml', 'utf8'); const variant = readFileSync('variants/s0-scope-probe/manifest.s0-scope-probe.variant.yml', 'utf8'); const baselineM = readFileSync('variants/s0-scope-probe-baseline/manifest.s0-scope-probe-baseline.variant.yml', 'utf8');
  const scopesOf = (t: string) => (/^\s{2}scopes:\n((?:\s{4}- .+\n)+)/m.exec(t)?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*- /, '').trim()).filter(Boolean);
  it('the production manifest holds only the three shipped scopes and no S0 module; expanded scopes exist only in the variant, read-only, additively', () => {
    expect(scopesOf(shipped)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(shipped).not.toMatch(/s0Console|s0-probe/);
    const extra = scopesOf(variant).filter((x) => !scopesOf(shipped).includes(x)); expect(extra.length).toBeGreaterThan(5); expect(extra.every((x) => /^read:/.test(x))).toBe(true); expect(manifestDelta(shipped, variant).ok).toBe(true);
    expect(S0_PROBES.flatMap((p) => p.scopes).every((s) => extra.includes(s))).toBe(true);
  });
  it('BASELINE and EXPANDED differ only by the scopes: same added module and resource, same overlay, adapters and generated-config source', () => {
    expect(scopesOf(baselineM)).toEqual(scopesOf(shipped)); const added = (m: string) => manifestDelta(shipped, m).added.filter((l: string) => l.trim() && !l.trim().startsWith('#'));
    const a = added(variant).filter((l: string) => !/^\s{4}- read:/.test(l)); expect(a).toEqual(added(baselineM)); expect(a.join('\n')).toContain('s0Console'); expect(added(baselineM).every((l: string) => !/^\s{4}- read:/.test(l))).toBe(true);
    const ov = (n: string) => JSON.parse(readFileSync(`variants/${n}/overlay.json`, 'utf8')); expect({ ...ov('s0-scope-probe-baseline'), variant: 's0-scope-probe' }).toEqual(ov('s0-scope-probe'));
    const r = registry.variants; expect(r['s0-scope-probe-baseline'].adapters).toEqual(r['s0-scope-probe'].adapters); expect(r['s0-scope-probe'].generated.label).toBe('expanded'); expect(r['s0-scope-probe-baseline'].generated.label).toBe('baseline'); expect(r['s0-scope-probe'].console).toEqual(r['s0-scope-probe-baseline'].console);
  });
  it('jira:adminPage validity (Forge allows one ordinary entry and one Configure/Get-started entry): the console is the Configure page, identically in both variants, and absent from the shipped manifest', () => {
    const entries = (m: string) => { const b = /^ {2}jira:adminPage:\n((?: {4,}.*\n|\s*\n)+)/m.exec(m)?.[1] ?? ''; return b.split(/^ {4}- key: /m).slice(1).map((e) => 'key: ' + e); };
    const special = (e: string) => /useAsConfig:\s*true|useAsGetStarted:\s*true/.test(e);
    const ship = entries(shipped); expect(ship.length).toBe(1); expect(ship.filter((e) => !special(e)).length).toBe(1); expect(shipped).not.toMatch(/s0Console|useAsConfig/);
    for (const m of [variant, baselineM]) { const es = entries(m); expect(es.filter((e) => !special(e)).length).toBe(1); expect(es.filter(special).length).toBe(1); const c = es.find(special)!; expect(c).toMatch(/key: firsttry-s0-probe-console/); expect(c).toMatch(/useAsConfig:\s*true/); expect(c).not.toMatch(/useAsGetStarted|pages:|sections:/); expect(es.find((e) => !special(e))!.trim()).toBe(ship[0].trim()); }
    expect(entries(variant).map((e) => e.trim())).toEqual(entries(baselineM).map((e) => e.trim()));
  });
  it('no production source imports the variant and no shipped module registers the probe key', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx|mts|js|mjs)$/.test(n) ? [p] : []; });
    expect(walk('src').filter((f) => /s0-scope-probe|s0ProbePlan|s0Module|s0Engine|s0Context|s0Build|ft_s0Probe|FT_S0_/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
  it('the overlay is a patch-only descriptor on modules.ts and passes the guard', () => {
    const overlay = JSON.parse(readFileSync('variants/s0-scope-probe/overlay.json', 'utf8')); const read = (r: string) => { try { return readFileSync(r, 'utf8'); } catch { return undefined; } };
    expect(overlayRefusals({ registry, variant: 's0-scope-probe', overlay, read })).toEqual([]); expect(overlay.shims).toEqual([]); expect(overlay.patches.every((p: { file: string }) => p.file === 'src/resolvers/enterprise/modules.ts')).toBe(true);
  });
  it('the deployment guard rejects production, the shipped/production app ids, and an unnamed or non-allowed environment for both variants', () => {
    const ok = `ari:cloud:ecosystem::app/${APP}`;
    for (const [v, m] of [['s0-scope-probe', variant], ['s0-scope-probe-baseline', baselineM]] as const) {
      const r = (o: object) => refusals({ registry, variant: v, env: 'staging', appId: ok, shippedManifest: shipped, variantManifest: m, ...o });
      expect(r({})).toEqual([]); expect(r({ env: 'production' })).toContain('PRODUCTION_ENVIRONMENT_REFUSED'); expect(r({ env: undefined })).toContain('ENVIRONMENT_NOT_NAMED');
      for (const id of registry.refuse.appIds) expect(r({ appId: `ari:cloud:ecosystem::app/${id}` })).toContain('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
    }
  });
  it('the builder GENERATES the trusted build config per variant (label, app id, environment, digests); the two builds share the implementation digest and differ in scopes', () => {
    if (!existsSync('src/gadget-ui/node_modules/@forge/bridge')) return;   // the console bundler needs the gadget dependencies (installed by the gadget build step)
    const dist = mkdtempSync(join(tmpdir(), 'ft-s0d-')); writeFileSync(join(dist, 'index.html'), '<html></html>'); writeFileSync(join(dist, 'app.js'), 'x');
    const gen = (v: string, env = 'staging') => { const out = mkdtempSync(join(tmpdir(), 'ft-s0o-')); const r = build({ variant: v, env, appId: `ari:cloud:ecosystem::app/${APP}`, out, distDir: dist, git: (a: string[]) => (a[0] === 'status' ? '' : 'c'.repeat(40)), processEnv: {} }); const cfg = r.ok ? readFileSync(join(out, 'app/variants/s0-scope-probe/s0Build.gen.ts'), 'utf8') : ''; const consoleOk = r.ok && existsSync(join(out, 'app/variants/s0-scope-probe/console-dist/app.js')) && existsSync(join(out, 'app/variants/s0-scope-probe/console-dist/index.html')); const c = r.ok ? readFileSync(join(out, 'app/variants/s0-scope-probe/console-dist/app.js'), 'utf8') : ''; rmSync(out, { recursive: true, force: true }); return { r, cfg: r.ok ? JSON.parse(/= (\{.*\}) as const/.exec(cfg)![1]!) : null, consoleOk, console: c }; };
    const a = gen('s0-scope-probe-baseline'); const b = gen('s0-scope-probe'); expect(a.r.ok, JSON.stringify(a.r)).toBe(true); expect(b.r.ok, JSON.stringify(b.r)).toBe(true);
    expect(a.cfg).toMatchObject({ label: 'baseline', environment: 'staging', appId: APP, variant: 's0-scope-probe-baseline' }); expect(b.cfg).toMatchObject({ label: 'expanded', appId: APP, variant: 's0-scope-probe' });
    expect(a.cfg.implSha256).toBe(b.cfg.implSha256); expect(a.cfg.scopesSha256).not.toBe(b.cfg.scopesSha256); expect(a.consoleOk && b.consoleOk).toBe(true); expect(b.console).toContain('ft_s0Probe_v1'); expect(readFileSync('variants/s0-scope-probe/console/main.js', 'utf8').replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|window\.open|location/); expect(readFileSync('variants/s0-scope-probe/console/main.js', 'utf8').match(/invoke\(/g)).toHaveLength(1);
    expect(gen('s0-scope-probe', 'production').r.ok).toBe(false);
  });
});
