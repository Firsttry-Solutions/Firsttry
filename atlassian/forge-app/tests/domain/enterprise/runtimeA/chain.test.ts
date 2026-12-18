/** Integration A: G06 kind switch and the real-chain ChainPort over the harness FakeKvs; legacy chain fixture stays valid and byte-identical; anchor states (P07). */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));

import { createWorld, generateTenant } from '../../../support/scale/index.mts';
import { createChainPort, readRunAnchor } from '../../../../src/infra/enterprise/chainAdapter';
import { appendToChain, readChain, verifyChainLinks, CHAIN_RETENTION_MS } from '../../../../src/governance/hashChain';
import { chainHashOf, chainPayloadHash } from '../../../../src/domain/enterprise/governanceRecord';
import { runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { verifyRunAnchor } from '../../../../src/domain/enterprise/chainAnchor';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../../../../src/governance/snapshotSchema';

const FX = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const RUN = 'job_chain0001';
const HASH = 'a'.repeat(64);
const req = (runId = RUN, h = HASH) => ({ runId, payload: { kind: 'RUN_MANIFEST', runId, runManifestHash: h }, snapshotKey: runManifestKey(runId) });
const snapPayload = () => ({ users: [], roles: [], permissions: [], workflows: [], appInstalls: [], generatedUtc: '2026-12-05T18:20:00.000Z', schemaVersion: SNAPSHOT_SCHEMA_VERSION, ruleSetVersion: RULESET_VERSION, siteId: 's1' });

let w: any; let clock: { nowMs: () => number };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  w = createWorld({ tenant: generateTenant('small', { seed: 'rtA-chain' }), startMs: Date.parse('2026-12-05T18:30:00.000Z'), onTick: (ms) => vi.setSystemTime(ms), autoDrive: true });
  vi.setSystemTime(w.clock.now()); H.world = w; clock = { nowMs: () => w.clock.now() };
  for (const [k, v] of Object.entries(FX)) if (k.startsWith('ft:chain')) w.kvs.rawSet(k, v);
});

describe('legacy chain and the kind switch', () => {
  it('a legacy chain verifies; a run registration links to it and leaves the legacy entry byte-identical', async () => {
    const before = JSON.stringify(w.kvs.rawGet('ft:chain:v2:e:0000000000'));
    expect(verifyChainLinks((await readChain())!)).toMatchObject({ verified: true, length: 1 });
    const reg = await createChainPort({ clock }).register(req());
    expect(reg.chainIndex).toBe(1);
    expect(reg.previousHash).toBe(FX['ft:chain:v2:e:0000000000'].chainHash);
    expect(JSON.stringify(w.kvs.rawGet('ft:chain:v2:e:0000000000'))).toBe(before);
    expect(verifyChainLinks((await readChain())!)).toMatchObject({ verified: true, length: 2 });
    expect(reg.snapshotHash).toBe(chainPayloadHash(req().payload));
    expect(reg.chainHash).toBe(chainHashOf(reg.previousHash, req().payload));
    expect(w.kvs.rawGet('ft:chain:v2:e:0000000001').kind).toBe('RUN_MANIFEST');
  });
  it('registration is idempotent by (snapshotKey, payload hash): no second entry', async () => {
    const port = createChainPort({ clock });
    const a = await port.register(req()); const b = await port.register(req());
    expect(b).toEqual(a); expect(w.kvs.rawKeys('ft:chain:v2:e:')).toHaveLength(2);
    expect(await port.lookup(req())).toEqual(a);
    const c = await port.register(req(RUN, 'b'.repeat(64)));
    expect(c.chainIndex).toBe(2);
  });
  it('a snapshot entry appended after a run entry carries no kind field and the historical formula', async () => {
    await createChainPort({ clock }).register(req());
    const e = await appendToChain(snapPayload(), new Date(clock.nowMs()).toISOString(), { snapshotKey: 'ft:snapshot:governance:1' });
    expect('kind' in e).toBe(false);
    expect(e.chainHash).toBe(chainHashOf(e.previousHash, snapPayload()));
    expect(verifyChainLinks((await readChain())!).verified).toBe(true);
  });
  it('hostile: malformed payload, key mismatch, extra fields, unknown kind are refused and write nothing', async () => {
    const port = createChainPort({ clock });
    const n = w.kvs.rawKeys('ft:chain:v2:e:').length;
    await expect(port.register({ ...req(), snapshotKey: 'ft:gov:v1:rman:other00001' })).rejects.toThrow('CHAIN_REQUEST_INVALID');
    await expect(port.register({ ...req(), payload: { kind: 'RUN_MANIFEST', runId: RUN, runManifestHash: 'xyz' } })).rejects.toThrow();
    await expect(port.register({ ...req(), payload: { kind: 'RUN_MANIFEST', runId: RUN, runManifestHash: HASH, extra: 1 } })).rejects.toThrow();
    await expect(appendToChain(req().payload, 'x', { snapshotKey: 'k', kind: 'BOGUS' as never })).rejects.toThrow();
    expect(w.kvs.rawKeys('ft:chain:v2:e:')).toHaveLength(n);
  });
  it('an interrupted append (entry written, head not) is recovered by the next register without a second entry', async () => {
    const port = createChainPort({ clock });
    const head0 = w.kvs.rawGet('ft:chain:v2:head');
    w.faults.killAfterWrite(1);
    const r = await w.runAsync(() => port.register(req()));
    expect(r.status).toBe('KILLED_FAULT');
    expect(w.kvs.rawKeys('ft:chain:v2:e:')).toHaveLength(2);
    expect(w.kvs.rawGet('ft:chain:v2:head')).toEqual(head0);
    const reg = await port.register(req());
    expect(reg.chainIndex).toBe(1);
    expect(w.kvs.rawKeys('ft:chain:v2:e:')).toHaveLength(2);
    expect(w.kvs.rawGet('ft:chain:v2:head').lastIndex).toBe(1);
  });
});

