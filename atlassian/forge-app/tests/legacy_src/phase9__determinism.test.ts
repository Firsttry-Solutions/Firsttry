// PHASE-9 determinism proof for the metrics run canonical form (src/phase8/metrics_model.ts: canonicalMetricsRunJson). Rewritten: the earlier file built runs in a shape the model no longer has
// (id / metric_records / data_quality), so every test failed on the first call, and its last "BLOCKING" test only counted a list of names in the test itself, which proved nothing.
// Here every case uses the real MetricsRun shape and real functions; a fixed expected hash catches any change of the canonical form.
import { describe, test, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalMetricsRunJson, createAvailableMetric, createNotAvailableMetric, MetricKey, ConfidenceLabel, NotAvailableReason, type MetricsRun } from '../../src/phase8/metrics_model';

const hashOf = (r: Omit<MetricsRun, 'canonical_hash'>) => createHash('sha256').update(canonicalMetricsRunJson(r), 'utf8').digest('hex');
const m1 = () => createAvailableMetric(MetricKey.M1_UNUSED_REQUIRED_FIELDS, 'Unused required fields', 5, 10, 0.9, ConfidenceLabel.HIGH, 95, ['usage_logs', 'fields'], ['B disclosure', 'A disclosure']);
const m2 = () => createAvailableMetric(MetricKey.M2_INCONSISTENT_FIELD_USAGE, 'Inconsistent field usage', 3, 8, 0.85, ConfidenceLabel.MEDIUM, 85, ['b', 'a'], []);
const m3na = () => createNotAvailableMetric(MetricKey.M3_AUTOMATION_EXECUTION_GAP, 'Automation execution gap', NotAvailableReason.MISSING_EXECUTION_LOGS, ['execution_logs'], ['No execution logs']);
const run = (over: Partial<MetricsRun> = {}): Omit<MetricsRun, 'canonical_hash'> => ({
  tenant_id: 'tenant-001', cloud_id: 'cloud-aaa', metrics_run_id: 'run-123', time_window: { from: '2025-12-20T00:00:00Z', to: '2025-12-20T23:59:59Z' }, computed_at: '2025-12-20T10:30:45.123Z',
  status: 'success', completeness_percentage: 95, missing_inputs: [], schema_version: '8.0', metrics: [m1()], hash_algorithm: 'sha256', ...over,
});

