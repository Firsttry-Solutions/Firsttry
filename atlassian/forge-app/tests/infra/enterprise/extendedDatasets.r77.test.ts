/** R77 extended read-scope datasets: contract shapes recorded from the official OpenAPI v3 (no network), scope gate, flag default OFF, hostile cases. */
import { describe, it, expect } from 'vitest';
import { collectExtended, MAX_FANOUT } from '../../../src/infra/enterprise/extendedDatasetCollector';
import { EXTENDED_DATASET_PLAN, EXTENDED_DATASETS_FLAG, extendedDatasetsEnabled, extendedCoverageDto, scopeDecision, planOf, type ExtendedDatasetId, type ExtendedResult } from '../../../src/domain/enterprise/inventory/extendedDatasets';
import { port, resp } from '../../support/r77/fakes.mts';

const ON = { [EXTENDED_DATASETS_FLAG]: 'true' };
const page = (values: unknown[], extra: object = {}) => ({ startAt: 0, maxResults: 50, total: values.length, isLast: true, values, ...extra });
const SHAPES: Record<string, unknown> = {
  workflows: page([{ id: 'wf-1', name: 'Software workflow', scope: { type: 'GLOBAL' }, statuses: [{}, {}], transitions: [{}, {}, {}], version: { id: 'x' } }]),
  workflowSchemes: page([{ id: 10100, name: 'Scheme A', defaultWorkflow: 'jira', issueTypeMappings: { '10001': 'wf' }, lastModifiedUser: { accountId: '5ab8f18d741e9c2c7e9d4538', displayName: 'Ann Admin', emailAddress: 'ann@example.com' } }]),
  issueTypeSchemes: page([{ id: '10000', name: 'Default Issue Type Scheme', defaultIssueTypeId: '10001' }]),
  screens: page([{ id: 1, name: 'Default Screen', scope: { type: 'PROJECT', project: { id: '1' } } }]),
  screenSchemes: page([{ id: 1, name: 'Default Screen Scheme', screens: { default: 1, edit: 2 }, issueTypeScreenSchemes: { total: 3, values: [] } }]),
  notificationSchemes: page([{ id: 10000, name: 'Default Notification Scheme', notificationSchemeEvents: [{ event: { id: 1 }, notifications: [{ notificationType: 'User', parameter: '5ab8f18d741e9c2c7e9d4538', emailAddress: 'bob@example.com' }] }] }]),
};
const happy = (id: ExtendedDatasetId) => port((p) => resp(200, SHAPES[id]));
const ctx = (extra: object = {}) => ({ env: ON, grantedScopes: null, ...extra });

describe('flag and scope gate', () => {
  it('the flag is OFF unless exactly "true"; OFF means no Jira call at all and DISABLED for every dataset', async () => {
    for (const v of [undefined, '', 'TRUE', '1', 'yes', 'false']) expect(extendedDatasetsEnabled({ [EXTENDED_DATASETS_FLAG]: v })).toBe(false);
    for (const p of EXTENDED_DATASET_PLAN) { const pt = port(() => resp(200, {})); const r = await collectExtended(p.id, pt, { env: {}, grantedScopes: null, subjects: ['a'] }); expect(r.state).toBe('DISABLED'); expect(pt.calls).toHaveLength(0); }
  });
  it('with known granted scopes and one missing: NOT_PERMITTED, names what is missing, no call', async () => {
    const pt = port(() => resp(200, SHAPES.workflows));
    const r = await collectExtended('workflowSchemes', pt, ctx({ grantedScopes: ['read:workflow-scheme:jira'] }));
    expect(r.state).toBe('NOT_PERMITTED'); expect(r.missingScopes).toContain('read:group:jira'); expect(pt.calls).toHaveLength(0); expect(r.items).toEqual([]);
  });
  it('the three scopes held today never satisfy any extended dataset', () => { for (const p of EXTENDED_DATASET_PLAN) expect(scopeDecision(p, ['read:jira-user', 'read:jira-work', 'storage:app']).status).toBe('MISSING'); });
  it('every plan entry names read-only granular scopes only and never a write or manage scope', () => {
    for (const p of EXTENDED_DATASET_PLAN) { expect(p.granularScopes.length).toBeGreaterThan(0); for (const s of p.granularScopes) expect(s).toMatch(/^read:[a-z.-]+:jira$/); }
  });
  it('403 and 401 are NOT_PERMITTED, not an empty COMPLETE list', async () => {
    for (const st of [401, 403]) { const r = await collectExtended('screens', port(() => resp(st, { errorMessages: ['x'] })), ctx()); expect(r.state).toBe('NOT_PERMITTED'); expect(r.readCount).toBe(0); }
  });
});

