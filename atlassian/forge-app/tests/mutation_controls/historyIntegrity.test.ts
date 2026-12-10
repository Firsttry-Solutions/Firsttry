/** R76 mutation controls (survivors M93, M95): the pump step reports an anchoring refusal on its own (not only via the chain verification); the chain loader refuses a later record that supersedes nothing (and does not crash). */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { historyHeadKey, loadHistory, reconcileHistory } from '../../src/domain/enterprise/remediationHistory';
import type { LinkLedger } from '../../src/domain/enterprise/remediationDiscovery';
import { createGovernanceRecord, deriveRecordId } from '../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../src/domain/enterprise/decisions/payloads';
import { KEY_FAMILIES, recordKey } from '../../src/domain/enterprise/storageKeys';
import { canonicalJson, contentHashOf } from '../../src/domain/enterprise/canonical';
import { reconcileHistoryStep } from '../../src/infra/enterprise/historyPumpStep';
import { T0, ITEM_1 } from '../__mocks__/decisions-fixtures';
import { FINDING, memKv } from '../support/remediationHistoryRig.mts';

const link = (n: string) => ({ issueId: n, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null }) as never;

describe('pump step reports an anchoring refusal itself (M93)', () => {
  it('a stored ledger with no evidence reference is REFUSED by the anchoring; the step FAILS with that code although the chain itself is not damaged', async () => {
    const store = new InMemoryGovernanceStore(); const kv = memKv(); const clock = { nowMs: () => T0 + 1 };
    const id = `fsc_${'1'.padStart(32, '0')}`; const key = `${KEY_FAMILIES.REMEDIATION_LINK.prefix}${id}`;
    const l = { v: 1, reviewItemId: id, findingId: FINDING, projectId: '10001', links: [link('11')], observations: [], events: [] } as unknown as LinkLedger;   // evidenceRef deliberately absent
    await store.transact([{ key, expectVersion: null, value: canonicalJson(l) }]); kv.map.set(key, 1);
    await expect(reconcileHistoryStep({ kv, governance: store, clock })).rejects.toThrow(/HISTORY_RECONCILE_FAILED:HISTORY_EVIDENCE_REF_MISSING/);
  });
});

describe('chain loading (M95)', () => {
  it('a later record that supersedes NOTHING is a lineage error, reported as a code', async () => {
    const s = new InMemoryGovernanceStore();
    const ledger = { v: 1, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', links: [link('11')], observations: [], events: [] } as unknown as LinkLedger;
    await reconcileHistory(s, { subjectId: ITEM_1, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } }, ledger, T0);
    const l = await loadHistory(s, ITEM_1); if (l.status !== 'OK') throw new Error('fixture');
    const r1 = l.history.records[0]; const base = r1.payload as any;
    const r2 = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: 'orphan-test-2', createdAtUtc: '2030-01-01T00:00:01.000Z', actor: r1.actor, payload: { ...base, sequence: 2, issueId: '22', eventId: deriveRecordId('REMEDIATION', 'orphan-test-2') }, supersedes: null }, { payloadValidators: PAYLOAD_VALIDATORS });
    if (!r2.ok) throw new Error(r2.errors.join());
    await s.transact([{ key: recordKey('REMEDIATION', r2.value.recordId), expectVersion: null, value: canonicalJson(r2.value) }]);
    const hb = { schemaVersion: 1, subjectId: ITEM_1, segment: 1, prior: null, version: 9, lastAtUtc: '2030-01-01T00:00:01.000Z', entries: [r1, r2.value].map(r => ({ recordId: r.recordId, contentHash: r.contentHash })) };
    const c = (await s.get(historyHeadKey(ITEM_1)))!;
    await s.transact([{ key: historyHeadKey(ITEM_1), expectVersion: c.version, value: JSON.stringify({ ...hb, headHash: contentHashOf(hb) }) }]);
    expect(await loadHistory(s, ITEM_1)).toEqual({ status: 'INVALID', code: 'HISTORY_LINEAGE_INVALID' });
  });
});
