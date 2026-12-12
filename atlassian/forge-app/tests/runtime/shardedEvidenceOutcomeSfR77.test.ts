// Silent-failure P1 (R77): the sharded evidence document port names why no evidence document could be produced.
import { describe, it, expect } from 'vitest';
import { createShardedEvidenceDocumentPort } from '../../src/infra/enterprise/shardedEvidenceDocument';

describe('sharded evidence document outcome (SF-P1)', () => {
  it('reports a code instead of a bare null when the snapshot cannot be materialised', async () => {
    const kv = { list: async () => ({ keys: [], nextCursor: null }), get: async () => undefined, set: async () => undefined, delete: async () => undefined } as never;
    const port = createShardedEvidenceDocumentPort(kv);
    const o = await port.evidenceDocumentOutcome({ runId: 'job_aaaa0001' } as never, {} as never);
    expect(o.ok).toBe(false); expect('code' in o && o.code).toMatch(/^SNAPSHOT_|^EVIDENCE_DOCUMENT_BUILD_FAILED$/);
    expect(await port.evidenceDocument({ runId: 'job_aaaa0001' } as never, {} as never)).toBeNull();
  });
});
