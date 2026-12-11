/**
 * R77 operational execution, course correction A: platform list reads must PROVE completeness (schema + pagination metadata) before they may mean "none". Hostile responses: partial page, misleading empty body,
 * lying total (low and high), lying isLast, wrong startAt, page larger than its own page size, malformed and unreadable bodies, an endless or stalled filter scan. In every case the answer is UNKNOWN (null / ERROR),
 * never an empty list, and therefore never an "unused field" assertion. Applies to: the shared page check, the Jira-backed restore adapter, the restore/trash Forge adapters (the bulk-cleanup read path) and the saved-filter dependency scan.
 */
import { describe, it, expect, vi } from 'vitest';
import { completePage } from '../../../variants/common/pagedRead';
import { createJiraFieldDependencyPort, filterSearchAllowed } from '../../../variants/common/jiraFieldDependencies';
import { createJiraConfigRestoreAdapter } from '../../../variants/write-config-restore/jiraConfigRestorePort';
import { SyntheticJira, page } from '../../support/r77/syntheticJira.mts';

const calls: string[] = []; let handler: (path: string) => any = () => ({});
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown) => { const path = typeof r === 'string' ? r : String((r as { value_?: unknown })?.value_ ?? r); calls.push(path); const h = handler(path); if (h instanceof Error) throw h; return h; } }), asApp: () => ({ requestJira: async () => { throw new Error('asApp must never be used'); } }) }, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value_: s.reduce((a, p, i) => a + p + (i < v.length ? String(v[i]) : ''), '') }) }));
import { forgeRestoreFieldWritePort } from '../../../variants/write-restore-field/forgeRestoreFieldPort';
import { forgeTrashFieldWritePort } from '../../../variants/write-trash-field/forgeTrashFieldWritePort';

function resp(status: number, body: unknown = {}, headers: Record<string, string> = {}) { return { ok: status >= 200 && status < 300, status, headers: { get: (n: string) => headers[n] ?? null }, json: async () => { if (body === 'UNREADABLE') throw new SyntaxError('bad json'); return body; } }; }

/** the hostile catalogue: each is a response that must NEVER be read as "complete and empty" (or as a complete list at all) */
const HOSTILE: [string, unknown][] = [
  ['partial page (isLast false)', page([{ id: '1' }], { isLast: false, total: 2 })],
  ['partial page, total says more', page([{ id: '1' }], { total: 5 })],
  ['misleading empty: no pagination block at all', { values: [] }],
  ['misleading empty: total says there are values', page([], { total: 3, isLast: true })],
  ['misleading empty: isLast false', page([], { isLast: false, total: 0 })],
  ['lying total (too low)', page([{ id: '1' }, { id: '2' }], { total: 1 })],
  ['lying total (too high)', page([{ id: '1' }], { total: 9, isLast: true })],
  ['lying isLast (string)', page([{ id: '1' }], { isLast: 'true' })],
  ['lying total (not an integer)', page([{ id: '1' }], { total: '1' })],
  ['wrong startAt', page([{ id: '1' }], { startAt: 50 })],
  ['more values than maxResults', page([{ id: '1' }, { id: '2' }], { maxResults: 1, total: 2 })],
  ['values not an array', { values: 'x', isLast: true, total: 0, startAt: 0, maxResults: 50 }],
  ['body is an array', []], ['body is null', null], ['body is a string', 'ok'],
];

describe('completePage: the shared completeness rule', () => {
  it.each(HOSTILE)('%s => never complete', (_n, body) => { expect(completePage(body).ok).toBe(false); });
  it('a complete answer (empty or not) with a consistent pagination block is accepted; isLast alone or total alone is enough only when consistent', () => {
    expect(completePage(page([]))).toEqual({ ok: true, values: [] }); expect(completePage(page([{ id: '1' }]))).toEqual({ ok: true, values: [{ id: '1' }] });
    expect(completePage({ values: [{ id: '1' }], isLast: true })).toEqual({ ok: true, values: [{ id: '1' }] }); expect(completePage({ values: [], total: 0 })).toEqual({ ok: true, values: [] });
  });
});

