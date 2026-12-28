/**
 * Storage key registry for future governance records: constants and pure builders only. Nothing here reads or writes storage.
 *
 *  - Every family lives under `ft:gov:v1:` (no tenant or installation id: storage is per installation already, X11). A prefix is never a prefix of another.
 *  - TTL class per family: RAW_90D (transient working data, same 90 days as raw evidence) or AUDIT_PERIOD_MAX_365D (durable governance records). Forge KVS TTL
 *    cannot exceed one year, so 400-day audit periods are NOT achievable by TTL (r64 traceability K10); the audit class here is the ceiling of 365 days and the
 *    configured period is a later policy decision that must stay <= this ceiling.
 *  - Value budget: 240 KiB per KVS value (valueBudget.ts). `planShards` is the sharding spec: deterministic, order-preserving, refuses an item that cannot fit.
 *  - DELETION_COVERAGE declares every prefix the "delete all stored evidence" tool MUST cover (P06/K25). The tool is not changed by this slice: the table says
 *    which rows are not wired yet, and a test keeps the table honest against the tool's source.
 *  - Idempotency needs no index family: the record id is derived from (kind, idempotency key), so the record key itself is the dedupe key and a create-only
 *    write collides on a duplicate.
 */
import { RECORD_ID_PREFIX, RECORD_KINDS, type RecordKind } from './governanceRecord';
import { LEGACY_PREFIXES, LEGACY_EXACT_KEYS } from './legacyStorageFamilies';
import { LEGACY_MONITORING_EXACT_KEYS } from './legacyMonitoringInventory';
export { KVS_VALUE_BUDGET_BYTES } from './valueBudget';
import { KVS_VALUE_BUDGET_BYTES } from './valueBudget';

import { evidenceRawTtl } from './evidenceTtl';
export const KEY_NAMESPACE = 'ft:gov:v1:';
export const KVS_KEY_MAX_LENGTH = 500;
export const MAX_KVS_TTL_DAYS = 365;
export const TTL_CLASSES = Object.freeze({
  RAW_90D: Object.freeze({ unit: 'DAYS' as const, value: 90 }),
  AUDIT_PERIOD_MAX_365D: Object.freeze({ unit: 'DAYS' as const, value: MAX_KVS_TTL_DAYS }),
  /** R76: the licence fallback cache. The adapter treats an entry as expired after 90 minutes (1 h TTL + 30 min stale window); the storage TTL only bounds how long a forgotten entry can stay. */
  SHORT_1D: Object.freeze({ unit: 'DAYS' as const, value: 1 }),
});
/** R66: control data that must NEVER expire silently (the kill-switch flags and the installation control record: an expiry would re-enable what an administrator switched off). Written without a TTL; removed only by delete-all / uninstall. */
export const NO_EXPIRY_CLASS = 'CONTROL_NO_EXPIRY' as const;
export type TtlClass = keyof typeof TTL_CLASSES | typeof NO_EXPIRY_CLASS;

export type KeyFamilyId = RecordKind | 'POLICY_VERSION' | 'EVIDENCE_REF' | 'LINEAGE_HEAD' | 'RUN_CHECKPOINT' | 'DATASET_CHUNK' | 'DATASET_MANIFEST' | 'RUN_MANIFEST' | 'JOB_STATE' | 'READ_BUDGET' | 'HISTORY_PAGE' | 'HISTORY_INDEX'
  | 'TEMPLATE' | 'ENTITLEMENT_OBSERVATION' | 'JOB_ENTITY' | 'CONTROL_RECORD' | 'ACTOR_LINK' | 'EXCEPTION_LEDGER' | 'ALERTING' | 'REMEDIATION_LINK' | 'CAMPAIGN_PRIORITY_INDEX' | 'LICENCE_CACHE' | 'ERASURE_JOB' | 'TRANSFORM_CERT' | 'AUDIT_EVENT' | 'AUDIT_RECORD' | 'EXTENDED_DATASET' | 'WRITE_CHANGE' | 'CONFIG_SNAPSHOT' | 'IMPORTED_SOURCE';
export interface KeyFamily { prefix: string; ttlClass: TtlClass; recordKind: RecordKind | null; description: string }

