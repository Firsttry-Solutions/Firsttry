// Silent-failure P1 (R77): dedicated tests for attribution migration key reads, history verification, writer wiring and the receipt signer.
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { loadHistory, verifyAttributionBound, type BoundAttributionPort } from '../../src/domain/enterprise/remediationHistory';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { runAttributionMigration, type MigrationPorts } from '../../src/infra/enterprise/attributionMigrationService';
import { attributionWriterOutcome } from '../../src/infra/enterprise/deps';
import { receiptSignerOutcome } from '../../src/infra/enterprise/identityWiring';
import { ACTOR_A, ACTOR_B, ITEM_1 } from '../__mocks__/decisions-fixtures';
import { attributionRig, memSecrets, seqRandomFactory } from '../support/attributionRig.mts';
import { attestorOver, rig, scopeId } from '../support/remediationHistoryRig.mts';

const SUBJ = scopeId('res');
async function world() {
  const ar = attributionRig(); const kv = ar.kv;
  const r = rig({ scopeOf: () => 'res', attest: attestorOver(kv) });
  expect((await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' })).status).toBe('OK');
  const ports = (o: Partial<MigrationPorts> = {}): MigrationPorts => ({ store: r.store as InMemoryGovernanceStore, kv, links: createActorLinkStore(kv), slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
  const hist = async () => { const l = await loadHistory(r.store, SUBJ); if (l.status !== 'OK') throw new Error(l.code); return l.history.records; };
  const bound = (keyFor: BoundAttributionPort['keyFor']): BoundAttributionPort => ({ scopeDigest: ar.scopeDigest, getBound: async (id) => { const v = await ar.links.get(id, 'hist'); return v === 'UNREADABLE' ? { malformed: true } : v; }, keyFor });
  return { ar, kv, ports, hist, bound };
}

describe('attribution migration: unreadable binding key (SF-P1)', () => {
  it('a sealed bound cell whose key cannot be READ is SKIP BINDING_KEY_UNAVAILABLE (not BOUND_LINK_INVALID), and the v1 link is kept', async () => {
    const w = await world();
    const killed = await runAttributionMigration(w.ports({ afterStep: ((s: string) => { if (s === 'BOUND_SEALED') throw new Error('KILL'); }) as never }));
    expect(killed.skipped).toEqual({ STEP_FAILED: 1 });   // sealed bound cell present, v1 link not yet disposed
    const keys = { ...w.ar.keys, get: async () => { throw new Error('KEY_STORE_DOWN'); } } as never;
    const rep = await runAttributionMigration(w.ports({ keys }));
    expect(rep.skipped).toEqual({ BINDING_KEY_UNAVAILABLE: 1 }); expect(rep.status).toBe('MIGRATION_PENDING');
    const [r0] = await w.hist(); expect(await createActorLinkStore(w.kv).get(r0.recordId)).not.toBeNull();   // the v1 link is not disposed on an unverifiable key
    expect((await runAttributionMigration(w.ports())).status).toBe('COMPLETE');   // with the key readable it converges
  });
});

describe('history.verifyAttributionBound: key store error (SF-P1)', () => {
  it('a throwing key store reads as ATTRIBUTION_UNVERIFIED, never ATTRIBUTED and never an exception', async () => {
    const w = await world(); expect((await runAttributionMigration(w.ports())).status).toBe('COMPLETE');
    const [r0] = await w.hist(); const v1 = await createActorLinkStore(w.kv).get(r0.recordId);
    expect(await verifyAttributionBound(r0, v1, w.bound(async () => { throw new Error('KEY_STORE_DOWN'); }))).toBe('ATTRIBUTION_UNVERIFIED');
    expect(await verifyAttributionBound(r0, v1, w.bound((a) => w.ar.keys.get(a)))).toBe('ATTRIBUTED');
  });
});

describe('deps.attributionWriterOutcome (SF-P1)', () => {
  it('a wiring failure is FAILED with a code; a working wiring is READY', () => {
    const secrets = memSecrets(); const kvStore = attributionRig().kv;
    const ok = attributionWriterOutcome({ kvStore, attributionSecrets: secrets, random: seqRandomFactory() } as never, 'inst-test-one');
    expect(ok.status).toBe('READY');
    const bad = attributionWriterOutcome({ get kvStore(): never { throw Object.assign(new Error('KV_WIRING_DOWN'), { code: 'KV_WIRING_DOWN' }); }, attributionSecrets: secrets, random: seqRandomFactory() } as never, 'inst-test-one');
    expect(bad.status).toBe('FAILED'); expect((bad as { code: string }).code).toBeTruthy();
  });
});

describe('identityWiring receipt signer outcome (SF-P1)', () => {
  it('NO_KEY, FAILED (with a code) and READY are distinct', async () => {
    expect(await receiptSignerOutcome({ prepare: async () => undefined, load: async () => null }, 'scope')).toEqual({ status: 'NO_KEY' });
    const failed = await receiptSignerOutcome({ prepare: async () => { throw new Error('SECRET_STORE_DOWN'); }, load: async () => null }, 'scope');
    expect(failed.status).toBe('FAILED'); expect((failed as { code: string }).code).toBeTruthy();
    const ready = await receiptSignerOutcome({ prepare: async () => undefined, load: async () => ({ seedHex: 'a'.repeat(64), generation: 1 }) }, 'scope');
    expect(ready.status).toBe('READY');
  });
});
