// Silent-failure P1 (R77): pack coverage wiring reports unreadable ledgers / chain / signing key with codes.
import { describe, it, expect } from 'vitest';
import { packHeadsReader, chainSegmentReader, createPackCoverageDeps, packCoverageDepsOutcome, createSigningKeyView, ADMIN_SCOPE_DECLARATION } from '../../src/infra/enterprise/packCoverageWiring';

const kvDown = { list: async () => { throw new Error('LIST_DOWN'); }, get: async () => { throw new Error('GET_DOWN'); } } as never;
const kvOk = { list: async () => ({ keys: [], nextCursor: null }), get: async () => undefined } as never;

describe('pack coverage wiring (SF-P1)', () => {
  it('heads reader names every ledger / counter it could not read, and omits the field when all is readable', async () => {
    const audit = { head: async () => { throw new Error('HEAD_DOWN'); }, headAsOf: async () => { throw new Error('HEAD_DOWN'); }, pendingCountOrNull: async () => { throw new Error('PENDING_DOWN'); } } as never;
    const r = await packHeadsReader({ kv: kvDown, audit })();
    expect(r.unknown).toEqual(['AUDIT_HEAD_UNREADABLE', 'AUDIT_PENDING_UNREADABLE', 'MIGRATION_PENDING_UNREADABLE']);
    expect(r.pending).toEqual({ auditPending: null, migrationPending: null });
    const ok = await packHeadsReader({ kv: kvOk, audit: { head: async () => ({ seq: 1, headHash: 'h', count: 1 }), pendingCountOrNull: async () => 0 } as never })();
    expect(ok.unknown).toBeUndefined(); expect(ok.pending).toEqual({ auditPending: 0, migrationPending: 0 });
  });
  it('chain segment reader reports CHAIN_SEGMENT_READ_FAILED instead of null when the chain cannot be read', async () => {
    const rd = chainSegmentReader({ chainEntries: async () => { throw new Error('CHAIN_DOWN'); }, nowMs: () => 1 } as never)!;
    expect(await rd({ chainIndex: 0, entryHash: 'x' })).toEqual({ unavailable: 'CHAIN_SEGMENT_READ_FAILED' });
    const empty = chainSegmentReader({ chainEntries: async () => [], nowMs: () => 1 } as never)!;
    expect(await empty({ chainIndex: 0, entryHash: 'x' })).toBeNull();
  });
  it('a signing key that cannot be read propagates from signingMaterial (the export declares SIGNING_KEY_READ_FAILED)', async () => {
    const secrets = { get: async () => { throw new Error('SECRET_DOWN'); }, createOnly: async () => { throw new Error('SECRET_DOWN'); } } as never;
    const deps = createPackCoverageDeps({ kv: kvOk, enabled: () => true, secrets, random: { bytes: (n: number) => new Uint8Array(n) }, signingEnvironment: () => 'staging', nowMs: () => 1 } as never, 'inst-0001', ADMIN_SCOPE_DECLARATION)!;
    await expect(deps.signingMaterial!()).rejects.toBeTruthy();
  });
  it('packCoverageDepsOutcome says why there are no deps', () => {
    expect(packCoverageDepsOutcome({ kv: kvOk, enabled: () => false, nowMs: () => 1 } as never, null, ADMIN_SCOPE_DECLARATION)).toEqual({ status: 'NO_INSTALLATION' });
    expect(packCoverageDepsOutcome({ kv: kvOk, enabled: () => false, nowMs: () => 1 } as never, 'inst-0001', ADMIN_SCOPE_DECLARATION).status).toBe('READY');
  });
  it('signing key view: a key store whose info() throws is KEY_UNREADABLE', async () => {
    const secrets = { get: async () => { throw new Error('SECRET_DOWN'); } } as never;
    const v = await createSigningKeyView({ kv: kvOk, enabled: () => true, secrets, random: { bytes: (n: number) => new Uint8Array(n) }, signingEnvironment: () => 'staging', nowMs: () => 1 } as never)();
    expect(v.state).toBe('KEY_UNREADABLE');
  });
});