const rec = (seg: string, kind: RecordKind, description: string): KeyFamily => ({ prefix: `${KEY_NAMESPACE}${seg}:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: kind, description });
export const KEY_FAMILIES: Readonly<Record<KeyFamilyId, KeyFamily>> = Object.freeze({
  SCHEDULE_RUN: rec('run', 'SCHEDULE_RUN', 'Run ledger entries: one record per collection slot (started, finished, skipped, interrupted).'),
  POLICY_EVAL: rec('pev', 'POLICY_EVAL', 'Policy evaluations: result of one policy version against one assessment.'),
  CAMPAIGN: rec('cmp', 'CAMPAIGN', 'Access review campaigns: scope by project ID, period, cadence.'),
  REVIEW_ITEM: rec('rvw', 'REVIEW_ITEM', 'Review items inside a campaign, bound to a finding identity and an evidence reference.'),
  DECISION: rec('dec', 'DECISION', 'Review decisions (accept risk, plan remediation, false positive, defer), append-only.'),
  APPROVAL: rec('apr', 'APPROVAL', 'Approvals and sign-offs of a review item by a different actor, append-only.'),
  EXCEPTION: rec('exc', 'EXCEPTION', 'Accepted-risk exceptions with an expiry; renewal is a new record that supersedes.'),
  REMEDIATION: rec('rem', 'REMEDIATION', 'Remediation plan records (read-only against Jira): expected date, status, evidence link.'),
  VERIFICATION: rec('ver', 'VERIFICATION', 'Remediation verification outcomes bound to a sufficient evidence reference.'),
  POLICY_VERSION: { prefix: `${KEY_NAMESPACE}policy:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Immutable policy versions keyed by policy id and zero-padded version number.' },
  EVIDENCE_REF: { prefix: `${KEY_NAMESPACE}evref:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Evidence references (hash and coverage summary) that outlive the raw snapshot they cite.' },
  LINEAGE_HEAD: { prefix: `${KEY_NAMESPACE}head:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Head pointer of a supersession lineage (latest record id and hash) per kind and root record.' },
  DATASET_CHUNK: { prefix: `${KEY_NAMESPACE}chunk:`, ttlClass: 'RAW_90D', recordKind: null, description: 'Immutable evidence chunks of a sharded dataset (raw evidence class: expires with raw snapshots).' },
  DATASET_MANIFEST: { prefix: `${KEY_NAMESPACE}manifest:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Chunk manifests: complete ordered chunk inventory and dataset hash; the manifest write is the commit of a dataset and is always the last write.' },
  RUN_MANIFEST: { prefix: `${KEY_NAMESPACE}rman:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Run manifest: the inventory of dataset manifests of one publication job, written last of the data; the commit marker follows it.' },
  JOB_STATE: { prefix: `${KEY_NAMESPACE}job:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Collection job draft record naming the datasets a snapshot job must complete before it can be presented as evidence.' },
  HISTORY_PAGE: { prefix: `${KEY_NAMESPACE}hpage:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Immutable history page holding a bounded number of entries under the page byte budget.' },
  HISTORY_INDEX: { prefix: `${KEY_NAMESPACE}hindex:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Bounded index of history pages (page refs with hashes); full indexes roll over to a new history segment.' },
  READ_BUDGET: { prefix: `${KEY_NAMESPACE}rbud:`, ttlClass: 'SHORT_1D', recordKind: null, description: 'R77 round 6: installation-wide storage-read budget. One create-only claim key per (UTC minute, block of reads); every executor of the installation claims blocks here before it reads, so the sum over all executors in a minute never exceeds the per-minute budget. Holds no customer data.' },
  RUN_CHECKPOINT: { prefix: `${KEY_NAMESPACE}ckpt:`, ttlClass: 'RAW_90D', recordKind: null, description: 'Transient collection checkpoints for a chunked run; discarded with raw evidence retention.' },
  // ---- R66 additions (integration owner). The two entity families are LOGICAL keys: the Forge KvStore adapter routes `ejob:` / `ectl:` to the `ftjob` Custom Entity, so the
  // pure deletion planner, the retention sweep and the orphan analysis see them through the same port as every other family.
  TEMPLATE: { prefix: `${KEY_NAMESPACE}tpl:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'Immutable campaign template versions (a CAMPAIGN governance record with payloadType TEMPLATE), one create-only key per template version; installation-level configuration, not run-bound.' },
  ENTITLEMENT_OBSERVATION: { prefix: `${KEY_NAMESPACE}entl:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'RESERVED: the lapse memory of the licence adapter (first and last observed state and time; no identifier). Written only if the owner sets a grace period above zero; nothing writes it in this release. Declared so delete-all covers it from the first write.' },
  JOB_ENTITY: { prefix: `${KEY_NAMESPACE}ejob:`, ttlClass: 'RAW_90D', recordKind: null, description: 'Collection job record of the collection plane (state, sequence number, lease, counters, cursors; control data, never evidence), stored in the ftjob Custom Entity; the job id equals the run id.' },
  ACTOR_LINK: { prefix: `${KEY_NAMESPACE}actlink:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R68 (ID-1): erasable actor link {recordId, actorRef, nonce} of one governance record; personal data by design; erased by delete-all, TTL or explicit erasure.' },
  EXCEPTION_LEDGER: { prefix: `${KEY_NAMESPACE}exl:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R72 governance-by-exception ledger: sharded finding-ledger buckets, run manifests (commit points), latest-run outputs, human escalation records; every key is rewritten or superseded per run, so the TTL restarts on each commit.' },
  REMEDIATION_LINK: { prefix: `${KEY_NAMESPACE}rdl:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R72: remediation link ledger per review item (versioned compare-and-set): linked Jira issue ids, bounded status-category snapshots and resolution events. Ids and status snapshots only: never an issue key, summary or text; shown to a viewer only after a fresh viewer-authority read of the issue.' },
  ERASURE_JOB: { prefix: `${KEY_NAMESPACE}erj:`, ttlClass: 'RAW_90D', recordKind: null, description: 'R76 identity-erasure control cell (ONE key, compare-and-set): a pending confirmation (binding hash, expiry, target kind) and/or the open erasure job (phase, resume cursor, counters, lease, and the pseudonym being erased until the job is verified), plus the last completed job as a count-only tombstone. Overwritten without the pseudonym when the job finishes; deleted by delete-all; expires after 90 days if abandoned.' },
  TRANSFORM_CERT: { prefix: `${KEY_NAMESPACE}rdx:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R76F (ftrdx): signed (purpose redaction-v1) TRANSFORMATION CERTIFICATE per erased record lineage {transformedFrom hashes, new hashes, state PENDING|COMPLETE, disposition}. Holds hashes and codes only, never an identity. A PENDING certificate is MIGRATION_PENDING, never success; retained with the transformed records (365 days max).' },
  CAMPAIGN_PRIORITY_INDEX: { prefix: `${KEY_NAMESPACE}cpx:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R76: create-only priority index shards of a campaign (per 25 items: item id, finding id, project id, severity, exposure, reviewability) written when the items are materialised, so the remediation list can order a campaign without reading every item record. A cache of ordering facts with an integrity hash: no actor, no label, no issue content; an absent or mismatching shard falls back to the item records. R77: also holds the campaign contributor cells (ft:gov:v1:cpx:ctr:<campaign>:<ready|person-token>, create-only `{"v":1}`): the person token is an HMAC under the person\'s binding key (no pseudonym, no account id), so erasing the key leaves unlinkable cells; delete-all and the TTL remove them.' },
  LICENCE_CACHE: { prefix: `${KEY_NAMESPACE}lic:`, ttlClass: 'SHORT_1D', recordKind: null, description: 'R76: the Forge License API fallback cache (non-production wiring only; nothing is written while the adapter is off): fetchedAt, outcome and the four licence fields the entitlement engine reads (active, isEvaluation, trialEndDate, subscriptionEndDate). No identifier, entitlement number or edition. 1-day storage TTL; the adapter itself treats an entry older than 90 minutes as unusable.' },
  AUDIT_EVENT: { prefix: `${KEY_NAMESPACE}aud:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R76 persisted audit trail (ftgov entity, one per-installation hash chain): events `e:<seq>`, idempotency markers `o:<eventId>`, the chain head `h`, retention counters `r` (counts only), erasable attribution links `l:<eventId>` (personal data by design; tombstoned on erasure) and pending-audit intents `p:<eventId>`. The hashed event body never contains an actor. Bounded by TTL (365 d) and a hard record cap; trimmed by maintenance with a truthful truncation flag.' },
  AUDIT_RECORD: { prefix: `${KEY_NAMESPACE}arec:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R77 (flag ENTERPRISE_AUDIT_RECORD_SOURCE, default OFF, not written while off): Jira audit records read through GET /rest/api/3/auditing/record, minimised (day shards `d:<yyyy-mm-dd>` of {record id, time, category, event source, bounded summary, object type, author PSEUDONYM} and one watermark `w`). No account id, name, address, object name or changed value. TTL = the audit retention setting (<= 365 days).' },
  CONFIG_SNAPSHOT: { prefix: `${KEY_NAMESPACE}csnp:`, ttlClass: 'RAW_90D', recordKind: null, description: 'R77 verified configuration snapshots (collector flag ENTERPRISE_SNAPSHOT_COLLECTOR, default OFF; nothing is written while off or unwired): per snapshot one create-only header `<scope16>:<id>:h` (provenance, coverage, per-object descriptor digests, payload-manifest digest, signature), one create-only payload MANIFEST `<scope16>:<id>:m` (per-chunk byte length and sha256, dataset hash over the ordered chunk hashes, manifest digest sealed into the signed header) and create-only CHUNKS `<scope16>:<id>:c:<index>` (at most 192 KiB each, the authorised configuration DESCRIPTORS of every recorded object: ids and group/role/permission keys only, never person data), and one create-only listing entry `<scope16>:i:<id>` (id, time, digest, provenance label: no descriptor). Plus one create-only quota SLOT `<scope16>:q:<NN>` per stored or in-flight snapshot (snapshot id and start time only: an atomic reservation before any payload write, and the intent record from which orphaned payloads of an interrupted collection are reaped). Raw evidence class (90 days).' },
  IMPORTED_SOURCE: { prefix: `${KEY_NAMESPACE}isrc:`, ttlClass: 'RAW_90D', recordKind: null, description: 'R77 OPS-DEPLOY imported SOURCE snapshots (a sealed signed snapshot document of ANOTHER site, imported by an administrator under an owner-configured trust policy; default-deny, nothing is written while the import is not wired): per imported snapshot one create-only record `<source scope16>:<snapshot id>` (the signed header, the descriptors of its recorded objects, the verified provenance, import and expiry times) and one create-only revocation tombstone `<source scope16>:x:<snapshot id>` (blocks a replay of a revoked import). Configuration descriptors only (ids and group/role/permission keys), never person data. NOT the installation\'s own snapshots: never listed or read by the snapshot collector or the restore engine. Raw evidence class (90 days).' },
  EXTENDED_DATASET: { prefix: `${KEY_NAMESPACE}xds:`, ttlClass: 'RAW_90D', recordKind: null, description: 'R77 (flag ENTERPRISE_EXTENDED_DATASETS, default OFF, not written while off): one minimised result per extended inventory dataset (workflows, schemes, screens, contexts, notification schemes, licence counts, group member counts, audit-log counts): names, ids and counts only, never a person identifier. Raw class: expires with raw evidence.' },
  WRITE_CHANGE: { prefix: `${KEY_NAMESPACE}wchg:`, ttlClass: 'AUDIT_PERIOD_MAX_365D', recordKind: null, description: 'R77 WRITE C2 (flag ENTERPRISE_WRITE_RESTORE_FIELD, default OFF, nothing is written while off or while the adapter is not wired): the governed change records of a field restore (plan, approval, execution state, per-item outcome, rollback plan) as append-only version slots `<changeId>:s:<n>` (compare-and-set = create-only of the next slot), plus per-day item counters `day:<date>:s:<n>`. Field ids, bounded redacted field names, config association ids and per-installation actor PSEUDONYMS only. Audit-period class: governance evidence.', },
  ALERTING: { prefix: `${KEY_NAMESPACE}alr:`, ttlClass: 'RAW_90D', recordKind: null, description: 'LMR-03 alerting: in-product alert inbox `in:` (kind, severity, count, opaque ids only; no personal data), delivery outbox `out:` (7-day TTL), dead letters `dl:` (30-day TTL), non-secret destination settings and counters `cfg:` (destination kind and host only: the webhook URL is NEVER stored here, it lives in secret storage `ft:gov:v1:alsec:1`). Erased by delete-all.' },
  CONTROL_RECORD: { prefix: `${KEY_NAMESPACE}ectl:`, ttlClass: NO_EXPIRY_CLASS, recordKind: null, description: 'Installation control records in the ftjob Custom Entity: `installation` (active-job slots, execution lease, quota window) and `flags` (kill switches) and `roles` (R67: the delegated role-assignment ledger: opaque actor pseudonyms, slots, grant and expiry instants) and `identity` (R76 IDENT: the customer identity-persistence consent: state, consent text version and hash, instants; no identity) and `auditret` (R76 AUDIT3: the customer audit-trail retention settings: ttl days and event cap, counts only, no identity) and `auditors` (G20: the delegated auditor grant ledger: pseudonym, evidence classes, optional campaign ids, export flag, grant and expiry instants). Never expire: an expiry would silently re-enable what an administrator disabled; removed only by delete-all.' },
});

/** TTL of a family; throws for an unknown family and for a NO_EXPIRY family (use `ttlOrNull`). */
export const ttlFor = (id: KeyFamilyId): { unit: 'DAYS'; value: number } => {
  const f = KEY_FAMILIES[id];
  if (!f) throw new Error('KEY_FAMILY_UNKNOWN');
  if (id === 'DATASET_CHUNK' || id === 'RUN_CHECKPOINT') return evidenceRawTtl();   // R77: raw evidence follows the customer's retention setting (default 90); every other RAW_90D family (working data) stays 90
  if (f.ttlClass === NO_EXPIRY_CLASS) throw new Error('KEY_FAMILY_HAS_NO_TTL');
  return TTL_CLASSES[f.ttlClass];
};
/** TTL of a family, or null when the family never expires (control records). */
export const ttlOrNull = (id: KeyFamilyId): { unit: 'DAYS'; value: number } | null => (KEY_FAMILIES[id]?.ttlClass === NO_EXPIRY_CLASS ? null : ttlFor(id));

const PART_RE = /^[A-Za-z0-9._-]{1,128}$/;
const part = (v: unknown): string => { if (typeof v !== 'string' || !PART_RE.test(v)) throw new Error('KEY_PART_INVALID'); return v; };
/** A snapshot id is exactly `snap_<8..64 hex>`: a bare id such as `i` or `q` would alias the listing (`<scope>:i:`) or quota (`<scope>:q:`) key space of the same scope (a discard or purge by prefix would then delete every listing entry or every quota slot). */
const snapId = (v: unknown): string => { if (typeof v !== 'string' || !/^snap_[0-9a-f]{8,64}$/.test(v)) throw new Error('KEY_PART_INVALID'); return v; };
const finish = (key: string): string => { if (key.length > KVS_KEY_MAX_LENGTH || !/^[A-Za-z0-9:._-]+$/.test(key)) throw new Error('KEY_INVALID'); return key; };
const pad = (n: unknown): string => { if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 9_999_999_999) throw new Error('KEY_PART_INVALID'); return String(n).padStart(10, '0'); };
const idx = (n: unknown): number => { if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 9_999_999_999) throw new Error('KEY_PART_INVALID'); return n as number; };
const familyOfKind = (kind: RecordKind): KeyFamilyId => { if (!RECORD_KINDS.includes(kind)) throw new Error('KEY_KIND_UNKNOWN'); return kind; };

/** Key of a governance record. The record id must carry the prefix of the kind (a decision id cannot be stored under the approval family). */
export function recordKey(kind: RecordKind, recordId: string): string {
  const id = part(recordId);
  if (!id.startsWith(`${RECORD_ID_PREFIX[familyOfKind(kind)]}_`)) throw new Error('KEY_RECORD_ID_KIND_MISMATCH');
  return finish(`${KEY_FAMILIES[kind].prefix}${id}`);
}
/** The single erasure control cell (confirmation, open job, last tombstone). */
/** LMR-03 alerting keys (family ALERTING). */
export const alertInboxPrefix = (): string => `${KEY_FAMILIES.ALERTING.prefix}in:`;
export const alertInboxKey = (occurredAtUtc: string, alertId: string): string => finish(`${alertInboxPrefix()}${String(Date.parse(occurredAtUtc)).padStart(14, '0')}-${part(alertId)}`);
export const alertOutboxPrefix = (): string => `${KEY_FAMILIES.ALERTING.prefix}out:`;
export const alertOutboxKey = (alertId: string): string => finish(`${alertOutboxPrefix()}${part(alertId)}`);
export const alertDeadPrefix = (): string => `${KEY_FAMILIES.ALERTING.prefix}dl:`;
export const alertDeadKey = (alertId: string): string => finish(`${alertDeadPrefix()}${part(alertId)}`);
export const alertConfigKey = (): string => finish(`${KEY_FAMILIES.ALERTING.prefix}cfg:current`);
export const alertStatsKey = (): string => finish(`${KEY_FAMILIES.ALERTING.prefix}cfg:stats`);
export const alertGroupPrefix = (): string => `${KEY_FAMILIES.ALERTING.prefix}grp:`;
export const alertGroupKey = (groupId: string): string => finish(`${alertGroupPrefix()}${part(groupId)}`);
export const alertRateKey = (hourBucket: number): string => finish(`${KEY_FAMILIES.ALERTING.prefix}cfg:rate:${idx(hourBucket)}`);

export const erasureJobKey = (): string => finish(`${KEY_FAMILIES.ERASURE_JOB.prefix}current`);
/** The single licence-cache key of an installation (family LICENCE_CACHE). */
/** R77 audit-record source: the coverage watermark and one shard per UTC day. */
export const auditRecordWatermarkKey = (): string => finish(`${KEY_FAMILIES.AUDIT_RECORD.prefix}w`);
export const auditRecordDayKey = (day: string): string => { if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.AUDIT_RECORD.prefix}d:${day}`); };
export const configSnapshotHeaderKey = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:${snapId(snapshotId)}:h`); };
/** R77 chunked payload store: one create-only manifest `<scope16>:<id>:m` and numbered create-only chunks `<scope16>:<id>:c:<index 10 digits>` per snapshot (the payload of every recorded object, packed with the shared chunk format). */
export const configSnapshotManifestKey = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:${snapId(snapshotId)}:m`); };
export const configSnapshotChunkKey = (scope16: string, snapshotId: string, index: number): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:${snapId(snapshotId)}:c:${String(idx(index)).padStart(10, '0')}`); };
/** Every key of ONE snapshot (header, manifest, chunks, legacy payloads) starts with this prefix: used by retention purge. */
export const configSnapshotKeyPrefix = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return `${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:${snapId(snapshotId)}:`; };
export const configSnapshotIndexKey = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:i:${snapId(snapshotId)}`); };
/** R77 scheduled backup (same CONFIG_SNAPSHOT family, same retention, erasure and tenant scope): `<scope16>:sched:<part>` where part is auth | state | lease | p<period>. NOT a snapshot id, so listing, quota and purge never read it. */
export const configSnapshotScheduleKey = (scope16: string, part: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16) || !/^(auth|state|lease|p[0-9]{1,9})$/.test(part)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:sched:${part}`); };
export const configSnapshotIndexPrefix = (scope16: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return `${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:i:`; };
/** R77 quota SLOT: `<scope16>:q:<index 2 digits>`, one create-only record per stored or in-flight snapshot (an atomic reservation: a slot is claimed BEFORE any payload is written, so concurrent collections cannot exceed the cap); also the durable "intent" record that lets orphaned payloads of an interrupted collection be found and reaped. */
export const configSnapshotSlotKey = (scope16: string, slot: number): string => { if (!/^[0-9a-f]{16}$/.test(scope16) || !Number.isSafeInteger(slot) || slot < 0 || slot > 99) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:q:${String(slot).padStart(2, '0')}`); };
/** R77 OPS-DEPLOY imported source family: `<source scope16>:<snapshot id>` (record), `<source scope16>:x:<snapshot id>` (revocation tombstone). The record listing prefix cannot match a tombstone (`snap_` vs `x:`). */
export const importedSourceKey = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.IMPORTED_SOURCE.prefix}${scope16}:${snapId(snapshotId)}`); };
export const importedSourceTombstoneKey = (scope16: string, snapshotId: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.IMPORTED_SOURCE.prefix}${scope16}:x:${snapId(snapshotId)}`); };
export const importedSourceSlotKey = (scope16: string, slot: number): string => { if (!/^[0-9a-f]{16}$/.test(scope16) || !Number.isSafeInteger(slot) || slot < 0 || slot > 99) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.IMPORTED_SOURCE.prefix}${scope16}:q:${String(slot).padStart(2, '0')}`); };
export const importedSourcePrefix = (scope16: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return `${KEY_FAMILIES.IMPORTED_SOURCE.prefix}${scope16}:snap_`; };
export const configSnapshotSlotPrefix = (scope16: string): string => { if (!/^[0-9a-f]{16}$/.test(scope16)) throw new Error('KEY_PART_INVALID'); return `${KEY_FAMILIES.CONFIG_SNAPSHOT.prefix}${scope16}:q:`; };
export const extendedDatasetKey = (id: string): string => finish(`${KEY_FAMILIES.EXTENDED_DATASET.prefix}${part(id)}`);
/** R77 CFG-CMP: the previous capture of one extended dataset (same family EXTENDED_DATASET, so retention, erasure and export already cover it). */
export const extendedDatasetPrevKey = (id: string): string => finish(`${KEY_FAMILIES.EXTENDED_DATASET.prefix}${part(id)}.prev`);
export const licenceCacheKey = (): string => finish(`${KEY_FAMILIES.LICENCE_CACHE.prefix}cache`);
export const remediationLinkKey = (reviewItemId: string): string => finish(`${KEY_FAMILIES.REMEDIATION_LINK.prefix}${part(reviewItemId)}`);
export const transformCertKey = (rootRecordId: string): string => finish(`${KEY_FAMILIES.TRANSFORM_CERT.prefix}${part(rootRecordId)}`);
export const actorLinkKey = (recordId: string): string => finish(`${KEY_FAMILIES.ACTOR_LINK.prefix}${part(recordId)}`);
export const policyVersionKey = (policyId: string, version: number): string => finish(`${KEY_FAMILIES.POLICY_VERSION.prefix}${part(policyId)}:${pad(version)}`);
export const evidenceRefKey = (snapshotId: string): string => finish(`${KEY_FAMILIES.EVIDENCE_REF.prefix}${part(snapshotId)}`);
export const lineageHeadKey = (kind: RecordKind, rootRecordId: string): string => finish(`${KEY_FAMILIES.LINEAGE_HEAD.prefix}${familyOfKind(kind).toLowerCase()}:${part(rootRecordId)}`);
export const chunkKey = (datasetId: string, index: number): string => finish(`${KEY_FAMILIES.DATASET_CHUNK.prefix}${part(datasetId)}:${String(idx(index)).padStart(10, '0')}`);
/** Content-addressed chunk key: the canonical index key plus the first 8 hex of the chunk's sha256. Two different bodies for the same index never share a key. */
export const chunkKeyAddr = (datasetId: string, index: number, sha8: string): string => { if (!/^[0-9a-f]{8}$/.test(sha8)) throw new Error('KEY_PART_INVALID'); return finish(`${chunkKey(datasetId, index)}:${sha8}`); };
/**
 * Bookkeeping records that live in the chunk family under the dataset id (or run id) so retention, per-run deletion and the TTL already cover them. They are NOT evidence: they only let a long run be sealed and checked in steps.
 *  - chunkMetaKey: the sizes and hashes of the pieces one batch wrote (named by the END index and the address of the last piece, so a restarted pass can never collide with the first pass);
 *  - verifyMarkKey: "the final check has verified pieces up to this position" for one run (written only while the writer still holds the job's lease).
 */