describe('anchor states (P07)', () => {
  const day = 86_400_000;
  const base = (over: any = {}) => ({ runId: RUN, runManifestHash: HASH, recorded: null as any, committedAtUtc: '2026-12-05T18:30:00.000Z', liveEntries: [] as any[], liveLinks: null as boolean | null, nowMs: 0, chainRetentionMs: CHAIN_RETENTION_MS, ...over });
  const rec = async () => createChainPort({ clock }).register(req());
  it('verified while the entry is live; expired after 90 days; tampering is never reported as expiry', async () => {
    const reg = await rec(); const live = [{ ...reg }];
    const t0 = Date.parse(reg.appendedUtc!);
    expect(verifyRunAnchor(base({ recorded: reg, liveEntries: live, liveLinks: true, nowMs: t0 + day })).state).toBe('ANCHOR_VERIFIED');
    expect(verifyRunAnchor(base({ recorded: reg, nowMs: t0 + 91 * day })).state).toBe('ANCHOR_EXPIRED');
    expect(verifyRunAnchor(base({ recorded: reg, nowMs: t0 + 10 * day })).state).toBe('ANCHOR_TAMPERED');
    expect(verifyRunAnchor(base({ recorded: reg, liveEntries: [{ ...reg, chainHash: 'c'.repeat(64) }], liveLinks: true, nowMs: t0 + day })).state).toBe('ANCHOR_TAMPERED');
    expect(verifyRunAnchor(base({ recorded: reg, liveEntries: live, liveLinks: false, nowMs: t0 + day })).state).toBe('ANCHOR_TAMPERED');
    expect(verifyRunAnchor(base({ recorded: { ...reg, snapshotHash: 'd'.repeat(64) }, nowMs: t0 + 91 * day })).state).toBe('ANCHOR_TAMPERED');
    expect(verifyRunAnchor(base({ recorded: null })).state).toBe('ANCHOR_NOT_RECORDED');
    expect(verifyRunAnchor(base({ recorded: reg, runManifestHash: null })).state).toBe('ANCHOR_UNVERIFIABLE');
  });
  it('without a recorded append time: bounded by the commit time, otherwise unverifiable', async () => {
    const reg = await rec(); const { appendedUtc, ...noTime } = reg; const t0 = Date.parse(appendedUtc!);
    expect(verifyRunAnchor(base({ recorded: noTime, nowMs: t0 + 95 * day })).state).toBe('ANCHOR_EXPIRED');
    expect(verifyRunAnchor(base({ recorded: noTime, nowMs: t0 + 30 * day })).state).toBe('ANCHOR_UNVERIFIABLE');
  });
  it('readRunAnchor with no job record reports not recorded', async () => {
    const kv = { get: async () => undefined } as any;
    expect((await readRunAnchor(RUN, kv, clock)).state).toBe('ANCHOR_NOT_RECORDED');
  });
});