describe('Forge restore/trash adapters (the bulk-cleanup association reads): incomplete evidence is UNKNOWN (null), never an empty list', () => {
  const ALL = ['contextIds', 'projectIds', 'screenIds'] as const;
  it.each(HOSTILE)('association read: %s', async (_n, body) => {
    calls.length = 0; handler = () => resp(200, body);
    for (const port of [forgeRestoreFieldWritePort(), forgeTrashFieldWritePort()]) {
      const r = await port.readAssociations('customfield_10001'); expect(r.status).toBe('OK'); if (r.status !== 'OK') return;
      for (const k of ALL) expect(r.value[k], k).toBeNull();   // UNKNOWN, not []
    }
  });
  it('an unreadable JSON body, a throwing transport and a 5xx are UNKNOWN or ERROR, never empty', async () => {
    handler = () => resp(200, 'UNREADABLE'); const a = await forgeTrashFieldWritePort().readAssociations('customfield_10001'); expect(a).toEqual({ status: 'OK', value: { contextIds: null, projectIds: null, screenIds: null } });
    handler = () => new Error('socket'); const b = await forgeTrashFieldWritePort().readAssociations('customfield_10001'); expect(b.status === 'OK' ? ALL.every((k) => b.value[k] === null) : true).toBe(true);
    handler = () => resp(500); const c = await forgeTrashFieldWritePort().readAssociations('customfield_10001'); expect(c.status === 'OK' ? ALL.every((k) => c.value[k] === null) : c.status === 'ERROR').toBe(true);
  });
  it('a complete, consistent, empty answer is the ONLY thing that reads as an empty list', async () => {
    handler = () => resp(200, page([])); expect(await forgeTrashFieldWritePort().readAssociations('customfield_10001')).toEqual({ status: 'OK', value: { contextIds: [], projectIds: [], screenIds: [] } });
  });
  it.each(HOSTILE)('field state read (name lookup) with %s is an ERROR READ_INCOMPLETE, never ABSENT', async (_n, body) => {
    handler = () => resp(200, body); const r = await forgeRestoreFieldWritePort().readField('customfield_10001'); expect(r.status === 'OK' ? r.value.state !== 'ABSENT' : r.status === 'ERROR').toBe(true);
  });
});

describe('Jira-backed restore adapter: same rules on association and holder reads', () => {
  const mk = (script: (path: string) => unknown) => { const jira = new SyntheticJira().addField('customfield_10001', 'ACTIVE').addScheme('10000').addRole('OPS', '10002'); jira.script = (c) => (c.method === 'GET' ? (script(c.path) as never) : undefined); return { jira, a: createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => 0, allowWrites: async () => true }) }; };
  it.each(HOSTILE)('association read: %s', async (_n, body) => {
    const { a } = mk(() => ({ status: 200, body })); const r = await a.fields.readAssociations('customfield_10001'); expect(r.status).toBe('OK'); if (r.status !== 'OK') return;
    expect(r.value.contextIds).toBeNull(); expect(r.value.projectIds).toBeNull(); expect(r.value.screenIds).toBeNull();
  });
  it.each(HOSTILE)('holder existence: %s is an ERROR, never "does not exist" and never "exists"', async (_n, body) => {
    const { a } = mk(() => ({ status: 200, body })); const r = await a.access.holderExistsNow('group', 'restored-group'); expect(r.status).toBe('ERROR');
  });
  it('holder: a complete empty page is "does not exist"; an unknown role is a 404 => false; unreadable JSON is an ERROR; mypermissions with a non-boolean answer is an ERROR', async () => {
    const jira = new SyntheticJira(); const a = createJiraConfigRestoreAdapter({ transport: jira, nowMs: () => 0, allowWrites: async () => true });
    expect(await a.access.holderExistsNow('group', 'nobody')).toEqual({ status: 'OK', value: false }); expect(await a.access.holderExistsNow('group', 'restored-group')).toEqual({ status: 'OK', value: true }); expect(await a.access.holderExistsNow('projectRole', '99999')).toEqual({ status: 'OK', value: false });
    jira.script = () => ({ status: 200, body: { permissions: { ADMINISTER: { havePermission: 'yes' } } } }); expect((await a.access.actorMayAdminister()).status).toBe('ERROR');
    jira.script = () => ({ status: 200, body: {} }); expect((await a.access.actorMayAdminister()).status).toBe('ERROR'); jira.script = () => ({ status: 500 }); expect((await a.access.actorMayAdminister()).status).toBe('ERROR');
  });
});

