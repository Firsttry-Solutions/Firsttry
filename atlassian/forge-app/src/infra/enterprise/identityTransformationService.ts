/**
 * Lineage transformation service (R76F IDENT2, C6.1 / C6.2 / C6.7): applies identityTransformation.ts to the stored campaign and review-item lineages. No Forge import.
 *
 *  Order per lineage (every step idempotent; an interruption leaves a PENDING certificate and a resumable lineage, never a success):
 *   1. read the whole lineage (head -> versions; orphans beyond the head are included) and validate every record; unreadable => UNREADABLE (never clean)
 *   2. kept persons: prepare a commitment + UNSEALED bound link through the attribution writer (deterministic nonce, so a resume yields the same commitments)
 *   3. plan the rebuild (pure) and write the PENDING certificate, signed with purpose 'redaction-v1' (no signing key => BLOCKED, nothing changed)
 *   4. overwrite the changed records in place, in lineage order (the DISPOSITION of the identifying original: no copy is kept)
 *   5. append the head slot with the new content hash (append-only successor slot; the old slot keeps only the old HASH)
 *   6. seal the links of kept persons (bound to the NEW hash), then write the COMPLETE certificate
 *  While steps 4 to 6 are unfinished the lineage reads fail closed (head/hash mismatch) and the result is MIGRATION_PENDING with nextAction RESUME_ERASURE.
 *  CAVEAT (stated): a concurrent campaign write on the same lineage during the window loses its CAS and is refused (fail closed). Run from the administrator erasure or the maintenance pump, which serialise per installation.
 */