export const chunkMetaKey = (datasetId: string, end: number, sha8: string): string => { if (!/^[0-9a-f]{8}$/.test(sha8)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.DATASET_CHUNK.prefix}${part(datasetId)}:m${String(idx(end)).padStart(10, '0')}:${sha8}`); };
export const verifyMarkKey = (runId: string, set8: string, position: number): string => { if (!/^[0-9a-f]{8}$/.test(set8)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.DATASET_CHUNK.prefix}${part(runId)}:v${String(idx(position)).padStart(10, '0')}:${set8}`); };
export const verifyMarkPrefix = (runId: string): string => finish(`${KEY_FAMILIES.DATASET_CHUNK.prefix}${part(runId)}:v`);
/** True for a bookkeeping key of the chunk family (never part of a result). */
export const isChunkBookkeepingKey = (key: string): boolean => typeof key === 'string' && key.startsWith(KEY_FAMILIES.DATASET_CHUNK.prefix) && /:[mv][0-9]{10}:[0-9a-f]{8}$/.test(key);
export const readBudgetKey = (minute: number, block: number): string => finish(`${KEY_FAMILIES.READ_BUDGET.prefix}${idx(minute)}:${String(idx(block)).padStart(4, '0')}`);
export const manifestKey = (datasetId: string): string => finish(`${KEY_FAMILIES.DATASET_MANIFEST.prefix}${part(datasetId)}`);
export const jobKey = (jobId: string): string => finish(`${KEY_FAMILIES.JOB_STATE.prefix}${part(jobId)}`);
export const historyPageKey = (historyId: string, pageIndex: number): string => finish(`${KEY_FAMILIES.HISTORY_PAGE.prefix}${part(historyId)}:${String(idx(pageIndex)).padStart(10, '0')}`);
export const historyIndexKey = (historyId: string): string => finish(`${KEY_FAMILIES.HISTORY_INDEX.prefix}${part(historyId)}`);
/** Template version key: the id of the CAMPAIGN governance record that carries the template (prefix `cmp_`). */
export const templateKey = (recordId: string): string => { const id = part(recordId); if (!id.startsWith(`${RECORD_ID_PREFIX.CAMPAIGN}_`)) throw new Error('KEY_RECORD_ID_KIND_MISMATCH'); return finish(`${KEY_FAMILIES.TEMPLATE.prefix}${id}`); };
/** The single entitlement-observation key of an installation (reserved family). */
export const entitlementObservationKey = (): string => finish(`${KEY_FAMILIES.ENTITLEMENT_OBSERVATION.prefix}state`);
/** Logical key of a collection job record in the ftjob entity; the job id is the run id (8 to 64 characters). */
export const jobEntityKey = (jobId: string): string => { const id = part(jobId); if (id.length < 8 || id.length > 64) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.JOB_ENTITY.prefix}${id}`); };
export const CONTROL_RECORD_NAMES = ['installation', 'flags', 'roles', 'identity', 'auditors', 'sigkeys', 'auditret', 'evidret'] as const;
export type ControlRecordName = typeof CONTROL_RECORD_NAMES[number];
/** Logical key of an installation control record in the ftjob entity. */
export const controlRecordKey = (name: ControlRecordName): string => { if (!(CONTROL_RECORD_NAMES as readonly string[]).includes(name)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.CONTROL_RECORD.prefix}${name}`); };

