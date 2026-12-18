import { describe, it, expect, vi } from 'vitest';
const calls: unknown[] = [];
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async (r: unknown, init: unknown) => { calls.push([r, init]); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }; } }), asApp: () => { throw new Error('asApp must not be used'); } }, route: (s: TemplateStringsArray) => s.join(''), assumeTrustedRoute: (p: string) => `ROUTE:${p}` }));
import { forgeExtendedReadPort, pathAllowed } from '../../../src/infra/enterprise/extendedForgePort';
import { EXTENDED_DATASET_PLAN } from '../../../src/domain/enterprise/inventory/extendedDatasets';
import { readFileSync } from 'node:fs';

describe('extended Forge port (read-only, allowlisted)', () => {
  it('allows exactly the documented read endpoints and refuses everything else (writes, other APIs, traversal, injection)', () => {
    for (const p of ['/rest/api/3/workflows/search?startAt=0&maxResults=50', '/rest/api/3/field/customfield_10001/context?startAt=0&maxResults=50', '/rest/api/3/group/member?groupId=abc-1&startAt=0&maxResults=1', '/rest/api/3/auditing/record?offset=0&limit=100&from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-02T00%3A00%3A00.000Z', '/rest/api/3/applicationrole']) expect(pathAllowed(p), p).toBe(true);
    for (const p of ['/rest/api/3/issue', '/rest/api/3/field', '/rest/api/3/group', '/rest/api/3/workflows/create', '/rest/api/3/workflows/search/../../issue', '/rest/api/3/auditing/record/../../x', 'https://evil.example/x', '/rest/api/3/workflows/search?x=<script>', '/rest/api/3/field/a/b/context', '', '/rest/api/3/workflows/search' + '?a='.padEnd(500, 'b')]) expect(pathAllowed(p), p).toBe(false);
  });
  it('every plan endpoint is allowed; calls run as the user with a GET-only request (no method or body)', async () => {
    for (const p of EXTENDED_DATASET_PLAN) expect(pathAllowed(p.endpoint.replace('{x}', 'abc'))).toBe(true);
    const r = await forgeExtendedReadPort().get('/rest/api/3/screens?startAt=0&maxResults=100'); expect(r.ok).toBe(true);
    expect(JSON.stringify((calls[0] as any)[0])).toContain('/rest/api/3/screens?startAt=0&maxResults=100'); expect((calls[0] as any)[1]).toEqual({ headers: { Accept: 'application/json' } });
    await expect(forgeExtendedReadPort().get('/rest/api/3/issue')).rejects.toThrow('EXTENDED_PATH_NOT_ALLOWED');
  });
  it('source: no asApp, no method/body option, no write verbs; the port is imported only lazily by the module', () => {
    const src = readFileSync(new URL('../../../src/infra/enterprise/extendedForgePort.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/asApp|method\s*:|body\s*:|POST|PUT|DELETE/);
    const mod = readFileSync(new URL('../../../src/resolvers/enterprise/modules/extendedDatasets.ts', import.meta.url), 'utf8'); expect(mod).not.toMatch(/^import .*extendedForgePort/m);
  });
});
