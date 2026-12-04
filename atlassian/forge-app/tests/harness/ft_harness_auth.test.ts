/** Temporary staging acceptance harness: authentication, scope and manifest boundary (branch harness/staging-acceptance-v1 only). */
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

vi.mock('@forge/api', () => ({ storage: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }, getAppContext: () => ({ environmentType: 'STAGING', installationAri: 'ari:cloud:ecosystem::installation/cf272e94-034b-4d95-87b1-8fcc8a5a5bf6' }), default: {} }));
vi.mock('@forge/kvs', () => ({ kvs: { get: vi.fn(), set: vi.fn(), query: vi.fn(), entity: vi.fn() }, WhereConditions: { beginsWith: (s: string) => s }, Filter: class {}, FilterConditions: {}, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' } }));

import { authorise, handler, validateBody, OPS, AUTHORISED_INSTALLATION } from '../../src/ft-harness';

const TOKEN = 'a'.repeat(40);
const ENV = { FT_HARNESS_ENABLED: 'true', FT_HARNESS_TOKEN: TOKEN };
const OK_CTX = { environmentType: 'STAGING', installationAri: 'ari:cloud:ecosystem::installation/' + AUTHORISED_INSTALLATION };
const req = (auth?: string, method = 'POST') => ({ method, headers: auth ? { authorization: [auth] } : {}, body: '{}' });

describe('harness authentication', () => {
  it('accepts only the exact token in the staging authorised installation with the kill switch on', () => {
    expect(authorise(req('Bearer ' + TOKEN), ENV, OK_CTX)).toBeNull();
  });
  it.each([
    ['kill switch off', req('Bearer ' + TOKEN), { ...ENV, FT_HARNESS_ENABLED: 'false' }, OK_CTX, 'DISABLED'],
    ['token unset', req('Bearer ' + TOKEN), { FT_HARNESS_ENABLED: 'true' }, OK_CTX, 'NOT_CONFIGURED'],
    ['short configured token', req('Bearer short'), { ...ENV, FT_HARNESS_TOKEN: 'short' }, OK_CTX, 'NOT_CONFIGURED'],
    ['no header', req(), ENV, OK_CTX, 'NO_BEARER'],
    ['GET method', req('Bearer ' + TOKEN, 'GET'), ENV, OK_CTX, 'BAD_METHOD'],
    ['PUT method', req('Bearer ' + TOKEN, 'PUT'), ENV, OK_CTX, 'BAD_METHOD'],
    ['two values', { method: 'POST', headers: { authorization: ['Bearer ' + TOKEN, 'Bearer ' + TOKEN] }, body: '{}' }, ENV, OK_CTX, 'DUPLICATE_AUTH'],
    ['duplicated header names', { method: 'POST', headers: { authorization: ['Bearer ' + TOKEN], Authorization: ['Bearer ' + TOKEN] }, body: '{}' }, ENV, OK_CTX, 'DUPLICATE_AUTH'],
    ['comma joined', { method: 'POST', headers: { authorization: ['Bearer ' + TOKEN + ', Bearer x'] }, body: '{}' }, ENV, OK_CTX, 'DUPLICATE_AUTH'],
    ['wrong scheme', req('Basic ' + TOKEN), ENV, OK_CTX, 'NO_BEARER'],
    ['wrong token', req('Bearer ' + 'b'.repeat(40)), ENV, OK_CTX, 'BAD_TOKEN'],
    ['production environment', req('Bearer ' + TOKEN), ENV, { ...OK_CTX, environmentType: 'PRODUCTION' }, 'NOT_STAGING'],
    ['other installation', req('Bearer ' + TOKEN), ENV, { ...OK_CTX, installationAri: 'ari:cloud:ecosystem::installation/00000000-0000-0000-0000-000000000000' }, 'WRONG_INSTALLATION'],
    ['no runtime context', req('Bearer ' + TOKEN), ENV, {}, 'NOT_STAGING'],
  ])('refuses: %s', (_n, r, env, ctx, reason) => {
    expect(authorise(r, env as any, ctx)).toBe(reason);
  });
  it('the handler returns only the static denied output and never logs the token', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    process.env.FT_HARNESS_ENABLED = 'true'; process.env.FT_HARNESS_TOKEN = TOKEN;
    const r = await handler({ method: 'POST', headers: { authorization: ['Bearer wrong-token-value-wrong-token-value-1'] }, body: '{"op":"collect"}' });
    expect(r).toEqual({ outputKey: 'denied' });
    expect(spy.mock.calls.flat().join(' ')).not.toContain(TOKEN);
    spy.mockRestore();
  });
  it('an authenticated request with an unknown operation or a malformed body is denied', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    process.env.FT_HARNESS_ENABLED = 'true'; process.env.FT_HARNESS_TOKEN = TOKEN;
    expect(await handler({ method: 'POST', headers: { authorization: ['Bearer ' + TOKEN] }, body: '{"op":"rm -rf"}' })).toEqual({ outputKey: 'denied' });
    expect(await handler({ method: 'POST', headers: { authorization: ['Bearer ' + TOKEN] }, body: 'not json' })).toEqual({ outputKey: 'denied' });
    spy.mockRestore();
  });
  it('the operation allow-list is closed and names nothing that takes keys, paths or code', () => {
    expect([...OPS].sort()).toEqual(['collect', 'delete_confirm', 'delete_continue', 'delete_preview', 'identity', 'inspect', 'lease_plant_expired', 'lease_state', 'lease_takeover_stale_release', 'legacy_write', 'seed']);
  });
});

describe('harness request validation', () => {
  it.each([
    [{ op: 'identity', extra: 1 }, 'UNEXPECTED_PARAMETER'],
    [{ op: 'identity', args: { x: 1 } }, 'UNEXPECTED_PARAMETER'],
    [{ op: 'collect', args: { actor: 'someone' } }, 'UNEXPECTED_PARAMETER'],
    [{ op: 'inspect', args: { environment: 'PRODUCTION', installation: 'x' } }, 'UNEXPECTED_PARAMETER'],
    [{ op: 'seed', args: { count: 41 } }, 'BAD_ARGUMENT'],
    [{ op: 'seed', args: {} }, 'BAD_ARGUMENT'],
    [{ op: 'legacy_write', args: { count: 6 } }, 'BAD_ARGUMENT'],
    [{ op: 'identity', tag: 'bad tag!' }, 'BAD_ARGUMENT'],
    [[], 'BAD_BODY'], [null, 'BAD_BODY'],
  ])('refuses %j', (b, why) => { expect(validateBody(b)).toBe(why); });
  it('accepts well-formed requests', () => {
    expect(validateBody({ op: 'seed', args: { count: 40 }, tag: 'h7.run-1' })).toMatchObject({ op: 'seed' });
    expect(validateBody({ op: 'identity' })).toMatchObject({ op: 'identity', tag: '' });
  });
});

describe('harness manifest boundary', () => {
  const m = fs.readFileSync(path.resolve(__dirname, '../../manifest.yml'), 'utf8');
  it('adds one static no-egress web trigger and nothing that needs consent', () => {
    expect(m).toMatch(/webtrigger:\s*\n\s*- key: ft-harness-trigger[\s\S]*?type: static/);
    expect((m.match(/key: ft-harness-trigger/g) || []).length).toBe(1);
    expect(m).not.toMatch(/type: dynamic/);
    expect(m).not.toMatch(/^\s*external:/m);
    expect(m).not.toMatch(/egress/i.source === 'x' ? /$^/ : /fetch:\s*\n\s*(backend|client):/);
    const scopes = m.split('scopes:')[1].split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.trim());
    expect(scopes.slice(0, 3)).toEqual(['- read:jira-user', '- read:jira-work', '- storage:app']);
  });
});