/** The control records the Lane 2 EntityJobStore writes under their LOGICAL key in the ftjob entity (jobEntityStore.ts casControlRow). The other control records use the EntityStore layout (entityKeyOf). */
export const LOGICAL_ENTITY_CONTROL_NAMES = ['installation', 'flags'] as const;
/** True only for a key the canonical constructors can produce: `jobEntityKey(id)` for a valid id, or exactly one of the two logical control keys. Round-trips through the constructors; no blanket prefix. */
export const isLogicalJobEntityKey = (key: unknown): boolean => {
  if (typeof key !== 'string') return false;
  if ((LOGICAL_ENTITY_CONTROL_NAMES as readonly string[]).some((n) => controlRecordKey(n as ControlRecordName) === key)) return true;
  const p = KEY_FAMILIES.JOB_ENTITY.prefix;
  if (!key.startsWith(p)) return false;
  try { return jobEntityKey(key.slice(p.length)) === key; } catch { return false; }
};/** R72 governance-by-exception ledger keys (family EXCEPTION_LEDGER). Immutable keys carry the version or the run key, so a writer never overwrites another writer's data. */
const exl = (...parts: string[]): string => finish(`${KEY_FAMILIES.EXCEPTION_LEDGER.prefix}${parts.join(':')}`);
export const exlHeadKey = (): string => exl('head');
export const exlProgressKey = (): string => exl('prog');
export const exlManifestKey = (version: number): string => exl('man', pad(version));
export const exlBucketKey = (bucket: string, runKey: string): string => exl('b', part(bucket), part(runKey));
export const exlOutputKey = (runKey: string, bucket: string, page: number): string => exl('o', part(runKey), part(bucket), String(idx(page)).padStart(4, '0'));
export const exlPolicyKey = (version: number): string => exl('pol', pad(version));
export const exlEscalationKey = (recordId: string): string => exl('esc', part(recordId));
export const exlEscalationRevokedKey = (recordId: string): string => exl('escx', part(recordId));
/** R76 audit trail keys (family AUDIT_EVENT). Sequence is zero-padded so a prefix listing returns events in order. */
const aud = (...parts: string[]): string => finish(`${KEY_FAMILIES.AUDIT_EVENT.prefix}${parts.join(':')}`);
export const auditEventKey = (seq: number): string => aud('e', pad(seq));
export const auditMarkerKey = (eventId: string): string => aud('o', part(eventId));
export const auditHeadKey = (): string => aud('h');
/** Retention statistics cell `r`: counters of events dropped by the cap / by age (counts and an instant only). */
export const auditStatsKey = (): string => aud('r');
export const auditLinkKey = (eventId: string): string => aud('l', part(eventId));
export const auditPendingKey = (eventId: string): string => aud('p', part(eventId));
export const AUDIT_EVENT_PREFIX = `${KEY_FAMILIES.AUDIT_EVENT.prefix}e:`;
export const AUDIT_LINK_PREFIX = `${KEY_FAMILIES.AUDIT_EVENT.prefix}l:`;
export const AUDIT_PENDING_PREFIX = `${KEY_FAMILIES.AUDIT_EVENT.prefix}p:`;
export const runCheckpointKey = (runId: string): string => finish(`${KEY_FAMILIES.RUN_CHECKPOINT.prefix}${part(runId)}`);

