/**
 * R16: pin the approved policy values to the committed baselines.
 *
 * Export schema 1.0 and 90-day snapshot retention are the owner-approved policies.
 * These checks read the source and the baselines as text so a constant cannot drift
 * (as happened in d1232b9d: 1.0 -> 2.0 and 90 -> 180) without a baseline change that
 * the owner has approved. Baselines are intentionally NOT edited by this test.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const baseline = (f: string) => JSON.parse(read(`audit/policy_baseline/${f}`));

describe('approved policy values match baselines', () => {
  it('EXPORT_SCHEMA_VERSION equals the export schema baseline (1.0)', () => {
    const m = read('src/phase9/export_truth.ts').match(
      /export const EXPORT_SCHEMA_VERSION\s*=\s*['"]([^'"]+)['"]/,
    );
    expect(m).not.toBeNull();
    expect(m![1]).toBe(baseline('export_schema.json').schema_version);
    expect(m![1]).toBe('1.0');
  });

  it('phase6 DEFAULT_RETENTION_POLICY.max_days equals the retention baseline (90)', () => {
    const block = read('src/phase6/constants.ts').match(
      /export const DEFAULT_RETENTION_POLICY\s*=\s*\{([^}]+)\}/s,
    );
    expect(block).not.toBeNull();
    const days = block![1].match(/max_days:\s*(\d+)/);
    expect(days).not.toBeNull();
    const ttl = baseline('retention_policy.json').ttl_days;
    expect(Number(days![1])).toBe(ttl.raw_shard_ttl_days);
    expect(Number(days![1])).toBe(90);
  });

  it('a tenant-stored policy still takes precedence over the default (backward compatibility)', () => {
    const src = read('src/phase6/snapshot_storage.ts');
    const getPolicy = src.slice(src.indexOf('async getPolicy()'));
    // stored policy is returned before the default is spread in
    expect(getPolicy.indexOf('JSON.parse(data as string)')).toBeGreaterThan(-1);
    expect(getPolicy.indexOf('JSON.parse(data as string)')).toBeLessThan(
      getPolicy.indexOf('...DEFAULT_RETENTION_POLICY'),
    );
  });
});
