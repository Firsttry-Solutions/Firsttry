/**
 * Free-text redaction service (R76 PRIV4): applies freeTextRedaction.ts (pure plan) to the stored item ledgers. No Forge import.
 *
 *  Per item ledger, every step idempotent; an interruption leaves a PENDING certificate and a resumable ledger, never a success:
 *   1. read the ledger (strict when nothing is pending; tolerant of already-rewritten records when a PENDING certificate exists) and validate every record;
 *   2. plan the rebuild (pure): redacted fields + every referrer by content hash + supersedes + head entries;
 *   3. no signing key => MIGRATION_PENDING (nothing changed): the system signature (purpose 'redaction-v1') is required;
 *   4. write the PENDING certificate (ids, hashes and field codes only: never text);
 *   5. overwrite the changed records in place, in ledger order, in conditional batches (the DISPOSITION of the original: no copy is kept);
 *   6. rewrite the ledger head (conditional on the version read), then write the COMPLETE certificate.
 *  While steps 5-6 are unfinished the ledger reads fail closed (head / record hash mismatch) and the result is MIGRATION_PENDING / RESUME_REDACTION.
 *  A concurrent decision on the same item during the window loses its conditional write and is refused (fail closed). Run from the administrator action or the maintenance pump.
 */
import { canonicalJson } from '../../domain/enterprise/canonical';
import { validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../domain/enterprise/decisions/payloads';
import { loadLedger, ledgerHeadKey, type LedgerHead } from '../../domain/enterprise/decisions/ledger';
import { contentHashOf } from '../../domain/enterprise/canonical';
import type { GovernanceStore, StoreWrite } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, recordKey, transformCertKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { REDACTABLE_FIELDS, REDACTION_VERSION, planFreeTextRedaction, redactionDigestOf, rebuiltHeadEntries, selectFields, type RedactableField, type RedactedField, type RedactionCertificateBody, type RedactionEntry, type RedactionScope } from '../../domain/enterprise/freeTextRedaction';
import type { PurposeSignature } from '../../domain/enterprise/signingPurpose';

export type Signer = (digest: string) => PurposeSignature;
export interface RedactionPorts {
  readonly store: GovernanceStore; readonly kv: Pick<KvStore, 'get' | 'set' | 'list'>; readonly nowMs: () => number;
  /** null = the signing key is unavailable: nothing is changed (C6.2 requires the system signature). */
  readonly signer: () => Promise<Signer | null>;
  /** Test hook: throws between steps to prove interrupted-pass recovery. Production: absent. */
  readonly afterStep?: (step: 'CERT_PENDING' | 'BATCH_WRITTEN' | 'HEAD_MOVED') => Promise<void> | void;
}
export interface RedactionCertificate extends RedactionCertificateBody { readonly certificateDigest: string; readonly signature: PurposeSignature }
export type ItemResult =
  | { status: 'NOOP' }
  | { status: 'REDACTED'; recordsRewritten: number; cascaded: number; fields: Record<string, number> }
  | { status: 'MIGRATION_PENDING'; code: string; nextAction: 'RESUME_REDACTION' | 'CONFIGURE_SIGNING_KEY' }
  | { status: 'UNREADABLE'; code: string };

const BATCH = 20;
const certKeyOf = (itemId: string): string => transformCertKey(`txt_${itemId}`);
const CERT_PREFIX = `${KEY_FAMILIES.TRANSFORM_CERT.prefix}txt_`;
const ttl = ttlFor('TRANSFORM_CERT');
const countBy = (xs: readonly RedactedField[]): Record<string, number> => { const o: Record<string, number> = {}; for (const x of xs) o[x.fieldId] = (o[x.fieldId] ?? 0) + 1; return o; };

export async function readRedactionCertificate(kv: Pick<KvStore, 'get'>, itemId: string): Promise<RedactionCertificate | null | 'UNREADABLE'> {
  const v = await kv.get(certKeyOf(itemId)); if (v === undefined || v === null) return null;
  let c: RedactionCertificate; try { c = (typeof v === 'string' ? JSON.parse(v) : v) as RedactionCertificate; } catch { return 'UNREADABLE'; }
  return c && typeof c === 'object' && c.v === REDACTION_VERSION && c.kind === 'ITEM_TEXT' && Array.isArray(c.entries) && Array.isArray(c.redacted) && typeof c.certificateDigest === 'string' ? c : 'UNREADABLE';
}

interface Loaded { head: LedgerHead; headVersion: number; records: GovernanceRecord[]; versions: Map<string, number> }
/** Tolerant read used only while a PENDING certificate exists: a record may be the original OR the rebuilt form recorded in the certificate. */
async function loadTolerant(store: GovernanceStore, itemId: string, cert: RedactionCertificate): Promise<Loaded | { error: string }> {
  const cell = await store.get(ledgerHeadKey({ kind: 'ITEM', id: itemId })); if (!cell) return { error: 'LEDGER_HEAD_MISSING' };
  let head: LedgerHead; try { head = JSON.parse(cell.value) as LedgerHead; } catch { return { error: 'LEDGER_HEAD_INVALID' }; }
  if (!head || !Array.isArray(head.entries) || head.subjectId !== itemId) return { error: 'LEDGER_HEAD_INVALID' };
  const newHash = new Map(cert.entries.map((e) => [e.recordId, e.transformedContentHash]));
  const records: GovernanceRecord[] = []; const versions = new Map<string, number>();
  for (const e of head.entries) {
    const rc = await store.get(recordKey(e.kind, e.recordId)); if (!rc) return { error: 'LEDGER_RECORD_MISSING' };
    let raw: unknown; try { raw = JSON.parse(rc.value); } catch { return { error: 'LEDGER_RECORD_INVALID' }; }
    const v = validateGovernanceRecord(raw, { payloadValidators: PAYLOAD_VALIDATORS });
    if (!v.ok || v.value.recordId !== e.recordId || (v.value.contentHash !== e.contentHash && v.value.contentHash !== newHash.get(e.recordId))) return { error: 'LEDGER_RECORD_INVALID' };
    records.push(v.value); versions.set(e.recordId, rc.version);
  }
  return { head, headVersion: cell.version, records, versions };
}
async function loadStrict(store: GovernanceStore, itemId: string): Promise<Loaded | 'EMPTY' | { error: string }> {
  const l = await loadLedger(store, { kind: 'ITEM', id: itemId });
  if (l.status === 'INVALID') return { error: l.code };
  if (l.ledger.head === null) return 'EMPTY';
  const versions = new Map<string, number>();
  for (const r of l.ledger.records) { const rc = await store.get(recordKey(r.kind, r.recordId)); if (!rc) return { error: 'LEDGER_RECORD_MISSING' }; versions.set(r.recordId, rc.version); }
  return { head: l.ledger.head, headVersion: l.ledger.cellVersion as number, records: l.ledger.records, versions };
}

/** Redacts the selected free text of ONE item ledger. Safe to call repeatedly (a PENDING certificate is resumed with ITS selection). */
export async function redactItemLedger(p: RedactionPorts, itemId: string, scope: RedactionScope): Promise<ItemResult> {
  const cert = await readRedactionCertificate(p.kv, itemId); if (cert === 'UNREADABLE') return { status: 'UNREADABLE', code: 'CERTIFICATE_UNREADABLE' };
  const pending = cert !== null && cert.state === 'PENDING' ? cert : null;
  let loaded: Loaded;
  if (pending) { const t = await loadTolerant(p.store, itemId, pending); if ('error' in t) return { status: 'UNREADABLE', code: t.error }; loaded = t; }
  else { const s = await loadStrict(p.store, itemId); if (s === 'EMPTY') return { status: 'NOOP' }; if ('error' in s) return { status: 'UNREADABLE', code: s.error }; loaded = s; }

  const chosen = pending ? new Set(pending.redacted.map((r) => `${r.recordId}|${r.fieldId}`)) : null;
  const redactFn = (r: GovernanceRecord): RedactableField[] => chosen
    ? REDACTABLE_FIELDS.filter((f) => chosen.has(`${r.recordId}|${f.fieldId}`) && f.kind === r.kind && typeof (r.payload as Record<string, unknown>)[f.path] === 'string' && (r.payload as Record<string, unknown>)[f.path] !== f.placeholder)
    : selectFields(r, scope).map((x) => x.field);
  const prior = new Map<string, { from: string; to: string }>();
  for (const e of pending?.entries ?? []) prior.set(e.recordId, { from: e.transformedFrom.originalContentSha256, to: e.transformedContentHash });
  const plan = planFreeTextRedaction(loaded.records, redactFn, prior); if (plan.ok === false) return { status: 'UNREADABLE', code: plan.code };
  if (!pending && plan.value.redacted.length === 0) return { status: 'NOOP' };

  const signer = await p.signer(); if (signer === null) return { status: 'MIGRATION_PENDING', code: 'SIGNING_KEY_UNAVAILABLE', nextAction: 'CONFIGURE_SIGNING_KEY' };
  const entries: RedactionEntry[] = [...(pending?.entries ?? []), ...plan.value.entries.filter((e) => !(pending?.entries ?? []).some((q) => q.recordId === e.recordId))].sort((a, b) => a.index - b.index);
  const redacted: RedactedField[] = pending ? [...pending.redacted] : plan.value.redacted;
  const headBefore = pending ? pending.headBefore : { version: loaded.head.version, headHash: loaded.head.headHash };
  const newEntries = rebuiltHeadEntries(loaded.head.entries, plan.value.rebuilt);
  const headBody = { schemaVersion: loaded.head.schemaVersion, subjectKind: loaded.head.subjectKind, subjectId: loaded.head.subjectId, version: headBefore.version + 1, lastAtUtc: loaded.head.lastAtUtc, entries: newEntries };
  const newHead: LedgerHead = { ...headBody, headHash: contentHashOf(headBody as never) };
  const body = (state: 'PENDING' | 'COMPLETE'): RedactionCertificateBody => ({ v: REDACTION_VERSION, kind: 'ITEM_TEXT', rootRecordId: itemId, state, transformedAtUtc: pending ? pending.transformedAtUtc : new Date(p.nowMs()).toISOString(), scope: pending ? pending.scope : scope,
    classes: [...new Set(redacted.map((r) => r.fieldId))].sort(), entries, redacted, headBefore, headAfter: { version: newHead.version, headHash: newHead.headHash }, disposition: 'ORIGINAL_OVERWRITTEN_IN_PLACE', provenance: 'TRANSFORMED_AFTER_ERASURE' });
  const writeCert = async (state: 'PENDING' | 'COMPLETE'): Promise<void> => { const b = body(state); const d = redactionDigestOf(b); await p.kv.set(certKeyOf(itemId), { ...b, certificateDigest: d, signature: signer(d) }, { ttl }); };

  await writeCert('PENDING'); await p.afterStep?.('CERT_PENDING');
  // records whose stored form differs from the planned form (a resume finds a prefix already rewritten)
  const todo: Array<{ r: GovernanceRecord; expect: number }> = [];
  plan.value.rebuilt.forEach((r, i) => { if (r.contentHash !== loaded.records[i].contentHash) todo.push({ r, expect: loaded.versions.get(r.recordId) as number }); });
  let rewritten = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const writes: StoreWrite[] = todo.slice(i, i + BATCH).map(({ r, expect }) => ({ key: recordKey(r.kind, r.recordId), expectVersion: expect, value: canonicalJson(r) }));
    const res = await p.store.transact(writes);
    if (res.status !== 'COMMITTED') return { status: 'MIGRATION_PENDING', code: 'RECORD_CONFLICT', nextAction: 'RESUME_REDACTION' };
    rewritten += writes.length; await p.afterStep?.('BATCH_WRITTEN');
  }
  if (loaded.head.headHash !== newHead.headHash) {
    const res = await p.store.transact([{ key: ledgerHeadKey({ kind: 'ITEM', id: itemId }), expectVersion: loaded.headVersion, value: canonicalJson(newHead) }]);
    if (res.status !== 'COMMITTED') return { status: 'MIGRATION_PENDING', code: 'HEAD_CONFLICT', nextAction: 'RESUME_REDACTION' };
  }
  await p.afterStep?.('HEAD_MOVED');
  await writeCert('COMPLETE');
  return { status: 'REDACTED', recordsRewritten: rewritten, cascaded: plan.value.cascaded, fields: countBy(redacted) };
}