describe('contract shapes (recorded from the OpenAPI v3 response schemas)', () => {
  for (const id of Object.keys(SHAPES) as ExtendedDatasetId[]) it(`${id}: COMPLETE, one entry, bounded fields`, async () => {
    const r = await collectExtended(id, happy(id), ctx()); expect(r.state).toBe('COMPLETE'); expect(r.items).toHaveLength(1); expect(r.reason).toBeNull();
  });
  it('workflowScheme: lastModifiedUser (account id, name, e-mail) never survives', async () => {
    const r = await collectExtended('workflowSchemes', happy('workflowSchemes'), ctx()); const s = JSON.stringify(r);
    expect(s).not.toMatch(/5ab8f18d|Ann Admin|ann@example/); expect(r.items[0]).toMatchObject({ i: '10100', a: 1, c: 'jira' });
  });
  it('notificationScheme: recipients (parameter, e-mail) are dropped; only the event count remains', async () => {
    const r = await collectExtended('notificationSchemes', happy('notificationSchemes'), ctx()); expect(JSON.stringify(r)).not.toMatch(/5ab8f18d|bob@example|User/); expect(r.items[0].a).toBe(1);
  });
  it('workflow: status and transition counts, scope type, no rule content', async () => { const r = await collectExtended('workflows', happy('workflows'), ctx()); expect(r.items[0]).toEqual({ i: 'wf-1', n: 'Software workflow', a: 2, b: 3, c: 'GLOBAL' }); });
  it('licence: seats and counts per application role; group names and members dropped', async () => {
    const body = [{ key: 'jira-software', name: 'Jira Software', userCount: 42, numberOfSeats: 50, remainingSeats: 8, hasUnlimitedSeats: false, groups: ['jira-software-users'], groupDetails: [{ groupId: 'g1', name: 'jira-software-users' }], userCountDescription: '42 users' }, { key: 'jira-core', name: 'Jira Core', userCount: 3, hasUnlimitedSeats: true, numberOfSeats: -1 }];
    const r = await collectExtended('licence', port(() => resp(200, body)), ctx()); expect(r.state).toBe('COMPLETE');
    expect(r.items).toEqual([{ i: 'jira-software', n: 'Jira Software', a: 42, b: 50, c: null }, { i: 'jira-core', n: 'Jira Core', a: 3, b: null, c: 'UNLIMITED' }]); expect(JSON.stringify(r)).not.toMatch(/jira-software-users|g1/);
  });
  it('group member counts: one call per group with maxResults=1, only total kept, no account ids', async () => {
    const pt = port(() => resp(200, { total: 7, values: [{ accountId: '5ab8f18d741e9c2c7e9d4538', displayName: 'Ann' }], isLast: false }));
    const r = await collectExtended('groupMemberCounts', pt, ctx({ subjects: ['g1', 'g2'] }));
    expect(r.state).toBe('COMPLETE'); expect(pt.calls.every((c) => /maxResults=1$/.test(c))).toBe(true); expect(r.items).toEqual([{ i: 'g1', n: '', a: 7 }, { i: 'g2', n: '', a: 7 }]); expect(JSON.stringify(r)).not.toMatch(/5ab8f18d|Ann/);
  });
  it('field contexts: fan-out per field, global and scoped contexts classified', async () => {
    const pt = port((p) => resp(200, page([{ id: p.includes('customfield_1') ? '1' : '2', name: 'Default Configuration Scheme', isGlobalContext: true, isAnyIssueType: true }])));
    const r = await collectExtended('fieldContexts', pt, ctx({ subjects: ['customfield_1', 'customfield_2'] })); expect(r.state).toBe('COMPLETE'); expect(r.items).toHaveLength(2); expect(pt.calls[0]).toContain('/field/customfield_1/context');
  });
});

