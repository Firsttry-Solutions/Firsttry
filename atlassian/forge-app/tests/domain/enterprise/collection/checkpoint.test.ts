import { describe, it, expect } from 'vitest';

import { closeUnfinished, initialCheckpoint, sealedKeys } from '../../../../src/domain/enterprise/collection/checkpoint';
describe('closeUnfinished (deadline reserve)', () => {
  it('turns pending and in-progress datasets into FAILED with the code, keeps sealed and not-attempted ones, advances the batch index by one and is never COMPLETE', () => {
    const cp0 = initialCheckpoint('a'.repeat(32), 'b'.repeat(64), { collect: ['accounts', 'projects', 'projectRoles'], notAttempted: [{ kind: 'permissionSchemes', reason: 'X' }] });
    if (cp0.ok === false) throw new Error('fixture ' + (cp0.errors ?? []).join());
    const c = closeUnfinished(cp0.value, 'DEADLINE_RESERVE'); if (c.ok === false) throw new Error(c.errors?.join());
    expect(c.value.batchIndex).toBe(cp0.value.batchIndex + 1);
    expect(['accounts', 'projects', 'projectRoles'].map((k) => c.value.datasets[k].status)).toEqual(['FAILED', 'FAILED', 'FAILED']);
    expect(c.value.datasets.projects.failureCode).toBe('DEADLINE_RESERVE'); expect(c.value.datasets.permissionSchemes.status).toBe('NOT_ATTEMPTED'); expect(sealedKeys(c.value)).toEqual([]);
  });
});
