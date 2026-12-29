/**
 * LMR-01 static log-hygiene RATCHET. Scans every shipped (non-test) TypeScript file under src/ with tools/log_hygiene_scan.mjs (AST based) for console.* calls that
 * pass a raw tenant / installation identifier (TENANT_RAW), a raw caught error / error message (ERROR_RAW) or a raw request / payload / context (REQUEST_RAW), and
 * for a "hash" that is really a prefix of a tenant identifier (HASH_MISLABEL). The committed baseline (tests/ci/log_hygiene_baseline_r77.json) is EMPTY: the count per
 * file and rule may never exceed it, and may never be below it either (a fix must lower the baseline in the same change). There is no suppression comment, ignore list or
 * blanket exemption: the only way to log such a value is to reduce it through tenantRef() / errorFields() (src/shared/safeLog.ts).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain ESM scanner shared with the CLI
import { scanSource, scanTree } from '../../tools/log_hygiene_scan.mjs';

const APP = join(__dirname, '../..');
const baseline = JSON.parse(readFileSync(join(__dirname, 'log_hygiene_baseline_r77.json'), 'utf8')) as { files: Record<string, Record<string, number>> };

describe('shipped sources: no raw tenant identifier, raw error or raw request in a console call (ratchet)', () => {
  const actual = scanTree(APP) as Record<string, Record<string, number>>;
  it('no file exceeds its baseline for any rule (new violations fail)', () => {
    const worse: string[] = [];
    for (const [f, rules] of Object.entries(actual)) for (const [r, n] of Object.entries(rules)) if (n > (baseline.files[f]?.[r] ?? 0)) worse.push(`${f} ${r}: ${n} > ${baseline.files[f]?.[r] ?? 0}`);
    expect(worse).toEqual([]);
  });
  it('no file is below its baseline (a fix lowers the baseline; the ratchet only moves down)', () => {
    const stale: string[] = [];
    for (const [f, rules] of Object.entries(baseline.files)) for (const [r, n] of Object.entries(rules)) if ((actual[f]?.[r] ?? 0) < n) stale.push(`${f} ${r}: baseline ${n} > actual ${actual[f]?.[r] ?? 0}`);
    expect(stale).toEqual([]);
  });
  it('the baseline is empty: every known finding of the logging review is fixed, none is exempted', () => { expect(baseline.files).toEqual({}); });
  it('the named production findings are absent: raw tenantKey in getStatusSnapshot, a tenantKey prefix labelled as a hash in ensureFirstSnapshot, admin-binding refs in ft_deleteSnapshots_v1', () => {
    for (const f of ['src/resolvers/getStatusSnapshot.ts', 'src/resolvers/ensureFirstSnapshot.ts', 'src/resolvers/ft_deleteSnapshots_v1.ts']) {
      const t = readFileSync(join(APP, f), 'utf8');
      expect(t, f).not.toMatch(/tenantKey\.(substring|slice|substr)\(/);
      expect(t, f).not.toMatch(/tokenRef|storedRef|storedFingerprintRef|bindHash\([^)]*\)\.slice/);
    }
    expect(readFileSync(join(APP, 'src/resolvers/getStatusSnapshot.ts'), 'utf8')).not.toMatch(/for \$\{tenantKey\}|created on-load snapshot for/);
  });
  it('there is no suppression mechanism: the scanner and this test honour no ignore comment or allowlist', () => {
    const scanner = readFileSync(join(APP, 'tools/log_hygiene_scan.mjs'), 'utf8');
    expect(scanner).not.toMatch(/eslint-disable|log-hygiene-ignore|@ts-ignore|allowlist|ALLOWLIST/);
    const seeded = scanSource("// log-hygiene-ignore\n// eslint-disable-next-line\nconsole.log(`x ${tenantKey}`); /* ignore */", 'x.ts');
    expect(seeded.TENANT_RAW).toBe(1);
  });
});

describe('scanner negative controls (it really detects what it claims to)', () => {
  const s = (code: string) => scanSource(code, 'x.ts') as Record<string, number>;
  it('flags raw tenant identifiers in template literals, arguments, object values and property reads', () => {
    expect(s('console.log(`a ${tenantKey}`)').TENANT_RAW).toBe(1);
    expect(s('console.error("x", cloudId)').TENANT_RAW).toBe(1);
    expect(s('console.info({ id: params.tenantKey })').TENANT_RAW).toBe(1);
    expect(s('console.warn(JSON.stringify({ a: this.tenantId }))').TENANT_RAW).toBe(1);
    expect(s('console.log(installationId)').TENANT_RAW).toBe(1);
    expect(s('console.log(tenantKey.substring(0,12))').TENANT_RAW).toBe(1);
  });
  it('flags raw errors, their message/stack and derived message strings', () => {
    for (const c of ['console.error("x", err)', 'console.error("x", error)', 'console.error(`x ${e}`)', 'console.error(String(err))', 'console.error(err.message)', 'console.error(err.stack)', 'console.error({ error: error })', 'console.error(`x ${errorMsg}`)', 'console.log(JSON.stringify({ e: err }))', 'console.error("x", (e as any)?.message)'])
      expect(s(c).ERROR_RAW, c).toBe(1);
  });
  it('flags raw requests / payloads / contexts', () => {
    for (const c of ['console.log(JSON.stringify(req))', 'console.log(payload)', 'console.log("x", context)', 'console.log(event)']) expect(s(c).REQUEST_RAW, c).toBe(1);
  });
  it('flags a "hash" that is a prefix of a tenant identifier', () => {
    expect(s('const tenantKeyHash = tenantKey.substring(0, 12);').HASH_MISLABEL).toBe(1);
    expect(s('const o = { tenantKeyHash: cloudId.slice(0, 8) };').HASH_MISLABEL).toBe(1);
  });
  it('does not flag the sanctioned reductions or harmless uses', () => {
    for (const c of ['console.log(`a ${tenantRef(tenantKey)}`)', 'console.error("x", errorFields(err))', 'console.error(`x ${errorFields(e).errorClass}`)', 'console.log({ tenantRef: tenantRef(cloudId) })', 'console.log("Invalid cloudId, skipping")',
      'console.log(err instanceof Error ? "E" : "N")', 'console.log(err.name, err.code)', 'console.log(e.eventId)', 'console.log(request?.action)', 'console.debug(m, redactHttpObject(context))'])
      expect(Object.values(s(c)).reduce((a, b) => a + b, 0), c).toBe(0);
  });
  it('RESPONSE_RAW: a whole reply, envelope, snapshot or result in a log call is found, also when it was turned into text in a variable first, and sanitised or fixed-field calls are not', () => {
    const bad = [
      "const wireJson = JSON.stringify(safe); console.log(JSON.stringify({ ok: 1, json: wireJson }));",
      "const t = JSON.stringify(compute()); console.log({ x: t });",
      "const t = JSON.stringify(compute()); console.log(`got ${t}`);",
      "console.log(JSON.stringify(envelope));",
      "console.warn('r', response);",
      "console.error({ snapshot });",
      "console.log(JSON.stringify({ a: 1, ...result }));",
    ];
    for (const c of bad) expect(scanSource(c).RESPONSE_RAW, c).toBeGreaterThan(0);
    const ok = [
      "console.log(JSON.stringify({ ok: safe.ok, keys: Object.keys(safe), hasData: !!safe.data }));",
      "const j = JSON.stringify({ a: 1 }); console.log(j);",
      "console.log('x', errorFields(e));",
      "console.log({ isObject: raw && typeof raw === 'object' });",
    ];
    for (const c of ok) expect(scanSource(c).RESPONSE_RAW, c).toBe(0);
  });
});