/** The family a key belongs to, or null (foreign key, or the bare prefix). */
export function familyForKey(key: string): KeyFamilyId | null {
  if (typeof key !== 'string') return null;
  for (const id of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) {
    const p = KEY_FAMILIES[id].prefix;
    if (key.startsWith(p) && key.length > p.length) return id;
  }
  return null;
}

// ---- sharding spec -------------------------------------------------------------------------------------------------------------------------------

/** Shard `index` (0-based) of a record that does not fit one value: `<base>:s:<10-digit index>`; stays inside the base key's family. */
export function shardKey(baseKey: string, index: number): string {
  if (familyForKey(baseKey) === null) throw new Error('SHARD_BASE_NOT_A_GOVERNANCE_KEY');
  if (!Number.isInteger(index) || index < 0 || index > 9_999_999_999) throw new Error('SHARD_INDEX_INVALID');
  return finish(`${baseKey}:s:${String(index).padStart(10, '0')}`);
}

export type ShardPlan = { ok: true; shards: Array<{ index: number; ids: string[]; bytes: number }> } | { ok: false; error: string };

/**
 * Deterministic, order-preserving first-fit packing of items (id + serialized byte size) into shards no larger than the budget. An item larger than the
 * budget is refused (never truncated or split silently): the caller must break the item itself. Ids must be unique and non-empty.
 */
