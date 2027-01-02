// The rule for stored shapes: a later version that adds, removes or renames a field of the settings, control or job record RAISES that record's schema number (and brings its reader). The fields the three records really carry today are locked at the current number; a planted new field turns this red, and the lock cannot be rewritten while the number stays the same.
// Regenerate, only together with a raised number: UPDATE_STORED_FIELDS=1 npx vitest run tests/ci/stored_record_fields
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { CURRENT_STORED_VERSION } from '../../src/domain/enterprise/collection/storedVersion';
const LOCK = join(__dirname, 'stored_record_fields.lock.json');
const paths = (o: unknown, max: number, depth = 0, prefix = ''): string[] => (o && typeof o === 'object' && !Array.isArray(o) && depth < max ? Object.keys(o as object).sort().flatMap((k) => [`${prefix}${k}`, ...paths((o as Record<string, unknown>)[k], max, depth + 1, `${prefix}${k}.`)]) : []);
// (the job record's nested maps are keyed by dates and names: its top-level fields are its shape)
const real = async () => {
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'stored-fields', users: 40, projects: 8, hiddenFromApp: 1, schemes: 2, shortPageRate: 0 }) as never });
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }); await a.call('ft_startCollectionJob_v1', { clientRequestId: 'stored-fields-0001' });
  const m: Map<string, { json: string }> = a.rt.world.kvs.entities.get('ftjob'); const out: Record<string, string[]> = {};
  for (const [k, r] of m) { const row = JSON.parse(r.json); const kind = /ectl:flags$/.test(k) ? 'FLAGS' : /ectl:installation$/.test(k) ? 'CONTROL' : row.role === 'JOB' ? 'JOB' : null; if (kind && !out[kind]) out[kind] = paths(row.record, kind === 'JOB' ? 1 : 2); }
  return out;
};
describe('stored record fields are locked at the current schema number', () => {
  it('settings, control and job record carry exactly the locked fields', async () => {
    const now = { currentVersion: CURRENT_STORED_VERSION, records: await real() };
    if (process.env.UPDATE_STORED_FIELDS === '1') {
      const old = JSON.parse(readFileSync(LOCK, 'utf8'));
      if (old.currentVersion === now.currentVersion && JSON.stringify(old.records) !== JSON.stringify(now.records)) throw new Error('the lock cannot be rewritten while the schema number is unchanged: raise the number of the record that changed first');
      writeFileSync(LOCK, JSON.stringify(now, null, 1) + '\n');
    }
    const lock = JSON.parse(readFileSync(LOCK, 'utf8'));
    expect(lock.currentVersion, 'the lock is for the current number').toBe(CURRENT_STORED_VERSION);
    expect(now.records, 'a field was added, removed or renamed at schema number ' + CURRENT_STORED_VERSION + ': raise that record\'s number and add its reader').toEqual(lock.records);
  }, 120_000);
});