describe('hostile', () => {
  it('malformed JSON or wrong shape: UNKNOWN, never an empty COMPLETE', async () => {
    expect((await collectExtended('workflows', port(() => resp(200, '__THROW__')), ctx())).state).toBe('UNKNOWN');
    expect((await collectExtended('workflows', port(() => resp(200, { values: 'x' })), ctx())).state).toBe('UNKNOWN');
    expect((await collectExtended('licence', port(() => resp(200, { not: 'array' })), ctx())).state).toBe('UNKNOWN');
  });
  it('a thrown port error is UNKNOWN READ_FAILED', async () => { const r = await collectExtended('screens', { get: async () => { throw new Error('boom'); } }, ctx()); expect(r).toMatchObject({ state: 'UNKNOWN', reason: 'READ_FAILED' }); });
  it('an oversized page is refused', async () => { const big = page(Array.from({ length: 500 }, (_, i) => ({ id: String(i), name: 'n' + i }))); const r = await collectExtended('issueTypeSchemes', port(() => resp(200, big)), ctx()); expect(r.state).toBe('UNKNOWN'); expect(r.reason).toBe('OVERSIZED_PAGE'); expect(r.items).toEqual([]); });
  it('429 pauses PARTIAL with Retry-After (capped) and keeps what was read', async () => {
    const r = await collectExtended('screens', port((p, n) => (n === 1 ? resp(200, page([{ id: 1, name: 'A' }], { isLast: false })) : resp(429, {}, { 'Retry-After': '99999' }))), ctx());
    expect(r).toMatchObject({ state: 'PARTIAL', reason: 'RATE_LIMITED', retryAfterSeconds: 3600, readCount: 1 });
  });
  it('permission lost mid-read: PARTIAL, not NOT_PERMITTED with data hidden', async () => {
    const r = await collectExtended('screens', port((p, n) => (n === 1 ? resp(200, page([{ id: 1, name: 'A' }], { isLast: false })) : resp(403, {}))), ctx()); expect(r.state).toBe('PARTIAL'); expect(r.readCount).toBe(1);
  });
  it('an endless last=false listing stops at the page cap as PARTIAL', async () => {
    const pt = port((p, n) => resp(200, page([{ id: n, name: 'S' + n }], { isLast: false }))); const r = await collectExtended('workflows', pt, ctx());
    expect(r).toMatchObject({ state: 'PARTIAL', reason: 'PAGE_LIMIT' }); expect(pt.calls.length).toBe(planOf('workflows').maxPages);
  });
  it('unreadable entries and identifier-shaped names make the section PARTIAL and are never stored', async () => {
    const r = await collectExtended('screens', port(() => resp(200, page([{ id: 1, name: 'ok' }, { id: 2, name: 'ann@example.com' }, { id: 3, name: '5ab8f18d741e9c2c7e9d4538' }, null, { name: 'no id' }]))), ctx());
    expect(r.state).toBe('PARTIAL'); expect(r.unreadable).toBe(4); expect(r.items).toHaveLength(1); expect(JSON.stringify(r)).not.toMatch(/example\.com|5ab8f18d/);
  });
  it('fan-out is capped and reported, never silently complete', async () => {
    const subs = Array.from({ length: MAX_FANOUT + 5 }, (_, i) => `g${i}`); const r = await collectExtended('groupMemberCounts', port(() => resp(200, { total: 1 })), ctx({ subjects: subs }));
    expect(r).toMatchObject({ state: 'PARTIAL', reason: 'FANOUT_CAP' }); expect(r.items).toHaveLength(MAX_FANOUT);
  });
  it('fan-out with no subjects is UNKNOWN; a group call that fails 403 first is NOT_PERMITTED', async () => {
    expect((await collectExtended('groupMemberCounts', port(() => resp(200, {})), ctx())).state).toBe('UNKNOWN');
    expect((await collectExtended('groupMemberCounts', port(() => resp(403, {})), ctx({ subjects: ['g'] }))).state).toBe('NOT_PERMITTED');
  });
  it('installation isolation: two collections with separate ports and no shared state never mix data', async () => {
    const [a, b] = await Promise.all([collectExtended('screens', port(() => resp(200, page([{ id: 1, name: 'A-only' }]))), ctx()), collectExtended('screens', port(() => resp(200, page([{ id: 9, name: 'B-only' }]))), ctx())]);
    expect(JSON.stringify(a)).not.toContain('B-only'); expect(JSON.stringify(b)).not.toContain('A-only');
  });
  it('the collector only issues GET paths (read-only port has no other verb) and only the documented endpoints', async () => {
    const pt = happy('workflows'); await collectExtended('workflows', pt, ctx()); expect(pt.calls.every((c) => c.startsWith('/rest/api/3/'))).toBe(true);
  });
});

describe('DTO truthfulness', () => {
  it('flag off: every dataset DISABLED, no count shown', () => { const d = extendedCoverageDto(false, []); expect(d.datasets.every((x) => x.state === 'DISABLED' && x.readCount === null)).toBe(true); expect(d.complete).toBe(0); });
  it('flag on without a result: UNKNOWN; NOT_PERMITTED shows missing scopes and no count; PARTIAL shows lower-bound count', async () => {
    const np = await collectExtended('workflowSchemes', port(() => resp(200, {})), ctx({ grantedScopes: [] }));
    const part: ExtendedResult = { id: 'screens', state: 'PARTIAL', reason: 'PAGE_LIMIT', readCount: 5, unreadable: 1, pagesRead: 2, retryAfterSeconds: null, items: [], missingScopes: [] };
    const d = extendedCoverageDto(true, [np, part]); const by = (id: string) => d.datasets.find((x) => x.id === id)!;
    expect(by('workflows').state).toBe('UNKNOWN'); expect(by('workflowSchemes')).toMatchObject({ state: 'NOT_PERMITTED', readCount: null }); expect(by('workflowSchemes').missingScopes.length).toBeGreaterThan(0); expect(by('screens')).toMatchObject({ state: 'PARTIAL', readCount: 5 }); expect(d.complete).toBe(0);
    expect(by('workflowSchemes').statement).toMatch(/not an empty list/);
  });
});
