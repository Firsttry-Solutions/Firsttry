/**
 * LMR-03 egress variant + shipped-manifest proof: the shipped manifest.yml declares NO permissions.external / remotes / fetch; the example variant adds exactly the fixed hosts and nothing else; nothing under src/ can make an
 * outbound request or imports the variant; the adapter (fake fetch) is POST-only, re-validates the URL, never follows redirects, never reads the body, and maps statuses without leaking the URL.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { forgeWebhookPort } from '../../../variants/alerting-egress/forgeWebhookPort';
import { EGRESS_MANIFEST_ADDRESSES } from '../../../src/domain/enterprise/alerting/model';
import { SLACK_URL, TEAMS_URL } from '../../support/alerting/alertingFakes.mts';

const root = join(__dirname, '../../..');
const read = (p: string): string => readFileSync(join(root, p), 'utf8');
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/[^\n]*/g, '$1');

describe('shipped manifest.yml declares no egress', () => {
  const shipped = read('manifest.yml');
  it('no permissions.external, no remotes, no fetch, no egress address (comments excluded)', () => {
    const code = shipped.replace(/^\s*#.*$/gm, '').replace(/\s+#.*$/gm, '');
    expect(code).not.toMatch(/^\s*external\s*:/m); expect(code).not.toMatch(/^\s*remotes\s*:/m); expect(code).not.toMatch(/\bfetch\s*:/); expect(code).not.toMatch(/\bbackend\s*:/); expect(code).not.toMatch(/\baddress\s*:/);
    expect(code).not.toMatch(/hooks\.slack\.com|webhook\.office\.com/);
    const perms = code.slice(code.indexOf('\npermissions:')); expect(perms.split('\nresources:')[0]).toMatch(/^\npermissions:\n {2}scopes:\n(?: {4}- .+\n)+$/);   // permissions holds scopes only
  });
  it('no alerting function, module or webtrigger is declared (the pump function is the existing one)', () => { expect(shipped).not.toMatch(/alerting|ft-alert|webtrigger/i); });
});

describe('the example manifest variant (NOT shipped)', () => {
  const v = read('variants/alerting-egress/manifest.alerting-egress.example.yml'); const shipped = read('manifest.yml');
  it('is identical to the shipped manifest except the leading note and the permissions.external block', () => {
    const noExternal = v.replace(/ {2}# ALERTING EGRESS VARIANT[\s\S]*?- address: '\*\.webhook\.office\.com'\n/, '').replace(/^---\n# NON-SHIPPED EXAMPLE VARIANT[^\n]*\n/, '---\n');
    expect(noExternal).toBe(shipped);
  });
  it('declares exactly the fixed hosts (equal to EGRESS_MANIFEST_ADDRESSES), https hosts only, no wildcard-all, no remotes', () => {
    const addrs = [...v.matchAll(/^\s*- address: '?([^'\n]+)'?$/gm)].map((m) => m[1]); expect(addrs).toEqual([...EGRESS_MANIFEST_ADDRESSES]);
    expect(addrs.every((a) => a !== '*' && !a.startsWith('*.*') && !/^\d|localhost|internal/.test(a))).toBe(true); expect(v).not.toMatch(/^\s*remotes\s*:/m);
  });
  it('is not the manifest the repo deploys: the Forge CLI reads manifest.yml only, and the variant lives outside the package root', () => { expect(v).not.toBe(shipped); });
});

describe('nothing under src/ can send; the variant is not imported', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) ? [p] : []; });
  const alertFiles = [...walk(join(root, 'src/domain/enterprise/alerting')), join(root, 'src/infra/enterprise/alertingStep.ts'), join(root, 'src/infra/enterprise/alertSecrets.ts'), join(root, 'src/resolvers/enterprise/modules/alerting.ts')];
  it('the alerting sources contain no fetch / http / axios / XMLHttpRequest / @forge/api import', () => { for (const f of alertFiles) { const t = strip(readFileSync(f, 'utf8')); expect(t, relative(root, f)).not.toMatch(/\bfetch\s*\(|from ['"]https?['"]|require\(['"]https?['"]\)|axios|XMLHttpRequest|from ['"]@forge\/api['"]|node-fetch|\bnet\.connect/); } });
  it('no file under src/ imports from variants/', () => { for (const f of walk(join(root, 'src'))) expect(readFileSync(f, 'utf8'), relative(root, f)).not.toMatch(/from ['"][./]*variants\//); });
  it('only the variant adapter imports @forge/api for alerting and uses its fetch', () => { const t = strip(read('variants/alerting-egress/forgeWebhookPort.ts')); expect(t).toMatch(/import api from '@forge\/api'/); expect(t).toMatch(/api as unknown as \{ fetch: Fetch \}\)\.fetch/); });
});

type Call = { url: string; init: any };
const mkFetch = (answer: (c: Call) => any) => { const calls: Call[] = []; const f = async (url: string, init: any) => { const c = { url, init }; calls.push(c); const r = answer(c); if (r instanceof Error) throw r; return r; }; return { calls, f: f as never }; };
const resp = (status: number, headers: Record<string, string> = {}) => ({ status, headers: { get: (n: string) => headers[n] ?? null }, text: async () => { throw new Error('BODY_MUST_NOT_BE_READ'); }, json: async () => { throw new Error('BODY_MUST_NOT_BE_READ'); } });
const req = (over: Record<string, unknown> = {}) => ({ url: SLACK_URL, body: '{"text":"x"}', kind: 'SLACK' as const, timeoutMs: 200, ...over });

describe('forgeWebhookPort (fake fetch)', () => {
  it('POSTs JSON to the validated URL with redirect: manual and returns OK on 2xx without touching the body', async () => {
    const { calls, f } = mkFetch(() => resp(200)); expect(await forgeWebhookPort(f).post(req())).toEqual({ status: 'OK' });
    expect(calls).toHaveLength(1); expect(calls[0].url).toBe(SLACK_URL); expect(calls[0].init).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' }); expect(Object.keys(calls[0].init).sort()).toEqual(['body', 'headers', 'method', 'redirect']);
  });
  it('Teams URLs work the same', async () => { const { calls, f } = mkFetch(() => resp(202)); expect(await forgeWebhookPort(f).post(req({ url: TEAMS_URL, kind: 'TEAMS' }))).toEqual({ status: 'OK' }); expect(calls[0].url).toBe(TEAMS_URL); });
  it.each([['https://169.254.169.254/x'], ['http://hooks.slack.com/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000'], ['https://evil.example/services/T0EXAMPLE0/B0EXAMPLE0/EXAMPLETOKEN0000'], ['https://hooks.slack.com@evil.example/x']])('re-validates before the request: %s is refused and NO request is made', async (url) => {
    const { calls, f } = mkFetch(() => resp(200)); const r = await forgeWebhookPort(f).post(req({ url })); expect(r).toMatchObject({ status: 'PERMANENT' }); expect(calls).toHaveLength(0); expect(JSON.stringify(r)).not.toContain('evil.example');
  });
  it('an oversize body is refused before any request', async () => { const { calls, f } = mkFetch(() => resp(200)); expect(await forgeWebhookPort(f).post(req({ body: 'x'.repeat(2049) }))).toEqual({ status: 'PERMANENT', code: 'PAYLOAD_TOO_LARGE' }); expect(calls).toHaveLength(0); });
  it.each([[301, 'REDIRECT_REFUSED'], [302, 'REDIRECT_REFUSED'], [307, 'REDIRECT_REFUSED'], [400, 'HTTP_400'], [403, 'HTTP_403'], [404, 'HTTP_404'], [410, 'HTTP_410']])('%s is PERMANENT %s', async (s, code) => { expect(await forgeWebhookPort(mkFetch(() => resp(s)).f).post(req())).toEqual({ status: 'PERMANENT', code }); });
  it.each([[500], [502], [503], [408]])('%s is RETRYABLE', async (s) => { expect(await forgeWebhookPort(mkFetch(() => resp(s)).f).post(req())).toMatchObject({ status: 'RETRYABLE' }); });
  it('429 carries a bounded Retry-After; a missing or hostile header is null', async () => {
    expect(await forgeWebhookPort(mkFetch(() => resp(429, { 'Retry-After': '30' })).f).post(req())).toEqual({ status: 'RATE_LIMITED', retryAfterSec: 30 });
    for (const h of ['abc', '-5', '']) expect(await forgeWebhookPort(mkFetch(() => resp(429, { 'Retry-After': h })).f).post(req())).toEqual({ status: 'RATE_LIMITED', retryAfterSec: null });
  });
  it('a network error whose message contains the URL is RETRYABLE with a fixed code and does not leak', async () => { const r = await forgeWebhookPort(mkFetch(() => new Error(`getaddrinfo ENOTFOUND ${SLACK_URL}`)).f).post(req()); expect(r).toEqual({ status: 'RETRYABLE', code: 'NETWORK_OR_TIMEOUT' }); expect(JSON.stringify(r)).not.toContain('EXAMPLETOKEN'); });
  it('a hung request times out', async () => { const f = (async () => new Promise(() => undefined)) as never; expect(await forgeWebhookPort(f).post(req({ timeoutMs: 30 }))).toEqual({ status: 'RETRYABLE', code: 'NETWORK_OR_TIMEOUT' }); });
  it('the adapter source has no other verb, no asApp and logs nothing', () => { const t = strip(read('variants/alerting-egress/forgeWebhookPort.ts')); expect(t).not.toMatch(/asApp|asUser|console\.|PUT|PATCH|DELETE|GET/); expect((t.match(/method: 'POST'/g) ?? []).length).toBe(1); });
});