export type RunStatus = 'COMPLETE_FOR_SCANNED' | 'INCOMPLETE' | 'MIGRATION_PENDING';
export interface RunCursor { readonly listCursor: string | null }
export interface RunReport {
  readonly status: RunStatus; readonly scope: RedactionScope; readonly itemsVisited: number; readonly itemsRedacted: number; readonly recordsRewritten: number; readonly cascadedRecords: number;
  readonly fieldsRedacted: Readonly<Record<string, number>>; readonly pending: number; readonly unreadable: number; readonly blocked: readonly string[];
  /** C6.1: ERASED only for the fields redacted by THIS run; everything else is NOT_ASSESSED. Never "clean". */
  readonly erasureState: 'ERASED_FOR_REDACTED_FIELDS' | 'NOTHING_REDACTED';
  readonly cursor: RunCursor | null; readonly notAssessed: readonly string[];
}
export const NOT_ASSESSED_TEXT: readonly string[] = Object.freeze([
  'text without a recognisable pattern is not detected under scope FLAGGED (a name or a description of a person): use scope ALL_TEXT to redact every handled field',
  'template names, campaign keys and Jira-derived group / project names (not part of this redaction)',
  'copies outside the app: downloaded packs, receipts, screenshots, platform backups and logs',
]);
const HEAD_PREFIX = `${KEY_FAMILIES.LINEAGE_HEAD.prefix}decision:`;

