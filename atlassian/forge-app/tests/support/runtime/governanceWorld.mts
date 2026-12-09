/** Governance acceptance world helpers (R67): a legacy governance snapshot seeded into the harness KVS (the governance modules' evidence source, see acceptance 4 BLOCKED B1), and a campaign with a materialised finding item. */
import { createHash } from 'node:crypto';
import { makeAcceptance, type Acceptance } from './acceptanceWorld.mts';
import { legacySnapshot, TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { canonicalizeToJSON } from '../../../src/canonicalize';
import { createInMemoryConsentStore } from '../../../src/infra/enterprise/identityConsentStore';
import { CONSENT_TEXT_HASH, CONSENT_TEXT_VERSION } from '../../../src/domain/enterprise/identityConsent';

const DAY = 86_400_000;
export function seedSnapshot(a: Acceptance, snap: Record<string, any>, atMs: number): string {
  const id = `ft:snapshot:governance:${atMs}`;
  a.rt.world.kvs.rawSet(id, snap);
  const idx = (a.rt.world.kvs.rawGet('ft:snapshot:index:v1') as any) ?? { schemaVersion: 1, entries: [] };
  a.rt.world.kvs.rawSet('ft:snapshot:index:v1', { schemaVersion: 1, entries: [...idx.entries, { snapshotId: id, canonicalHash: snap.canonicalHash, findingKeysTruncated: false }] });
  a.rt.world.kvs.rawSet('ft:snapshot:latest:governance', { snapshotId: id, canonicalHash: snap.canonicalHash });
  return id;
}
/** The same snapshot without its finding: the condition is gone in a NEW collection. */
export function withoutFinding(snap: Record<string, any>, collectedAtUtc: string): Record<string, any> {
  const s = JSON.parse(JSON.stringify(snap)); s.accessGrants.findings = []; s.collection.collectedAtUtc = collectedAtUtc; s.canonicalHash = '';
  s.canonicalHash = createHash('sha256').update(canonicalizeToJSON({ ...s, canonicalHash: '' })).digest('hex'); return s;
}

export async function world(opts: { identity?: 'ON' | 'OFF'; consent?: boolean | 'ENABLED'; auditors?: 'ON' | 'OFF'; attributionSecrets?: boolean } = { identity: 'ON' }) {
  const a = makeAcceptance({ identity: opts.identity ?? 'ON', ...(opts.attributionSecrets ? { attributionSecrets: true } : {}), ...(opts.auditors ? { auditors: opts.auditors } : {}), ...(opts.consent === 'ENABLED' ? { consent: createInMemoryConsentStore({ v: 1, seq: 1, state: 'ENABLED', textVersion: CONSENT_TEXT_VERSION, textHash: CONSENT_TEXT_HASH, changedAtMs: 1, enabledAtMs: 1 }) } : opts.consent ? { consent: true } : {}) });
  const baseMs = a.rt.ports.clock.nowMs() - DAY;
  const base = legacySnapshot();
  seedSnapshot(a, base, baseMs);
  const versions = new Map<string, number>(); let n = 0;
  const who = (name: string) => ({ accountId: `SYN_${name}` });
  const gcall = async (key: string, name: string, payload: Record<string, unknown>) => {
    const idField = (payload.reviewItemId ?? payload.subjectId) as string | undefined;
    const isWrite = /^ft_(record|create|renew|revoke|save|submit)/.test(key);
    const body = isWrite ? { expectedHeadVersion: idField ? versions.get(idField) ?? 0 : 0, idempotencyKey: `idem-${++n}-${key}`, ...payload } : payload;
    const r = await a.call(key, body, who(name));
    if (r?.ok && r.data?.headVersion !== undefined && idField) versions.set(idField, r.data.headVersion);
    return r;
  };
  const t = await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin')); if (!t.ok) throw new Error('template ' + JSON.stringify(t));
  const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); if (!c.ok) throw new Error('campaign ' + JSON.stringify(c));
  const campaignId = c.data.result.campaignId as string;
  const act = await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin')); if (!act.ok) throw new Error('activate ' + JSON.stringify(act));
  const items = (await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[];
  const itemId = items.find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.projectId === '10001')?.itemId as string;
  return { a, base, baseMs, campaignId, items, itemId, gcall, who };
}