import { canonicalJson, contentHashOf } from '../../domain/enterprise/canonical';
import { RECORD_ID_PREFIX, deriveRecordId, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { KEY_FAMILIES, lineageHeadKey, recordKey, transformCertKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { campaignPayloadValidators, immutableCoreHashOf, instanceIdempotencyKey, itemIdempotencyKey, type CampaignInstancePayload, type ReviewItemPayload } from '../../domain/enterprise/campaigns/payloads';
import { certificateDigestOf, lineageCarries, listPersons, planLineage, TRANSFORM_VERSION, type CertEntry, type TransformCertificate, type TransformCertificateBody, type TransformKind } from '../../domain/enterprise/identityTransformation';
import type { AttributionWriter } from '../../domain/enterprise/campaigns/attributionView';
import type { PurposeSignature } from '../../domain/enterprise/signingPurpose';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { CampaignKv } from '../../domain/enterprise/campaigns/service';

export type Signer = (digest: string) => PurposeSignature;
export interface TransformPorts {
  readonly kv: KvStore; readonly ckv: CampaignKv; readonly nowMs: () => number;
  /** Attribution writer: required only when a person STAYS attributed (erasing one of several approvers). */
  readonly writer: AttributionWriter | null;
  /** null = the signing key is unavailable: nothing is transformed (C6.2 requires the system signature). */
  readonly signer: () => Promise<Signer | null>;
  /** Test hook: throws between steps to prove interrupted-migration recovery. Production: absent. */
  readonly afterStep?: (step: 'CERT_PENDING' | 'RECORD_WRITTEN' | 'HEAD_MOVED' | 'LINKS_SEALED') => Promise<void> | void;
}
export type TransformResult =
  | { status: 'NOOP' }
  | { status: 'TRANSFORMED'; recordsRewritten: number; classes: string[] }
  | { status: 'MIGRATION_PENDING'; code: string; nextAction: 'RESUME_ERASURE' | 'CONFIGURE_ATTRIBUTION_STORE' | 'CONFIGURE_SIGNING_KEY' | 'RERUN_ERASURE_FOR_ORIGINAL_TARGET' }
  | { status: 'UNREADABLE'; code: string };

const ID_PREFIX_KIND: Record<string, TransformKind> = { cmp: 'CAMPAIGN', rvw: 'REVIEW_ITEM' };
const targetDigest = (t: string | null): string => contentHashOf({ d: 'ft-xf-target:v1', t });
const ttl = ttlFor('CAMPAIGN');
const headRecordKey = (kind: TransformKind, root: string): string => lineageHeadKey(kind, root);

async function readRecord(kv: KvStore, key: string): Promise<GovernanceRecord | 'ABSENT' | 'UNREADABLE'> {
  const v = await kv.get(key); if (v === undefined || v === null) return 'ABSENT';
  let raw: unknown; try { raw = typeof v === 'string' ? JSON.parse(v) : v; } catch { return 'UNREADABLE'; }
  const ok = validateGovernanceRecord(raw, { payloadValidators: campaignPayloadValidators }); return ok.ok ? ok.value : 'UNREADABLE';
}
/** Root record id and kind of a campaign INSTANCE or review item record (null for templates, audit events and anything else). */
export function lineageRootOf(r: GovernanceRecord): { kind: TransformKind; root: string } | null {
  const kind = ID_PREFIX_KIND[r.recordId.slice(0, 3)]; if (!kind || r.kind !== kind) return null;
  const p = r.payload as { payloadType?: string; rootRecordId?: string };
  if (kind === 'CAMPAIGN' && p.payloadType !== 'INSTANCE') return null;
  return typeof p.rootRecordId === 'string' ? { kind, root: p.rootRecordId } : null;
}
function idsOf(kind: TransformKind, any: GovernanceRecord, n: number): string {
  if (kind === 'CAMPAIGN') { const p = any.payload as unknown as CampaignInstancePayload; return deriveRecordId('CAMPAIGN', instanceIdempotencyKey(p.campaignKey, p.revision, n)); }
  const p = any.payload as unknown as ReviewItemPayload; return deriveRecordId('REVIEW_ITEM', itemIdempotencyKey(p.campaign.recordId, p.itemKey, n));
}
async function readLineage(ports: TransformPorts, kind: TransformKind, any: GovernanceRecord): Promise<{ records: GovernanceRecord[] } | { error: string }> {
  const records: GovernanceRecord[] = [];
  for (let n = 1; n <= 9999; n++) {
    const id = idsOf(kind, any, n); if (!id.startsWith(`${RECORD_ID_PREFIX[kind]}_`)) return { error: 'LINEAGE_ID_INVALID' };
    const r = await readRecord(ports.kv, recordKey(kind, id));
    if (r === 'ABSENT') break; if (r === 'UNREADABLE') return { error: `LINEAGE_RECORD_UNREADABLE:${n}` };
    records.push(r);
  }
  return records.length === 0 ? { error: 'LINEAGE_EMPTY' } : { records };
}
const text = (r: GovernanceRecord): string => canonicalJson(r);

export async function readCertificate(kv: KvStore, root: string): Promise<TransformCertificate | null | 'UNREADABLE'> {
  const v = await kv.get(transformCertKey(root)); if (v === undefined || v === null) return null;
  let c: TransformCertificate; try { c = (typeof v === 'string' ? JSON.parse(v) : v) as TransformCertificate; } catch { return 'UNREADABLE'; }
  return c && typeof c === 'object' && c.v === TRANSFORM_VERSION && Array.isArray(c.entries) && typeof c.certificateDigest === 'string' ? c : 'UNREADABLE';
}

/** Transforms the lineage of `any` for `target` (null = every person). Safe to call repeatedly. */
export async function transformLineage(ports: TransformPorts, any: GovernanceRecord, target: string | null): Promise<TransformResult> {
  const lr = lineageRootOf(any); if (!lr) return { status: 'NOOP' };
  const { kind, root } = lr;
  const cert = await readCertificate(ports.kv, root); if (cert === 'UNREADABLE') return { status: 'UNREADABLE', code: 'CERTIFICATE_UNREADABLE' };
  const lin = await readLineage(ports, kind, any); if ('error' in lin) return { status: 'UNREADABLE', code: lin.error };
  const pendingCert = cert !== null && cert.state === 'PENDING' ? cert : null;
  if (pendingCert && pendingCert.targetDigest !== targetDigest(target)) return { status: 'MIGRATION_PENDING', code: 'PENDING_FOR_OTHER_TARGET', nextAction: 'RERUN_ERASURE_FOR_ORIGINAL_TARGET' };
  if (!pendingCert && !lineageCarries(lin.records, target)) return { status: 'NOOP' };

  const headText = await ports.ckv.get(headRecordKey(kind, root)); if (headText === null) return { status: 'UNREADABLE', code: 'LINEAGE_HEAD_MISSING' };
  const head = JSON.parse(headText) as { recordId: string; contentHash: string };
  // kept persons: from the ORIGINAL records when none is rewritten yet; on a resume the first record may already be v2 (then its kept commitments are in place and re-prepare is idempotent)
  const persons = listPersons(lin.records, target);
  const commitments = new Map<string, string>();
  if (persons.kept.length > 0) {
    if (!ports.writer) return { status: 'MIGRATION_PENDING', code: 'ATTRIBUTION_STORE_UNAVAILABLE', nextAction: 'CONFIGURE_ATTRIBUTION_STORE' };
    for (const k of persons.kept) {
      try { commitments.set(`${k.recordId}|${k.slotId}`, (await ports.writer.prepare({ recordId: k.recordId, slotId: k.slotId, purpose: k.purpose }, k.ref)).commitment); }
      catch { return { status: 'MIGRATION_PENDING', code: 'ATTRIBUTION_STORE_UNAVAILABLE', nextAction: 'CONFIGURE_ATTRIBUTION_STORE' }; }
    }
  }
  const plan = planLineage(lin.records, target, commitments); if (!plan.ok) return { status: 'UNREADABLE', code: plan.errors[0] };
  const signer = await ports.signer(); if (signer === null) return { status: 'MIGRATION_PENDING', code: 'SIGNING_KEY_UNAVAILABLE', nextAction: 'CONFIGURE_SIGNING_KEY' };

  const last = plan.value.rebuilt[plan.value.rebuilt.length - 1];
  const headRebuilt = plan.value.rebuilt.find((r) => r.recordId === head.recordId) ?? last;
  const prior: CertEntry[] = pendingCert ? [...pendingCert.entries] : [];
  const entries = [...prior, ...plan.value.entries.filter((e) => !prior.some((p) => p.recordId === e.recordId))].sort((a, b) => a.index - b.index);
  const classes = [...new Set(kind === 'CAMPAIGN' ? ['CAMPAIGN_APPROVERS_V1', 'CAMPAIGN_CREATION_FINGERPRINT_V1'] : ['REVIEW_ITEM_ASSIGNEE_V1'])];
  const headBefore = pendingCert ? pendingCert.headBefore : { recordId: head.recordId, contentHash: head.contentHash };
  const body = (state: 'PENDING' | 'COMPLETE'): TransformCertificateBody => ({ v: TRANSFORM_VERSION, kind, rootRecordId: root, state, transformedAtUtc: pendingCert ? pendingCert.transformedAtUtc : new Date(ports.nowMs()).toISOString(), classes, entries,
    headBefore, headAfter: { recordId: headRebuilt.recordId, contentHash: headRebuilt.contentHash }, disposition: 'ORIGINAL_OVERWRITTEN_IN_PLACE', provenance: 'TRANSFORMED_AFTER_ERASURE', targetDigest: targetDigest(target) });
  const writeCert = async (state: 'PENDING' | 'COMPLETE'): Promise<void> => { const b = body(state); const d = certificateDigestOf(b); await ports.kv.set(transformCertKey(root), { ...b, certificateDigest: d, signature: signer(d) }, { ttl }); };

  await writeCert('PENDING'); await ports.afterStep?.('CERT_PENDING');
  let rewritten = 0;
  for (let i = 0; i < plan.value.rebuilt.length; i++) {
    const t = plan.value.rebuilt[i]; if (t === lin.records[i]) continue;
    await ports.kv.set(recordKey(kind, t.recordId), text(t), { ttl }); rewritten++;
    await ports.afterStep?.('RECORD_WRITTEN');
  }
  // head: append the slot carrying the new hash (the head is a successor-slot chain; the older slot keeps only a hash)
  if (head.contentHash !== headRebuilt.contentHash) {
    const next = canonicalJson({ ...(JSON.parse(headText) as object), contentHash: headRebuilt.contentHash });
    const ok = await ports.ckv.compareAndSet(headRecordKey(kind, root), headText, next);
    if (!ok) { const cur = await ports.ckv.get(headRecordKey(kind, root)); if (cur === null || (JSON.parse(cur) as { contentHash: string }).contentHash !== headRebuilt.contentHash) return { status: 'MIGRATION_PENDING', code: 'HEAD_CONFLICT', nextAction: 'RESUME_ERASURE' }; }
  }
  await ports.afterStep?.('HEAD_MOVED');
  if (ports.writer) {
    const r = await sealPendingLinks(ports.writer, kind, plan.value.rebuilt);
    if (r === 'REFUSED') return { status: 'MIGRATION_PENDING', code: 'ATTRIBUTION_SEAL_REFUSED', nextAction: 'RESUME_ERASURE' };
  }
  await ports.afterStep?.('LINKS_SEALED');
  await writeCert('COMPLETE');
  return { status: 'TRANSFORMED', recordsRewritten: rewritten, classes };
}
void KEY_FAMILIES;

/** Seals every UNSEALED link of the committed slots of these records (a resume finds links of records an earlier attempt already rewrote). The identity comes from the link itself, the binding from the record. */
export async function sealPendingLinks(writer: AttributionWriter, kind: TransformKind, records: readonly GovernanceRecord[]): Promise<'OK' | 'REFUSED'> {
  const slots: Array<{ recordId: string; slotId: string; purpose: 'campaign-approver' | 'item-assignee'; bound: string }> = [];
  if (kind === 'CAMPAIGN') {
    const p0 = records[0].payload as unknown as CampaignInstancePayload;
    if (p0.attrVersion === 2) for (const sl of p0.approverSlots ?? []) if (sl.commitment !== null) slots.push({ recordId: p0.rootRecordId, slotId: sl.slotId, purpose: 'campaign-approver', bound: immutableCoreHashOf(p0) });
  } else for (const r of records) { const a = (r.payload as unknown as ReviewItemPayload).assignment?.assignee as { kind: string } | undefined; if (a && a.kind === 'ACTOR_COMMITTED') slots.push({ recordId: r.recordId, slotId: 'assignee', purpose: 'item-assignee', bound: r.contentHash }); }
  for (const sl of slots) {
    const l = await writer.getLink(sl.recordId, sl.slotId) as { actorRef?: string; mac?: string | null; erased?: boolean } | null;
    if (!l || l.erased === true || typeof l.actorRef !== 'string' || l.mac !== null) continue;   // absent, erased or already sealed: nothing to do
    if ((await writer.seal({ recordId: sl.recordId, slotId: sl.slotId, purpose: sl.purpose }, sl.bound, l.actorRef).catch(() => 'REFUSED' as const)) === 'REFUSED') return 'REFUSED';
  }
  return 'OK';
}

/** Resumes a lineage whose certificate is PENDING for THIS target (null when there is nothing to resume or the certificate belongs to another target). */
export async function resumePendingLineage(ports: TransformPorts, root: string, target: string | null): Promise<TransformResult | null> {
  const cert = await readCertificate(ports.kv, root); if (cert === null) return null;
  if (cert === 'UNREADABLE') return { status: 'UNREADABLE', code: 'CERTIFICATE_UNREADABLE' };
  if ((cert as { kind: string }).kind !== 'CAMPAIGN' && (cert as { kind: string }).kind !== 'REVIEW_ITEM') return null;   // R76 PRIV4: an item-text redaction certificate (kind ITEM_TEXT) is resumed by freeTextRedactionService, never by the person-erasure walk
  if (cert.state !== 'PENDING') return null;
  if (cert.targetDigest !== targetDigest(target)) return { status: 'MIGRATION_PENDING', code: 'PENDING_FOR_OTHER_TARGET', nextAction: 'RERUN_ERASURE_FOR_ORIGINAL_TARGET' };
  const headText = await ports.ckv.get(lineageHeadKey(cert.kind, root)); if (headText === null) return { status: 'UNREADABLE', code: 'LINEAGE_HEAD_MISSING' };
  const head = JSON.parse(headText) as { recordId: string };
  const rec = await readRecord(ports.kv, recordKey(cert.kind, head.recordId));
  if (rec === 'ABSENT' || rec === 'UNREADABLE') return { status: 'UNREADABLE', code: 'LINEAGE_HEAD_RECORD_UNREADABLE' };
  return transformLineage(ports, rec, target);
}