export function planShards(items: ReadonlyArray<{ id: string; bytes: number }>, budget: number = KVS_VALUE_BUDGET_BYTES): ShardPlan {
  if (!Array.isArray(items)) return { ok: false, error: 'ITEMS_NOT_AN_ARRAY' };
  if (!Number.isInteger(budget) || budget <= 0 || budget > KVS_VALUE_BUDGET_BYTES) return { ok: false, error: 'BUDGET_INVALID' };
  const seen = new Set<string>(); const shards: Array<{ index: number; ids: string[]; bytes: number }> = [];
  for (const it of items) {
    if (!it || typeof it.id !== 'string' || it.id === '') return { ok: false, error: 'ITEM_ID_INVALID' };
    if (!Number.isInteger(it.bytes) || it.bytes < 0) return { ok: false, error: `ITEM_BYTES_INVALID:${it.id}` };
    if (seen.has(it.id)) return { ok: false, error: `DUPLICATE_ITEM_ID:${it.id}` };
    seen.add(it.id);
    if (it.bytes > budget) return { ok: false, error: `ITEM_EXCEEDS_BUDGET:${it.id}` };
    const last = shards[shards.length - 1];
    if (last && last.bytes + it.bytes <= budget) { last.ids.push(it.id); last.bytes += it.bytes; } else shards.push({ index: shards.length, ids: [it.id], bytes: it.bytes });
  }
  return { ok: true, shards };
}