/** ONE bounded call over the item ledgers (resumable by cursor). A pending certificate of an item is resumed with its own selection. */
export async function redactFreeText(p: RedactionPorts, a: { scope: RedactionScope; cursor?: RunCursor | null; maxItems?: number }): Promise<RunReport> {
  const budget = Math.max(1, Math.min(a.maxItems ?? 25, 100));
  let lc = a.cursor?.listCursor ?? null; let visited = 0, redactedItems = 0, rewritten = 0, cascaded = 0, pending = 0, unreadable = 0; const fields: Record<string, number> = {}; const blocked = new Set<string>();
  let done = false;
  while (visited < budget && !done) {
    const pg = await p.kv.list(HEAD_PREFIX, lc, Math.min(25, budget - visited));
    for (const key of pg.keys) {
      visited++; const itemId = key.slice(HEAD_PREFIX.length);
      const r = await redactItemLedger(p, itemId, a.scope).catch(() => ({ status: 'UNREADABLE', code: 'STORE_ERROR' }) as ItemResult);
      if (r.status === 'REDACTED') { redactedItems++; rewritten += r.recordsRewritten; cascaded += r.cascaded; for (const [k, n] of Object.entries(r.fields)) fields[k] = (fields[k] ?? 0) + n; }
      else if (r.status === 'MIGRATION_PENDING') { pending++; blocked.add(r.code); }
      else if (r.status === 'UNREADABLE') { unreadable++; blocked.add(r.code); }
    }
    lc = pg.nextCursor; if (lc === null) done = true;
  }
  const status: RunStatus = pending > 0 ? 'MIGRATION_PENDING' : !done || unreadable > 0 ? 'INCOMPLETE' : 'COMPLETE_FOR_SCANNED';
  return { status, scope: a.scope, itemsVisited: visited, itemsRedacted: redactedItems, recordsRewritten: rewritten, cascadedRecords: cascaded, fieldsRedacted: fields, pending, unreadable, blocked: [...blocked].sort(),
    erasureState: redactedItems > 0 ? 'ERASED_FOR_REDACTED_FIELDS' : 'NOTHING_REDACTED', cursor: done ? null : { listCursor: lc }, notAssessed: NOT_ASSESSED_TEXT };
}

/** Maintenance: resumes (bounded) the item redactions whose certificate is PENDING. Returns the number resumed and the number still pending. */
export async function resumePendingRedactions(p: RedactionPorts, max = 10): Promise<{ resumed: number; stillPending: number }> {
  const pg = await p.kv.list(CERT_PREFIX, null, max); let resumed = 0, stillPending = 0;
  for (const key of pg.keys) {
    const itemId = key.slice(CERT_PREFIX.length);
    const cert = await readRedactionCertificate(p.kv, itemId); if (cert === null || cert === 'UNREADABLE' || cert.state !== 'PENDING') continue;
    const r = await redactItemLedger(p, itemId, cert.scope).catch(() => ({ status: 'UNREADABLE', code: 'STORE_ERROR' }) as ItemResult);
    if (r.status === 'REDACTED') resumed++; else stillPending++;
  }
  return { resumed, stillPending };
}