describe('saved-filter dependency scan (supported read API, GET only): complete or UNKNOWN', () => {
  const FIELD = 'customfield_10001'; const mkT = (pages: (start: number) => unknown, status = 200) => { const seen: string[] = []; return { seen, t: { request: async (m: 'GET' | 'POST', p: string) => { seen.push(`${m} ${p}`); const s = Number(/startAt=([0-9]+)/.exec(p)?.[1] ?? 0); return { ...resp(status, pages(s)) }; } } }; };
  const pgF = (start: number, vals: { id: string; jql?: string }[], total: number, isLast: boolean) => ({ startAt: start, maxResults: 100, total, isLast, values: vals });
  it('finds references by cf[N], customfield_N and the quoted name; scope is stated as the filters visible to the acting user', async () => {
    const { t, seen } = mkT((s) => pgF(s, [{ id: '1', jql: 'cf[10001] = x' }, { id: '2', jql: 'project = A' }, { id: '3', jql: '"Cost centre" is EMPTY' }, { id: '4', jql: 'customfield_10001 = 1' }, { id: '5', jql: 'cf[100010] = 1' }], 5, true));
    const r = await createJiraFieldDependencyPort(t).readFilterReferences(FIELD, 'Cost centre'); expect(r).toEqual({ status: 'OK', value: { referencingFilterIds: ['1', '3', '4'], scope: 'FILTERS_VISIBLE_TO_THE_ACTING_USER' } }); expect(seen.every((s) => s.startsWith('GET '))).toBe(true);
  });
  it('multi-page scan accumulates; a total that changes, a stall, a lying last page, a wrong startAt, a malformed body, an unreadable body, a 403 or a 429 are all NOT "no references"', async () => {
    const ok = mkT((s) => (s === 0 ? pgF(0, [{ id: '1', jql: 'x' }], 2, false) : pgF(1, [{ id: '2', jql: 'cf[10001]' }], 2, true))); expect(await createJiraFieldDependencyPort(ok.t).readFilterReferences(FIELD, 'F')).toMatchObject({ status: 'OK', value: { referencingFilterIds: ['2'] } });
    const cases: [string, (s: number) => unknown, number][] = [
      ['total changes', (s) => (s === 0 ? pgF(0, [{ id: '1' }], 2, false) : pgF(1, [{ id: '2' }], 7, true)), 200],
      ['stall (not last, nothing returned)', (s) => pgF(s, [], 3, false), 200],
      ['lying last page (total higher)', (s) => pgF(s, [{ id: '1' }], 9, true), 200],
      ['wrong startAt', () => pgF(40, [{ id: '1' }], 1, true), 200],
      ['no pagination', () => ({ values: [] }), 200], ['malformed', () => 'x', 200], ['unreadable', () => 'UNREADABLE', 200], ['forbidden', () => ({}), 403], ['rate limited', () => ({}), 429], ['server error', () => ({}), 500],
      ['entry without id', (s) => pgF(s, [{ jql: 'x' } as never], 1, true), 200],
      ['endless pages', (s) => pgF(s, [{ id: String(s) }], 1_000_000, false), 200],
    ];
    for (const [name, fn, st] of cases) { const m = mkT(fn, st); const r = await createJiraFieldDependencyPort(m.t).readFilterReferences(FIELD, 'F'); expect(r.status, name).not.toBe('OK'); }
  });
  it('the request allowlist: only the documented filter search shape; a bad field id is refused before any request', async () => {
    expect(filterSearchAllowed('/rest/api/3/filter/search?expand=jql&startAt=0&maxResults=100')).toBe(true); for (const bad of ['/rest/api/3/filter', '/rest/api/3/filter/search?expand=jql&startAt=0&maxResults=100&x=1', '/rest/api/3/filter/10000', '/rest/api/3/search?jql=x']) expect(filterSearchAllowed(bad), bad).toBe(false);
    const { t, seen } = mkT(() => ({})); await expect(createJiraFieldDependencyPort(t).readFilterReferences('summary', 'x')).rejects.toThrow('WRITE_PATH_NOT_ALLOWED'); expect(seen).toHaveLength(0);
  });
});