// ---- deletion coverage ---------------------------------------------------------------------------------------------------------------------------

export interface DeletionCoverageRow {
  pattern: string;
  match: 'PREFIX' | 'EXACT';
  source: 'EXISTING_EVIDENCE' | 'LANE1_GOVERNANCE';
  familyId: KeyFamilyId | null;
  requirement: 'MUST_BE_DELETED_BY_DELETE_ALL';
  /** Whether src/resolvers/ft_deleteSnapshots_v1.ts covers this pattern today. Verified against that file's source by a test. */
  wiredInDeletionTool: boolean;
  /** Whether the pure planner (runKeys.ts: enumerateRunKeys / enumerateInstallationKeys / planDeletion) enumerates this pattern. Independent of the real tool, which stays unwired. */
  coveredByPurePlanner: boolean;
}
const existing = (pattern: string, match: 'PREFIX' | 'EXACT'): DeletionCoverageRow => ({ pattern, match, source: 'EXISTING_EVIDENCE', familyId: null, requirement: 'MUST_BE_DELETED_BY_DELETE_ALL', wiredInDeletionTool: true, coveredByPurePlanner: true });
/**
 * R66 Integration A: the families the shipped deletion tool deletes through the enterprise stage (infra/enterprise/deletionWiring.ts). A family belongs here ONLY while
 * tests/domain/enterprise/runtimeA/deletionTool.test.ts plants a key of it and watches the real tool delete it (the test also pins this list to the table below).
 */
