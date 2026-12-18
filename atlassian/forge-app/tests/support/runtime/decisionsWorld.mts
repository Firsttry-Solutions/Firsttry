/** Test world for Integration D: real registry + real Lane 5 central decision + Lane 3A campaign records + product snapshots. Synthetic actors and an in-test sealer only. */
import { createHmac, createHash } from 'node:crypto';
import { canonicalizeToJSON } from '../../../src/canonicalize';
import { newWorld as newCampaignWorld, seedCampaign, mkDescriptor, adminCtx, TEMPLATE, DAY } from '../../__mocks__/campaign-fixtures';
import { mkRef, testHmac, completeCoverage } from '../../__mocks__/enterprise-fixtures';
import { registerEnterpriseModules, type EnterpriseDeps } from '../../../src/resolvers/enterprise/registry';
import { createDecisionsModule, approvalSeparationCheck, type DecisionsDeps } from '../../../src/resolvers/enterprise/modules/decisions';
import { authorize as centralAuthorize } from '../../../src/domain/enterprise/assurance/authorize';
import { derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { InMemoryGovernanceStore, type GovernanceStore } from '../../../src/domain/enterprise/decisions';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import type { Capability, AuditEvent } from '../../../src/domain/enterprise/sharedContracts';

export const CLOUD = '11111111-2222-3333-4444-555555555555';
export const OTHER_CLOUD = '99999999-2222-3333-4444-555555555555';
export const T0 = Date.parse('2026-12-06T10:00:00.000Z');
export const BASE_MS = Date.parse('2026-12-01T10:00:00.000Z');
export const CAND_MS = Date.parse('2026-12-06T09:00:00.000Z');
export const baseKey = `ft:snapshot:governance:${BASE_MS}`;
export const candKey = (ms = CAND_MS) => `ft:snapshot:governance:${ms}`;
export { DAY };
const HMAC = testHmac();
export const actorOf = (name: string) => derivePseudonym(`SYN_${name}`, HMAC);
const cov = (over: Record<string, unknown> = {}) => ({ version: 1, overall: 'COMPLETE', accounts: { state: 'COMPLETE' }, projects: { state: 'COMPLETE', basis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID' }, projectSchemeMapping: { state: 'COMPLETE' }, projectRoles: { state: 'COMPLETE' }, permissionSchemes: { state: 'COMPLETE' }, ...over });
export const INV = [{ id: '10001', key: 'K10001' }, { id: '10002', key: 'K10002' }, { id: '10003', key: 'K10003' }];
/** The stored snapshot with a REAL canonical hash (the verification port refuses a snapshot whose content no longer hashes to the hash it records). */
const withRealHash = (s: Record<string, any>) => ({ ...s, canonicalHash: createHash('sha256').update(canonicalizeToJSON({ ...s, canonicalHash: '' })).digest('hex') });
export const snapshot = (hex: string, at: string, findings: Array<[string, string]>, over: Record<string, unknown> = {}) => withRealHash({
  fixtureId: hex, canonicalHash: '', projectInventory: INV, accessGrants: { status: 'EVALUATED', projects: INV.map((p) => ({ key: p.key })), findings: findings.map(([id, key]) => ({ id, severity: 'HIGH', appliesTo: [key] })) },
  collection: { collectedAtUtc: at, coverage: cov() }, ...over,
});
export const BOTH: Array<[string, string]> = [['PUBLIC_PROJECT_ACCESS', 'K10001'], ['ANY_LOGGED_IN_BROWSE', 'K10002']];

export function memKv(): KvStore & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return { map, get: async (k) => map.get(k), set: async (k, v) => { map.set(k, v); }, delete: async (k) => { map.delete(k); }, list: async (p, c, l) => { const ks = [...map.keys()].filter((k) => k.startsWith(p) && (c === null || k > c)).sort(); return { keys: ks.slice(0, l), nextCursor: ks.length > l ? ks[l - 1] : null }; } };
}

export interface Opts { store?: GovernanceStore; identity?: 'SYNTHETIC' | 'FLAG'; licensed?: boolean; clockBumpOnSeal?: number }
export async function newDecisionsWorld(o: Opts = {}) {
  const cw = newCampaignWorld();
  const kv = memKv();
  const store = o.store ?? new InMemoryGovernanceStore();
  const t = { now: T0, admin: 'GRANTED' as string, licensed: o.licensed ?? true, bump: o.clockBumpOnSeal ?? 0 };
  const clock = { nowMs: () => t.now };
  kv.map.set(baseKey, snapshot('a', '2026-12-01T10:00:00.000Z', BOTH));
  const ref = mkRef({ snapshotId: baseKey, contentHash: 'a'.repeat(64), collectedAtUtc: '2026-12-01T10:00:00.000Z' });
  const seeded = await seedCampaign(cw, { descriptor: mkDescriptor({ evidenceRef: ref }) });
  await cw.svc.transitionCampaign(adminCtx(), seeded.id, { toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-req-1', expectedVersion: 1 });
  const items: any[] = []; let cursor: string | null = null;
  for (let i = 0; i < 20; i++) { const p: any = await cw.svc.listItems(adminCtx(), seeded.id, { cursor, limit: 100 }); items.push(...p.data.items); if (!p.data.nextCursor) break; cursor = p.data.nextCursor; }
  const itemId = (type: string, proj?: string) => items.find((i) => i.itemType === type && (proj === undefined || i.projectId === proj)).itemId as string;
  const audits: AuditEvent[] = []; const triggers: string[] = [];
  const deps: DecisionsDeps = {
    kv, clock, governance: store, campaigns: cw.kv, attribution: () => cw.rig.writer,   // R77: the keyed attribution provider of the campaign world, as in production
   
    sealer: () => ({ seal: (m: string) => { if (t.bump) { t.now += t.bump; t.bump = 0; } return createHmac('sha256', 'in-test-seal-secret').update(m).digest('hex'); } }),
    license: { read: (r: any) => r?.context?.license, evidence: (r: any) => ({ raw: r?.context?.license, status: 'FRESH' as const, source: 'PLATFORM_CONTEXT' as const, observedAtMs: null, anomalies: [] }) },
    permissions: { administrator: () => t.admin as never },
    actors: { derive: () => { throw new Error('actors adapter must not be used in synthetic mode'); } },
    authorize: async (cap: Capability, request: any): Promise<any> => {
      const c = request?.context ?? {};
      const accountOk = typeof c.accountId === 'string' && c.accountId.startsWith('SYN_');
      return centralAuthorize(cap, {
        actor: accountOk ? derivePseudonym(c.accountId, HMAC) : null, installation: { contextInstallation: c.cloudId ?? null, resourceInstallation: null }, permissions: { administrator: () => t.admin as never },
        roleSlots: [], license: c.license, nowMs: clock.nowMs(), policy: { roleDelegationEnabled: false },
        separation: cap === 'APPROVE' ? (a) => approvalSeparationCheck(deps, request?.payload, a, undefined, request) : null,
      });
    },
  };
  const mod = createDecisionsModule({ identity: o.identity === 'FLAG' ? { mode: 'FLAG' } : { mode: 'SYNTHETIC', hmac: HMAC }, emitAudit: (e) => { audits.push(...e); }, onReevaluation: (tr) => { triggers.push(...tr); } });
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const defined = registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [mod], deps);
  let n = 0; const versions = new Map<string, number>();
  const ctxFor = (who: string, over: Record<string, unknown> = {}) => ({ accountId: `SYN_${who}`, cloudId: CLOUD, license: t.licensed ? { active: true } : { active: false }, ...over });
  /** Calls a resolver key as `who`; writes get an auto idempotency key and the tracked head version unless overridden. */
  const call = async (key: string, who: string, payload: Record<string, unknown>, o2: { context?: Record<string, unknown>; raw?: boolean } = {}) => {
    const idField = (payload.reviewItemId ?? payload.subjectId) as string | undefined;
    const isWrite = !o2.raw && /^ft_(record|create|renew|revoke|save|submit)/.test(key);
    const body = isWrite ? { expectedHeadVersion: idField ? versions.get(idField) ?? 0 : 0, idempotencyKey: `idem-${++n}-${key}`, ...payload } : payload;
    const r = await defs[key]({ payload: body, context: ctxFor(who, o2.context) });
    if (r?.ok && r.data?.headVersion !== undefined && idField) versions.set(idField, r.data.headVersion);
    return r;
  };
  const decide = (who: string, id: string, over: Record<string, unknown> = {}) => call('ft_recordDecision_v1', who, { reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: 'a'.repeat(64), proposedExpiresAtUtc: new Date(t.now + 60 * DAY).toISOString(), ...over });
  const approve = (who: string, decision: any, over: Record<string, unknown> = {}) => call('ft_recordApproval_v1', who, { subjectKind: 'ITEM', subjectId: decision.__id, targetRecordId: decision.data.primaryRecordId, targetContentHash: decision.data.primaryContentHash, outcome: 'APPROVED', ...over });
  return { cw, kv, store, t, deps, defs, defined, audits, triggers, seeded, itemId, items, call, decide, approve, versions, ctxFor, clock, HMAC };
}
export type DW = Awaited<ReturnType<typeof newDecisionsWorld>>;
export { completeCoverage, adminCtx, mkRef, TEMPLATE };