describe('metrics run canonical form (determinism)', () => {
  test('TC-9.1 same input gives the same canonical text and a 64-hex SHA-256, every time', () => {
    const r = run(); const h = [hashOf(r), hashOf(r), hashOf(run())];
    expect(new Set(h).size).toBe(1); expect(h[0]).toMatch(/^[a-f0-9]{64}$/);
  });
  test('TC-9.2 every field that belongs to the run changes the hash', () => {
    const base = hashOf(run());
    const variants: Array<Partial<MetricsRun>> = [
      { tenant_id: 't2' }, { cloud_id: 'c2' }, { metrics_run_id: 'r2' }, { time_window: { from: '2025-12-19T00:00:00Z', to: '2025-12-20T23:59:59Z' } }, { time_window: { from: '2025-12-20T00:00:00Z', to: '2025-12-21T23:59:59Z' } },
      { computed_at: '2025-12-20T10:30:46.123Z' }, { status: 'partial' }, { completeness_percentage: 94 }, { missing_inputs: ['usage_logs'] }, { schema_version: '8.1' }, { hash_algorithm: 'sha512' },
      { metrics: [createAvailableMetric(MetricKey.M1_UNUSED_REQUIRED_FIELDS, 'Unused required fields', 6, 10, 0.9, ConfidenceLabel.HIGH, 95, ['usage_logs', 'fields'], ['B disclosure', 'A disclosure'])] },
      { metrics: [m1(), m2()] },
    ];
    const hashes = variants.map((v) => hashOf(run(v))); expect(hashes.every((h) => h !== base)).toBe(true); expect(new Set(hashes).size).toBe(hashes.length);
  });
  test('TC-9.3 order of metrics, missing inputs, dependencies and disclosures does not change the hash', () => {
    expect(hashOf(run({ metrics: [m1(), m2(), m3na()] }))).toBe(hashOf(run({ metrics: [m3na(), m2(), m1()] })));
    expect(hashOf(run({ missing_inputs: ['a', 'b'] }))).toBe(hashOf(run({ missing_inputs: ['b', 'a'] })));
    const flipped = m1(); flipped.dependencies.reverse(); flipped.disclosures.reverse(); expect(hashOf(run({ metrics: [flipped] }))).toBe(hashOf(run()));
  });
  test('TC-9.3b the caller\'s run is not reordered by hashing it (the function used to sort the caller\'s arrays in place)', () => {
    const r = run({ metrics: [m3na(), m2(), m1()], missing_inputs: ['z', 'a'] }); const before = JSON.stringify(r);
    canonicalMetricsRunJson(r); expect(JSON.stringify(r)).toBe(before);
  });
  test('TC-9.4 the canonical text is compact JSON (no newline, no space after a colon or comma)', () => {
    const c = canonicalMetricsRunJson(run({ metrics: [m1(), m3na()] }));
    expect(c).not.toMatch(/\n/); expect(c).not.toMatch(/":\s/); expect(c).not.toMatch(/,\s"/);
  });
  test('TC-9.5 hash survives a JSON round trip of the run', () => {
    const r = run({ metrics: [m1(), m2(), m3na()], missing_inputs: ['execution_logs'] });
    expect(hashOf(JSON.parse(JSON.stringify(r)))).toBe(hashOf(r));
  });
  test('TC-9.6 a NOT_AVAILABLE metric keeps its reason in the canonical form and hashes deterministically', () => {
    const r = run({ metrics: [m3na(), m2()], missing_inputs: ['execution_logs'] });
    const c = canonicalMetricsRunJson(r); expect(c).toContain('"not_available_reason":"MISSING_EXECUTION_LOGS"'); expect(c).toContain('"value":null'); expect(hashOf(r)).toBe(hashOf(r));
    const other = m3na(); other.not_available_reason = NotAvailableReason.INSUFFICIENT_DATA; expect(hashOf(run({ metrics: [other, m2()], missing_inputs: ['execution_logs'] }))).not.toBe(hashOf(r));
  });
  test('TC-9.7 numbers are written as JSON numbers with their stored value (0.75 stays 0.75)', () => {
    const c = canonicalMetricsRunJson(run({ metrics: [createAvailableMetric(MetricKey.M1_UNUSED_REQUIRED_FIELDS, 't', 5, 10, 0.75, ConfidenceLabel.MEDIUM, 95, [], [])] }));
    expect(c).toMatch(/"confidence_score":0\.75[,}]/); expect(c).toMatch(/"value":0\.5[,}]/);
  });
  test('TC-9.8 timestamps are carried exactly as given (no timezone rewriting): a +HH:MM form stays visible instead of being silently converted', () => {
    const c = canonicalMetricsRunJson(run({ computed_at: '2025-12-20T10:30:45.123Z' })); expect(c).toContain('"computed_at":"2025-12-20T10:30:45.123Z"');
    expect(canonicalMetricsRunJson(run({ computed_at: '2025-12-20T11:30:45.123+01:00' }))).toContain('+01:00');
  });
  test('TC-9.9 the hash is the SHA-256 of the UTF-8 bytes of the canonical text (string and Buffer routes agree), including non-ASCII text', () => {
    const r = run({ metrics: [createAvailableMetric(MetricKey.M1_UNUSED_REQUIRED_FIELDS, 'Größe – ünïcode', 1, 2, 0.5, ConfidenceLabel.LOW, 50, ['d'], ['Ünï'])] });
    const c = canonicalMetricsRunJson(r); expect(createHash('sha256').update(c, 'utf8').digest('hex')).toBe(createHash('sha256').update(Buffer.from(c, 'utf8')).digest('hex'));
  });
  test('TC-9.10 canonicalising the parsed canonical text again gives the same text for the fields it carries', () => {
    const r = run({ metrics: [m1(), m2(), m3na()], missing_inputs: ['execution_logs'] });
    const c1 = canonicalMetricsRunJson(r); const parsed = JSON.parse(c1); expect(canonicalMetricsRunJson(parsed)).toBe(c1);
  });
  test('TC-9.11 fixed expected hash: any change to the canonical form (field set, order, formatting) fails here and must be a decision', () => {
    const r = run({ metrics: [m1(), m2(), m3na()], missing_inputs: ['execution_logs', 'usage_logs'] });
    expect(hashOf(r)).toBe(EXPECTED);
  });
});
const EXPECTED = 'ba51ddec2adcbc492594f27f37cfb6389ae3b106c5754d058dfb5d433586bd86';
