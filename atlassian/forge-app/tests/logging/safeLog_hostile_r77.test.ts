/**
 * LMR-01 hostile tests for the central safe-log helper (src/shared/safeLog.ts): secret injection, personal-data injection, excessive payloads,
 * hostile object shapes, tenant pseudonym properties (fixed length, keyed, not a prefix, not reversible by an unkeyed hash, cross-tenant distinct).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { safeLog, safeLogError, formatSafeLog, tenantRef, errorFields, safeToken, SAFE_LOG_ALLOWED_KEYS } from '../../src/shared/safeLog';

const SECRET = ['xo', 'xb-1234567890-', 'SECRET', 'SECRET'].join('');
const HOOK = 'https://hooks.slack.com/services/T000/B000/SECRETSECRET';
const EMAIL = 'jane.doe@customer-corp.example';
const ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const TENANT = 'aaaaaaaa-1111-2222-3333-444444444444';

afterEach(() => vi.restoreAllMocks());

describe('safeLog: allowlisted keys and values only', () => {
  it('drops every non-allowlisted key (secrets, e-mail, account ids, URLs, raw tenant) and only counts them', () => {
    const line = formatSafeLog('info', 'TEST_EVENT', { action: 'x', webhook: HOOK, token: SECRET, email: EMAIL, accountId: ACCOUNT, tenantKey: TENANT, cloudId: TENANT, attemptedDomains: ['evil.example'], extra: { a: 1 } });
    for (const bad of [HOOK, SECRET, EMAIL, ACCOUNT, TENANT, 'evil.example']) expect(line).not.toContain(bad);
    expect(JSON.parse(line)).toEqual({ event: 'TEST_EVENT', level: 'info', action: 'x', dropped: 8 });
  });
  it('an allowlisted key carrying a secret, an e-mail, a URL, free text, a newline or an oversized string is replaced by INVALID (never echoed)', () => {
    for (const v of [HOOK, SECRET + ' extra', EMAIL, 'two words', 'line\nbreak', 'a'.repeat(65), '<script>', 'ünï']) {
      const line = formatSafeLog('warn', 'TEST_EVENT', { reasonCode: v, status: v, code: v });
      const o = JSON.parse(line);
      expect(o.reasonCode, String(v)).toBe('INVALID'); expect(o.status).toBe('INVALID');
      expect(line).not.toContain(String(v));
    }
  });
  it('objects, arrays, functions, symbols and bigint values are never serialised (INVALID), and a hostile getter / proxy / cyclic object cannot throw', () => {
    const cyc: any = { a: 1 }; cyc.self = cyc;
    const boom = new Proxy({}, { get() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
    const getter = { get status() { throw new Error('getter ' + SECRET); } };
    expect(() => formatSafeLog('info', 'TEST_EVENT', { status: cyc, code: [HOOK], mode: () => 1, kind: Symbol('s') as any, stage: 10n as any })).not.toThrow();
    const o = JSON.parse(formatSafeLog('info', 'TEST_EVENT', { status: cyc, code: [HOOK], mode: (() => 1) as any, kind: Symbol('s') as any, stage: 10n as any }));
    expect(o).toMatchObject({ status: 'INVALID', code: 'INVALID', mode: 'INVALID', kind: 'INVALID', stage: 'INVALID' });
    expect(() => safeLog('info', 'TEST_EVENT', getter as any)).not.toThrow();
    expect(() => safeLog('info', 'TEST_EVENT', boom as any)).not.toThrow();
    expect(() => safeLog('info', 'TEST_EVENT', null as any)).not.toThrow();
    expect(() => safeLog('info', 'TEST_EVENT', 'str' as any)).not.toThrow();
  });
  it('an event name that is not a fixed UPPER_SNAKE token (user input, secret, e-mail) is replaced by LOG_EVENT_INVALID', () => {
    for (const ev of [SECRET, EMAIL, 'lower_case', 'WITH SPACE', 'X', 'A'.repeat(80), '', HOOK]) { const line = formatSafeLog('info', ev); expect(JSON.parse(line).event).toBe('LOG_EVENT_INVALID'); expect(line).not.toContain(ev || '\u0000'); }
  });
  it('excessive payloads: 10 000 keys and a 5 MB string produce one short line', () => {
    const many: Record<string, unknown> = {}; for (let i = 0; i < 10000; i++) many['k' + i] = 'v'.repeat(100);
    const line = formatSafeLog('info', 'TEST_EVENT', { ...many, status: 'x'.repeat(5_000_000) });
    expect(line.length).toBeLessThan(200); expect(JSON.parse(line).dropped).toBe(10000); expect(JSON.parse(line).status).toBe('INVALID');
  });
  it('numbers: NaN / Infinity become null; the allowlist contains no identifier-bearing key (no email, account, token, secret, url, tenantKey, cloudId)', () => {
    expect(JSON.parse(formatSafeLog('info', 'TEST_EVENT', { count: NaN, deleted: Infinity, remaining: 3 }))).toMatchObject({ count: null, deleted: null, remaining: 3 });
    for (const k of SAFE_LOG_ALLOWED_KEYS) expect(k, k).not.toMatch(/email|account|token|secret|url|webhook|tenantkey|cloudid|password|domain|message|stack|error$/i);
  });
  it('emits exactly one console line at the matching level', () => {
    const l = vi.spyOn(console, 'log').mockImplementation(() => {}), w = vi.spyOn(console, 'warn').mockImplementation(() => {}), e = vi.spyOn(console, 'error').mockImplementation(() => {});
    safeLog('info', 'TEST_EVENT'); safeLog('warn', 'TEST_EVENT'); safeLog('error', 'TEST_EVENT');
    expect([l.mock.calls.length, w.mock.calls.length, e.mock.calls.length]).toEqual([1, 1, 1]);
  });
});

describe('safeLog: error reduction', () => {
  it('logs the class and a safe code only; the message, stack and cause (which carry secrets / e-mail / tenant) never appear', () => {
    const err: any = new TypeError(`failed for ${EMAIL} token ${SECRET} tenant ${TENANT} ${HOOK}`); err.code = 'ECONNRESET'; err.cause = new Error(ACCOUNT);
    const out = vi.spyOn(console, 'error').mockImplementation(() => {});
    safeLogError('TEST_FAILED', err, { resolver: 'r' });
    const line = String(out.mock.calls[0][0]);
    for (const bad of [EMAIL, SECRET, TENANT, HOOK, ACCOUNT, 'failed for', 'at ']) expect(line).not.toContain(bad);
    expect(JSON.parse(line)).toMatchObject({ event: 'TEST_FAILED', errorClass: 'TypeError', errorCode: 'ECONNRESET', resolver: 'r' });
  });
  it('a hostile code (message-like, e-mail, oversized, object) is dropped to NONE; non-Error throwables are typed, never printed', () => {
    for (const code of [EMAIL, 'a b', 'x'.repeat(100), { toString: () => SECRET }, HOOK]) expect(errorFields({ code }).errorCode).toBe('NONE');
    expect(errorFields(SECRET)).toEqual({ errorClass: 'string', errorCode: 'NONE' });
    expect(errorFields(undefined)).toEqual({ errorClass: 'NonError', errorCode: 'NONE' });
    expect(errorFields(Object.create(null))).toEqual({ errorClass: 'Object', errorCode: 'NONE' });
    class Weird extends Error {} Object.defineProperty(Weird, 'name', { value: EMAIL }); expect(errorFields(new Weird('x')).errorClass).toBe('Object');
  });
  it('safeToken passes only short safe identifiers and never echoes anything else', () => {
    expect(safeToken('ui_1700000000000_ab12')).toBe('ui_1700000000000_ab12');
    for (const v of [EMAIL, HOOK, 'a b', 'x'.repeat(65), 5, {}, ['a']]) expect(safeToken(v as any)).toBe('INVALID');
    expect(safeToken(undefined, 'none')).toBe('none');
  });
});

describe('tenantRef: keyed, fixed-length, non-prefix, cross-tenant distinct', () => {
  it('is 12 lowercase hex characters, deterministic within a key, distinct across tenants (cross-tenant isolation), and "none" for absent input', () => {
    const a = tenantRef(TENANT), b = tenantRef('bbbbbbbb-1111-2222-3333-444444444444');
    expect(a).toMatch(/^[0-9a-f]{12}$/); expect(tenantRef(TENANT)).toBe(a); expect(a).not.toBe(b);
    expect([tenantRef(''), tenantRef(undefined), tenantRef(null), tenantRef(12 as any), tenantRef({} as any)]).toEqual(['none', 'none', 'none', 'none', 'none']);
  });
  it('is not a prefix of the tenant key, not the plain SHA-256 prefix (an outsider cannot recompute it), and contains no part of the tenant key', () => {
    const r = tenantRef(TENANT);
    expect(TENANT.startsWith(r)).toBe(false); expect(TENANT.replace(/-/g, '').includes(r)).toBe(false);
    expect(createHash('sha256').update(TENANT).digest('hex').slice(0, 12)).not.toBe(r);   // the former tenantKeyHash construction is not reproduced
    expect(TENANT.substring(0, 12)).not.toBe(r);                                            // the former mislabelled "hash" (a raw prefix) is not reproduced
  });
  it('depends on the configured key: a different FT_LOG_PSEUDONYM_KEY gives a different pseudonym, the same key the same one; a key shorter than 16 chars is ignored', async () => {
    const saved = process.env.FT_LOG_PSEUDONYM_KEY;
    try {
      process.env.FT_LOG_PSEUDONYM_KEY = 'k1-0123456789abcdef'; const k1 = tenantRef(TENANT), k1b = tenantRef(TENANT);
      process.env.FT_LOG_PSEUDONYM_KEY = 'k2-0123456789abcdef'; const k2 = tenantRef(TENANT);
      expect(k1).toBe(k1b); expect(k1).not.toBe(k2);
      process.env.FT_LOG_PSEUDONYM_KEY = 'short'; const s1 = tenantRef(TENANT); delete process.env.FT_LOG_PSEUDONYM_KEY; expect(tenantRef(TENANT)).toBe(s1);
    } finally { if (saved === undefined) delete process.env.FT_LOG_PSEUDONYM_KEY; else process.env.FT_LOG_PSEUDONYM_KEY = saved; }
  });
  it('a tenantRef passed through safeLog is logged; a raw tenant key under the same field is INVALID only if unsafe, and the raw key is never a field name', () => {
    const line = formatSafeLog('info', 'TEST_EVENT', { tenantRef: tenantRef(TENANT), tenantKey: TENANT });
    expect(line).toContain(tenantRef(TENANT)); expect(line).not.toContain(TENANT);
  });
});
