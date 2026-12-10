import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JIRA_WRITE_ALLOWLIST, EXPLICITLY_REFUSED, checkRequest, allowlistedTransport, scopesFor, JiraWriteRefused, type JiraWriteRequest, type WriteCapabilityId } from '../../../../src/domain/enterprise/writes/jiraWriteAllowlist';

const APP = join(__dirname, '../../../..');
const ALL: WriteCapabilityId[] = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8', 'C9'];
const ok = (c: string, r: JiraWriteRequest) => checkRequest(c, r);
const fake = () => { const calls: JiraWriteRequest[] = []; return { calls, t: async (r: JiraWriteRequest) => { calls.push(r); return { status: 204 }; } }; };

describe('jira write allowlist (R77): one tested statement of what each capability may call', () => {
  it('permits exactly the intended write of each capability', () => {
    const cases: [string, JiraWriteRequest][] = [
      ['C1', { method: 'POST', path: '/rest/api/3/issue', body: {} }],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore' }], ['C3', { method: 'POST', path: '/rest/api/3/field/customfield_10001/trash' }],
      ['C5', { method: 'POST', path: '/rest/api/3/permissionscheme/10000/permission', body: {} }], ['C5', { method: 'DELETE', path: '/rest/api/3/permissionscheme/10000/permission/10100' }],
      ['C6', { method: 'POST', path: '/rest/api/3/project/ABC/role/10002', body: { groupId: ['5c9ab1d2-0000-4000-8000-000000000001'] } }],
      ['C6', { method: 'DELETE', path: '/rest/api/3/project/ABC/role/10002', query: { groupId: '5c9ab1d2-0000-4000-8000-000000000001' } }],
      ['C7', { method: 'POST', path: '/rest/api/3/screens', body: {} }], ['C7', { method: 'PUT', path: '/rest/api/3/workflowscheme/10000/workflow', query: { workflowName: 'Standard flow' }, body: { workflow: 'Standard flow', issueTypes: ['10001'] } }],
      ['C8', { method: 'DELETE', path: '/rest/api/3/filter/10000/permission/10001' }],
      ['C9', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore' }], ['C9', { method: 'POST', path: '/rest/api/3/permissionscheme/10000/permission', body: {} }],
    ];
    for (const [c, r] of cases) expect(ok(c, r).allowed, `${c} ${r.method} ${r.path}`).toBe(true);
  });
  it('refuses, for every capability, every operation the granted scopes also authorise but no capability may call', () => {
    for (const c of ALL) for (const r of EXPLICITLY_REFUSED) expect(ok(c, { method: r.method, path: r.path, ...(r.method === 'GET' ? {} : { body: {} }) }).allowed, `${c} ${r.method} ${r.path}`).toBe(false);
  });
  it('C3: permanent delete is refused even though delete:field:jira authorises it; C9 has no removing operation and no C7/C8 operation', () => {
    expect(ok('C3', { method: 'DELETE', path: '/rest/api/3/field/customfield_10001' })).toEqual({ allowed: false, code: 'METHOD_OR_PATH_NOT_ALLOWED' });
    expect(JIRA_WRITE_ALLOWLIST.filter((o) => o.capability === 'C9' && o.method === 'DELETE')).toHaveLength(0);
    expect(scopesFor('C9').delete).toEqual([]);
    expect(ok('C9', { method: 'POST', path: '/rest/api/3/screens', body: {} }).allowed).toBe(false);
  });
  it('C4 is HELD: nothing is allowed, including group membership; unknown capability refused', () => {
    expect(JIRA_WRITE_ALLOWLIST.filter((o) => o.capability === 'C4')).toHaveLength(0);
    expect(ok('C4', { method: 'POST', path: '/rest/api/3/group/user', query: { groupId: 'x' }, body: {} })).toEqual({ allowed: false, code: 'CAPABILITY_HELD' });
    expect(ok('C10', { method: 'GET', path: '/rest/api/3/screens' })).toEqual({ allowed: false, code: 'CAPABILITY_UNKNOWN' });
  });
  it('C1: the designed-but-unimplemented remote link and label edit are refused until an adapter and scope change add them', () => {
    expect(ok('C1', { method: 'POST', path: '/rest/api/3/issue/ABC-12/remotelink', body: {} }).allowed).toBe(false); expect(ok('C1', { method: 'PUT', path: '/rest/api/3/issue/ABC-12', body: {} }).allowed).toBe(false);
  });
  it('a capability cannot call another capability\'s operation', () => {
    expect(ok('C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/trash' }).allowed).toBe(false);
    expect(ok('C3', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore' }).allowed).toBe(false);
    expect(ok('C5', { method: 'DELETE', path: '/rest/api/3/filter/10000/permission/1' }).allowed).toBe(false);
  });
  it('hostile shapes: traversal, encoded or smuggled query, newline, wrong verb, body on a bodiless operation, missing body, user actor, replace-all, updateDraftIfNeeded, multiple groups', () => {
    const bad: [string, JiraWriteRequest, string][] = [
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_1/../../issue/restore' }, 'REQUEST_MALFORMED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore?x=1' }, 'REQUEST_MALFORMED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore\nDELETE' }, 'REQUEST_MALFORMED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/%72estore' }, 'REQUEST_MALFORMED'],
      ['C2', { method: 'PUT', path: '/rest/api/3/field/customfield_10001/restore' }, 'METHOD_OR_PATH_NOT_ALLOWED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/summary/restore' }, 'METHOD_OR_PATH_NOT_ALLOWED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore', body: {} }, 'BODY_NOT_ALLOWED'],
      ['C2', { method: 'POST', path: '/rest/api/3/field/customfield_10001/restore', query: { force: 'true' } }, 'QUERY_NOT_ALLOWED'],
      ['C1', { method: 'POST', path: '/rest/api/3/issue' }, 'BODY_REQUIRED'],
      ['C6', { method: 'DELETE', path: '/rest/api/3/project/ABC/role/10002', query: { user: '5b10ac8d82e05b22cc7d4ef5' } }, 'QUERY_NOT_ALLOWED'],
      ['C6', { method: 'DELETE', path: '/rest/api/3/project/ABC/role/10002' }, 'QUERY_NOT_ALLOWED'],
      ['C6', { method: 'POST', path: '/rest/api/3/project/ABC/role/10002', body: { user: ['5b10ac8d82e05b22cc7d4ef5'] } }, 'BODY_NOT_ALLOWED'],
      ['C6', { method: 'POST', path: '/rest/api/3/project/ABC/role/10002', body: { groupId: ['a', 'b'] } }, 'BODY_NOT_ALLOWED'],
      ['C6', { method: 'PUT', path: '/rest/api/3/project/ABC/role/10002', body: { categorisedActors: {} } }, 'METHOD_OR_PATH_NOT_ALLOWED'],
      ['C7', { method: 'PUT', path: '/rest/api/3/workflowscheme/10000/workflow', query: { workflowName: 'x' }, body: { workflow: 'x', issueTypes: [], updateDraftIfNeeded: true } }, 'BODY_NOT_ALLOWED'],
      ['C7', { method: 'PUT', path: '/rest/api/3/workflowscheme/10000/workflow', body: { workflow: 'x' } }, 'QUERY_NOT_ALLOWED'],
    ];
    for (const [c, r, code] of bad) expect(ok(c, r), `${c} ${r.method} ${r.path}`).toEqual({ allowed: false, code });
  });
  it('transport wrapper: a refused request never reaches the inner transport; an allowed one does exactly once', async () => {
    const f = fake(); const t = allowlistedTransport('C3', f.t);
    await expect(t({ method: 'DELETE', path: '/rest/api/3/field/customfield_10001' })).rejects.toBeInstanceOf(JiraWriteRefused);
    await expect(t({ method: 'POST', path: '/rest/api/3/field/customfield_10001/restore' })).rejects.toThrow('JIRA_WRITE_REFUSED:METHOD_OR_PATH_NOT_ALLOWED');
    expect(f.calls).toHaveLength(0);
    expect((await t({ method: 'POST', path: '/rest/api/3/field/customfield_10001/trash' })).status).toBe(204); expect(f.calls).toHaveLength(1);
    const h = fake(); await expect(allowlistedTransport('C4', h.t)({ method: 'GET', path: '/rest/api/3/group/member' })).rejects.toThrow('CAPABILITY_HELD'); expect(h.calls).toHaveLength(0);
  });
  it('every WRITE operation names at least one write: or delete: scope; no classic scope appears; ids are unique', () => {
    const ids = JIRA_WRITE_ALLOWLIST.map((o) => o.id); expect(new Set(ids).size).toBe(ids.length);
    for (const o of JIRA_WRITE_ALLOWLIST) { expect(o.scopes.some((s) => /^(write|delete):/.test(s)) || o.kind === 'READ', o.id).toBe(true); for (const s of o.scopes) expect(s, o.id).toMatch(/^(read|write|delete):[a-z.-]+:jira$/); }
  });
  it('companion JSON matches the registry operation for operation and records the verification status', () => {
    const j = JSON.parse(readFileSync(join(APP, 'docs/enterprise/write_scope_assessment_r77.json'), 'utf8'));
    expect(j.activation).toBe(false); expect(j.shippedManifestChanged).toBe(false);
    for (const c of ALL) expect(j.capabilities[c].allowedOperations.map((o: any) => o.id), c).toEqual(JIRA_WRITE_ALLOWLIST.filter((o) => o.capability === c).map((o) => o.id));
    expect(j.verification.forgeAcceptsGranularWithoutClassic).toMatch(/^UNVERIFIED/); expect(j.verification.asUserWorksWithGranular).toMatch(/^UNVERIFIED/);
    expect(j.scopeCoverage['delete:field:jira'].operations).toContain('DELETE /field/{id}');
  });
  it('static: the module is pure (no @forge, fetch, requestJira, process or fs)', () => {
    const src = readFileSync(join(APP, 'src/domain/enterprise/writes/jiraWriteAllowlist.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/@forge|\bfetch\s*\(|requestJira|\bimport\b|process\.|node:/);
  });
});
