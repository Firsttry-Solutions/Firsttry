/**
 * Drift-recommendation sub-step (R77 OPINTEL): scheduled/queued drift detection against STORED inventory snapshots, producing typed recommendations of the shared control engine.
 * Wired into runPumpMaintenance inside the E.evaluateExceptions step (same feature switch and system capability; there is NO second scheduler). READ-ONLY on Jira: no Jira call, no write port; it reads two stored inventory snapshots and writes recommendation records only.
 *
 *  - PAID tier, monitoring opt-in and the `exceptionEvaluation` switch gate it in pumpMaintenance.step (E.evaluateExceptions) (a lapse or no opt-in stops it before anything is read).
 *  - IDEMPOTENT and RESUMABLE: the unit of work is the newest PAIR of snapshots (by content hash). Proposal time is the newer snapshot's creation time, so a re-run after an interruption rebuilds the
 *    same bytes and the same ids; each record is create-only; the pair marker is written LAST, so a pair is either fully evaluated or retried.
 *  - BOUNDED: at most MAX_RECOMMENDATIONS records per pair; two snapshot reads plus two list pages when idle.
 *  - HONEST: a section that could not be compared yields no recommendation (reported in the step detail). Identification only; nothing here changes Jira and nothing counts as remediation.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import { SYSTEM_JOB_ACTOR } from '../../domain/enterprise/actorRef';
import { parseUtcIso } from '../../domain/enterprise/canonical';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { diffInventory } from '../../domain/enterprise/inventory/inventory';
import { recommendFromDrift } from '../../domain/enterprise/opintel/driftRecommendations';
import { INVENTORY_INDEX_ID, readSnapshot, type IndexEntry } from './inventoryStore';
import { markerKey, saveRecommendationVersion } from './opintelStore';
import { isAlreadyExists } from '../kvlock';

export type DriftStepBody = string | null | { readonly skip: string };
export interface DriftStepPorts { readonly kv: KvStore; readonly clock: Clock; readonly monitoringOptIn?: () => Promise<boolean> }
const validEntry = (e: unknown): e is IndexEntry => !!e && typeof e === 'object' && Number.isInteger((e as IndexEntry).seq) && /^pev_[0-9a-f]{32}$/.test((e as IndexEntry).recordId) && /^[0-9a-f]{64}$/.test((e as IndexEntry).contentHash) && typeof (e as IndexEntry).createdAtUtc === 'string';

export async function detectDriftRecommendationsStep(p: DriftStepPorts): Promise<DriftStepBody> {
  if (p.monitoringOptIn && (await p.monitoringOptIn()) !== true) return { skip: 'MONITORING_NOT_OPTED_IN' };
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${INVENTORY_INDEX_ID}:`;
  const keys: string[] = []; let cursor: string | null = null; let pages = 0;
  do { const pg = await p.kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; pages++; } while (cursor !== null && pages < 20);
  if (cursor !== null) return { skip: 'INDEX_TOO_LARGE' };
  if (keys.length < 2) return null;                                   // NOT_APPLICABLE: nothing to compare yet
  keys.sort();
  const toRaw = await p.kv.get(keys[keys.length - 1]), fromRaw = await p.kv.get(keys[keys.length - 2]);
  if (!validEntry(toRaw) || !validEntry(fromRaw)) return { skip: 'INDEX_ENTRY_INVALID' };
  const pair = `${fromRaw.contentHash.slice(0, 16)}:${toRaw.contentHash.slice(0, 16)}`;
  const seen = await p.kv.get(markerKey(pair));
  if (seen !== undefined && seen !== null) return { skip: 'PAIR_ALREADY_EVALUATED' };
  const [from, to] = [await readSnapshot(p.kv, fromRaw), await readSnapshot(p.kv, toRaw)];
  if (from === null || to === null) return { skip: 'SNAPSHOT_UNREADABLE' };
  const at = parseUtcIso(toRaw.createdAtUtc); if (at === null) return { skip: 'SNAPSHOT_TIME_INVALID' };
  const diff = diffInventory(from, to);
  const r = recommendFromDrift({ inventoryDiff: diff, accessDrift: null, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: new Date(at).toISOString() });
  let created = 0, existing = 0;
  for (const rec of r.recommendations) { const s = await saveRecommendationVersion(p.kv, rec); if (s.status === 'CREATED') created++; else if (s.status === 'EXISTS') existing++; else throw new Error(`OPINTEL_SAVE_REFUSED:${s.code}`); }
  const marker = { schema: 'ft.opintel.pair-marker@1', pair, status: r.status, created, existing, omitted: r.omitted, notCompared: r.notCompared.length, refused: r.refusedTotal };
  try { await p.kv.set(markerKey(pair), marker, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); }
  catch (e) { if (!isAlreadyExists(e)) throw e; }
  return `status=${r.status} created=${created} existing=${existing} omitted=${r.omitted} notCompared=${r.notCompared.length} refused=${r.refusedTotal}`;
}