/**
 * R68: key prefixes of GOVERNANCE CELLS held in the `ftgov` Custom Entity (decisions, approvals, exceptions, remediation, verification records and THEIR lineage heads): written only through
 * the conditional-transaction GovernanceStore, listed and deleted through the entity (the delete-all tool reaches them through the KvStore, which routes these prefixes to the entity).
 * Campaign records and heads (CAMPAIGN, REVIEW_ITEM, TEMPLATE) stay in plain KVS.
 */
export const GOVERNANCE_ENTITY_PREFIXES: readonly string[] = Object.freeze([
  ...(['DECISION', 'APPROVAL', 'EXCEPTION', 'REMEDIATION', 'VERIFICATION', 'REMEDIATION_LINK', 'ERASURE_JOB', 'AUDIT_EVENT'] as const).map((f) => KEY_FAMILIES[f].prefix),
  `${KEY_FAMILIES.LINEAGE_HEAD.prefix}decision:`, `${KEY_FAMILIES.LINEAGE_HEAD.prefix}approval:`,
  `${KEY_FAMILIES.LINEAGE_HEAD.prefix}remediation:`,   // R74: remediation link history head, committed in ONE entity transaction with its REMEDIATION records
]);
export const isGovernanceCellKey = (key: string): boolean => typeof key === 'string' && GOVERNANCE_ENTITY_PREFIXES.some((p) => key.startsWith(p) && key.length > p.length);

export const DELETION_TOOL_WIRED_FAMILIES: readonly KeyFamilyId[] = Object.freeze(Object.keys(KEY_FAMILIES) as KeyFamilyId[]);
export const DELETION_COVERAGE: readonly DeletionCoverageRow[] = Object.freeze([
  existing('ft:snapshot:governance:', 'PREFIX'),
  existing('ft:chain:v2:e:', 'PREFIX'),
  existing('ft:snapshot:last:v1', 'EXACT'),
  existing('ft:snapshot:latest:governance', 'EXACT'),
  existing('ft:snapshot:index:v1', 'EXACT'),
  existing('ft:snapshot:seed:v1', 'EXACT'),
  existing('ft:chain:v2:head', 'EXACT'),
  existing('snapshot:meta:', 'PREFIX'),   // HARDEN/QA3: ensureFirstSnapshot's per-tenant metadata
  ...LEGACY_MONITORING_EXACT_KEYS.map((k) => existing(k, 'EXACT')),   // HARDEN / LMR-01: customer-entered webhook URLs and domains (legacy monitoring config) must not survive delete-all
  ...LEGACY_PREFIXES.map((p) => existing(p, 'PREFIX')),   // R77: the legacy plain-KVS families (legacyStorageFamilies.ts); the tenant-first phase6 keys are resolved per installation by the tool
  ...LEGACY_EXACT_KEYS.map((k) => existing(k, 'EXACT')),
  ...(Object.keys(KEY_FAMILIES) as KeyFamilyId[]).map((id): DeletionCoverageRow => ({
    pattern: KEY_FAMILIES[id].prefix, match: 'PREFIX', source: 'LANE1_GOVERNANCE', familyId: id, requirement: 'MUST_BE_DELETED_BY_DELETE_ALL', wiredInDeletionTool: DELETION_TOOL_WIRED_FAMILIES.includes(id), coveredByPurePlanner: true,
  })),
]);

export const writeChangeSlotKey = (changeId: string, slot: number): string => finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}${part(changeId)}:s:${pad(slot)}`);
export const writeChangePrefix = (changeId: string): string => finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}${part(changeId)}:s:`);
export const writeDaySlotKey = (day: string, slot: number): string => { if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}day:${day}:s:${pad(slot)}`); };
export const writeDayPrefix = (day: string): string => { if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('KEY_PART_INVALID'); return finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}day:${day}:s:`); };
/** The kill switch chain. Unscoped = the installation-wide switch of the single-capability variants. A SCOPE (upper-case capability name) is the independent switch of ONE capability of the composed variant: `switch:<SCOPE>:s:`. */
const switchScope = (scope?: string): string => { if (scope === undefined) return ''; if (!/^[A-Z][A-Z_]{2,30}$/.test(scope)) throw new Error('KEY_PART_INVALID'); return `${scope}:`; };
export const writeSwitchSlotKey = (slot: number, scope?: string): string => finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}switch:${switchScope(scope)}s:${pad(slot)}`);
export const writeSwitchPrefix = (scope?: string): string => finish(`${KEY_FAMILIES.WRITE_CHANGE.prefix}switch:${switchScope(scope)}s:`);
