/**
 * LMR-01: the legacy monitoring resolver is removed from the shipped runtime; the INVENTORY of the legacy configuration records is read-only, value-free,
 * never invoked by shipped code, and the records are covered by the EXISTING administrator-confirmed delete-all engine (single source of the key list).
 * Hostile cases: secret / personal data inside the stored legacy payload, storage failure, unparseable / oversized / wrong-typed records, legacy keys present,
 * cross-key isolation (only the two exact keys are ever read), no write or delete.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inventoryLegacyMonitoringConfig, LEGACY_MONITORING_EXACT_KEYS, LEGACY_MONITORING_FAMILIES, LEGACY_MONITORING_PROCEDURE } from '../../src/domain/enterprise/legacyMonitoringInventory';
import { DELETION_COVERAGE } from '../../src/domain/enterprise/storageKeys';
import { LEGACY_POINTER_KEYS } from '../../src/domain/enterprise/runKeys';
import { POINTER_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { STORAGE_REGISTRY } from '../../src/domain/enterprise/deletionCoverage';

const ROOT = join(__dirname, '../..');
const HOOK = 'https://hooks.slack.com/services/T000/B000/SECRETSECRET', GENERIC = 'https://hooks.example.com/in/SECRETTOKEN123';
const EMAIL = 'jane.doe@customer-corp.example', DOMAIN = 'customer-corp.example', ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const store = (init: Record<string, unknown>) => { const reads: string[] = []; return { reads, reader: { get: async (k: string) => { reads.push(k); return init[k]; } } }; };

describe('the legacy monitoring resolver is removed from the shipped runtime', () => {
  it('no resolver definition, no module, no UI page, no manifest or gadget reference', () => {
    expect(existsSync(join(ROOT, 'src/resolvers/phase2_config.ts'))).toBe(false);
    expect(existsSync(join(ROOT, 'src/ui/adminConfig.tsx'))).toBe(false);
    const src = readFileSync(join(ROOT, 'src/gadget-resolver.ts'), 'utf8');
    expect(src).not.toMatch(/resolver\.define\(\s*'(get|save)MonitoringConfig'/); expect(src).not.toContain('phase2_config');
    for (const m of ['manifest.yml', 'manifest.nonprod-licence.yml']) expect(readFileSync(join(ROOT, m), 'utf8')).not.toMatch(/MonitoringConfig|adminConfig|phase2_config/);
  });
  it('no shipped source writes the legacy keys: the only references are the inventory / deletion registries, the unmounted drift reader, and comments', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (['node_modules', 'dist', 'build', 'gadget-ui', '__tests__'].includes(n) ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []; });
    const hits = walk(join(ROOT, 'src')).filter((f) => /phase2\.config\./.test(readFileSync(f, 'utf8'))).map((f) => f.slice(ROOT.length + 1)).sort();
    expect(hits).toEqual(['src/continuous-drift/detector.ts', 'src/continuous-drift/scheduled.ts', 'src/domain/enterprise/legacyMonitoringInventory.ts']);
    for (const f of ['src/continuous-drift/detector.ts', 'src/continuous-drift/scheduled.ts']) expect(readFileSync(join(ROOT, f), 'utf8'), f).not.toMatch(/\.(set|put)\(\s*['"]phase2\.config/);   // read-only
    expect(readFileSync(join(ROOT, 'manifest.yml'), 'utf8')).not.toContain('continuous-drift');   // the drift module is not mounted
  });
});

describe('inventoryLegacyMonitoringConfig: read-only, value-free', () => {
  const populated = { 'phase2.config.webhooks': JSON.stringify({ allowedDomains: [DOMAIN, `owner.${DOMAIN}`], webhooks: { slackWebhookUrl: HOOK, genericWebhookUrl: GENERIC } }), 'phase2.config.allowedDomains': [DOMAIN, EMAIL, ACCOUNT] };
  it('reports presence, shape and counts for both keys and NEVER a stored value (webhook, domain, e-mail, account id)', async () => {
    const { reader, reads } = store(populated);
    const inv = await inventoryLegacyMonitoringConfig(reader);
    const text = JSON.stringify(inv);
    for (const bad of [HOOK, GENERIC, 'SECRETSECRET', 'SECRETTOKEN123', DOMAIN, EMAIL, ACCOUNT, 'hooks.slack.com']) expect(text, bad).not.toContain(bad);
    expect(inv).toMatchObject({ schema: 'ft.legacy-monitoring-inventory.v1', recordsFound: 2, unreadable: 0, writes: 0, valuesIncluded: false });
    expect(inv.rows.find((r) => r.key === 'phase2.config.webhooks')).toMatchObject({ present: true, readable: true, shape: 'WEBHOOK_CONFIG', domainCount: 2, hasSlackWebhook: true, hasGenericWebhook: true, action: 'ADMIN_CONFIRMED_DELETE_ALL_REQUIRED' });
    expect(inv.rows.find((r) => r.key === 'phase2.config.allowedDomains')).toMatchObject({ present: true, shape: 'DOMAIN_LIST', domainCount: 3, hasSlackWebhook: false });
    expect(reads.sort()).toEqual([...LEGACY_MONITORING_EXACT_KEYS].sort());   // cross-key / cross-tenant isolation: only the two exact keys are read, no listing, no prefix
  });
  it('legacy keys absent: recordsFound 0 and action NONE', async () => {
    const inv = await inventoryLegacyMonitoringConfig(store({}).reader);
    expect(inv.recordsFound).toBe(0); expect(inv.rows.every((r) => r.present === false && r.action === 'NONE' && r.readable)).toBe(true);
  });
  it('storage failure: the error message (carrying a secret / tenant / e-mail) is never reported; only a class name, and the row asks for a retry', async () => {
    class StorageDown extends Error {}
    const inv = await inventoryLegacyMonitoringConfig({ get: async () => { throw new StorageDown(`down for ${EMAIL} ${HOOK} tenant aaaaaaaa-1111-2222-3333-444444444444`); } });
    const text = JSON.stringify(inv);
    for (const bad of [EMAIL, HOOK, 'aaaaaaaa-1111', 'down for']) expect(text).not.toContain(bad);
    expect(inv.unreadable).toBe(2); expect(inv.rows.every((r) => r.action === 'RETRY_INVENTORY' && r.errorClass === 'StorageDown')).toBe(true);
    const hostile = await inventoryLegacyMonitoringConfig({ get: async () => { throw Object.assign(new Error('x'), { constructor: { name: EMAIL } }); } });
    expect(JSON.stringify(hostile)).not.toContain(EMAIL);
    const nonError = await inventoryLegacyMonitoringConfig({ get: async () => { throw HOOK; } });
    expect(JSON.stringify(nonError)).not.toContain('SECRETSECRET');
  });
  it('hostile stored shapes: unparseable JSON, wrong types, arrays of objects, a 5 MB record, null, numbers — never throws, never echoes', async () => {
    for (const v of ['{not json ' + HOOK, 42, true, { webhooks: 'x' }, { allowedDomains: 'x', webhooks: { slackWebhookUrl: 5 } }, [{ email: EMAIL }], 'x'.repeat(5_000_000), JSON.stringify({ webhooks: { slackWebhookUrl: '   ' } })]) {
      const inv = await inventoryLegacyMonitoringConfig(store({ 'phase2.config.webhooks': v }).reader);
      const text = JSON.stringify(inv);
      expect(text.length).toBeLessThan(2500); expect(text).not.toContain(HOOK); expect(text).not.toContain(EMAIL);
      expect(inv.rows[0].present).toBe(true);
    }
    expect((await inventoryLegacyMonitoringConfig(store({ 'phase2.config.webhooks': '{bad' }).reader)).rows[0].shape).toBe('UNPARSEABLE');
    expect((await inventoryLegacyMonitoringConfig(store({ 'phase2.config.webhooks': JSON.stringify({ webhooks: { slackWebhookUrl: '  ' } }) }).reader)).rows[0].hasSlackWebhook).toBe(false);
  });
  it('the reader interface has only get: the inventory cannot write or delete, and the procedure records that nothing was invoked against customer installations', async () => {
    const calls: string[] = []; const reader = new Proxy({ get: async () => undefined }, { get(t, p) { calls.push(String(p)); return (t as any)[p]; } });
    await inventoryLegacyMonitoringConfig(reader as any);
    expect([...new Set(calls)]).toEqual(['get']);
    expect(LEGACY_MONITORING_PROCEDURE.invokedAgainstCustomerInstallations).toBe(false); expect(LEGACY_MONITORING_PROCEDURE.steps.length).toBeGreaterThanOrEqual(5);
  });
  it('the inventory is not called by any shipped handler (no import from src outside the registries)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (['node_modules', 'dist', 'build'].includes(n) ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) ? [p] : []; });
    const users = walk(join(ROOT, 'src')).filter((f) => /inventoryLegacyMonitoringConfig/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(ROOT.length + 1));
    expect(users).toEqual(['src/domain/enterprise/legacyMonitoringInventory.ts']);
  });
});

describe('reuse of the existing delete-all engine (no duplicate key list)', () => {
  it('every inventoried key is in the engine POINTER_KEYS, LEGACY_POINTER_KEYS, the deletion registry and the DELETION_COVERAGE table (all fed by the one constant)', () => {
    for (const k of LEGACY_MONITORING_EXACT_KEYS) {
      expect((POINTER_KEYS as readonly string[]).includes(k), `POINTER_KEYS ${k}`).toBe(true);
      expect((LEGACY_POINTER_KEYS as readonly string[]).includes(k), `LEGACY_POINTER_KEYS ${k}`).toBe(true);
      expect(DELETION_COVERAGE.some((r) => r.pattern === k && r.match === 'EXACT' && r.requirement === 'MUST_BE_DELETED_BY_DELETE_ALL' && r.wiredInDeletionTool), `DELETION_COVERAGE ${k}`).toBe(true);
    }
    expect(LEGACY_MONITORING_FAMILIES.map((f) => f.key).sort()).toEqual([...LEGACY_MONITORING_EXACT_KEYS].sort());
    for (const k of LEGACY_MONITORING_EXACT_KEYS) expect(STORAGE_REGISTRY.some((r) => r.pattern === k && r.disposition === 'DELETED_BY_COMPLETE_DELETION'), `STORAGE_REGISTRY ${k}`).toBe(true);
  });
});
