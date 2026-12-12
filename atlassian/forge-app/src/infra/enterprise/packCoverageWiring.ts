/**
 * R76G integration: composition of the format 6 PackCoverageDeps of the PRODUCTION export path. No Forge import (the secret storage, KvStore and audit store are injected).
 *
 *  - installation digest: installationScopeDigest(installationId) (never an account id or a site URL);
 *  - scope: supplied by the caller (owner / administrator export: every class, every project, every campaign; a delegated extract has its own scope);
 *  - signing material: the receipt key store (Forge secret generations). Signing is behind the ENTERPRISE_SIGNED_EXPORT flag (default OFF, owner action): with the flag OFF this function returns
 *    undefined and the export stays the disclosed format 5. With the flag ON and no usable key the pack is the explicit UNSIGNED format 6 (reason SIGNING_KEY_UNAVAILABLE), never silently format 5;
 *  - pinned heads / pending counts: the audit trail head and pending-intent count, the pending identity transformation certificates (UNKNOWN is null, never 0).
 */
import { errorFields } from '../../shared/safeLog';
import { installationScopeDigest } from '../../domain/enterprise/attributionBinding';
import { KEY_FAMILIES, auditHeadKey } from '../../domain/enterprise/storageKeys';
import { recordActivation, recordRevocation, exportKeyHistory } from '../../domain/enterprise/keyHistory';
import type { PinnedHead, PendingCounts, ScopeDeclaration } from '../../domain/enterprise/reporting/packCoverage';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { PackCoverageDeps } from './exportSource';
import { createReceiptKeyStore } from './receiptSigningKey';
import { updateKeyHistory, type KeyHistoryStore } from './keyHistoryStore';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';
import type { AuditStore } from './auditStore';
import { signingKeyInfo, displayFingerprint, type SigningKeyInfo } from '../../domain/enterprise/receiptSignature';
import type { SigningEnvironment } from '../../domain/enterprise/signingEnvironment';
import type { ChainSegmentInput } from '../../domain/enterprise/reporting/packCoverage';
import { GENESIS_PREVIOUS_HASH } from '../../domain/enterprise/reporting/packCoverage';

export const UNSIGNED_REASON_SIGNING_DISABLED = 'NOT_SIGNED_SIGNING_DISABLED';
export const SIGNED_EXPORT_FLAG = 'ENTERPRISE_SIGNED_EXPORT';
/** Default OFF: anything but the exact value ON is OFF. */
export const signedExportEnabled = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[SIGNED_EXPORT_FLAG] === 'ON';

export interface PackCoverageWiring {
  readonly enabled: () => boolean;
  readonly secrets: SecretPort | undefined;
  readonly random: RandomPort;
  readonly kv: KvStore;
  readonly audit?: Pick<AuditStore, 'head' | 'headAsOf' | 'pendingCountOrNull'>;
  readonly keyHistory?: KeyHistoryStore;
  readonly nowMs: () => number;
  /** R76H: deployment label of the signing key (ENTERPRISE_SIGNING_ENVIRONMENT). null/absent with the flag ON: the export is the explicit UNSIGNED format 6 (SIGNING_ENVIRONMENT_UNSET); no key is loaded or created. */
  readonly signingEnvironment?: () => SigningEnvironment | null;
  /** R76H: true when the key is the owner-provisioned seed (encrypted variable) and not an app-generated one: shown to the administrator so the fingerprint can be compared with the published list. */
  readonly provisioned?: () => boolean;
  /** R77: why a configured `production` label is not honoured (null when it is, or when no production label is configured). Public code only. */
  readonly environmentRefusal?: () => string | null;
  /** R76H: the live (unexpired) chain entries in index order (src/governance/hashChain listLiveChainEntries; injected so this module has no Forge import). Absent: the chain segment is declared ABSENT. */
  readonly chainEntries?: (nowMs: number) => Promise<ReadonlyArray<{ chainIndex: number; previousHash: string; snapshotHash: string; chainHash: string }>>;
}

export const ADMIN_SCOPE_DECLARATION: ScopeDeclaration = Object.freeze({ classes: Object.freeze(['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY']) as readonly string[], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null });

type PendingReadOutcome = { ok: true; n: number } | { ok: false; code: string };
async function migrationPendingOutcome(kv: KvStore): Promise<PendingReadOutcome> {
  try {
    let cursor: string | null = null; let n = 0;
    do {
      const page = await kv.list(KEY_FAMILIES.TRANSFORM_CERT.prefix, cursor, 100);
      for (const k of page.keys) { const raw = await kv.get(k); const o = typeof raw === 'string' ? JSON.parse(raw) : raw; if (!o || (o as { state?: string }).state !== 'COMPLETE') n++; }
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
    return { ok: true, n };
  } catch { return { ok: false, code: 'MIGRATION_PENDING_UNREADABLE' }; }
}

/** Heads and pending counts of THIS moment (the export source reads them before and after the build set and retries or fails on a change). */
/** The audit events an export session itself causes (its own mandatory intent / event): they are not pending operations OF THE EVIDENCE and must not make the plan differ between open and page. */
export const EXPORT_OWN_AUDIT_KINDS: readonly string[] = Object.freeze(['EVIDENCE_EXPORT_OPENED', 'DELEGATION_USED_EXPORT']);
export function packHeadsReader(w: Pick<PackCoverageWiring, 'kv' | 'audit'>): (ctx?: { periodEndUtc: string }) => Promise<{ pinnedHeads: readonly PinnedHead[]; pending: PendingCounts; unknown?: readonly string[] }> {
  return async (ctx) => {
    const heads: PinnedHead[] = []; const unknown: string[] = [];
    let auditPending: number | null = null;
    if (w.audit) {
      const hr = await (ctx ? w.audit.headAsOf(ctx.periodEndUtc) : w.audit.head()).then((v) => ({ ok: true as const, v }), () => ({ ok: false as const, code: 'AUDIT_HEAD_UNREADABLE' }));
      if ('code' in hr) unknown.push(hr.code); else if (hr.v) heads.push({ ledger: 'AUDIT', head: hr.v.seq === 0 ? null : hr.v.headHash, count: hr.v.count });
      else unknown.push('AUDIT_HEAD_UNAVAILABLE');
      const pr = await w.audit.pendingCountOrNull({ excludeKinds: EXPORT_OWN_AUDIT_KINDS }).then((v) => ({ ok: true as const, v }), () => ({ ok: false as const, code: 'AUDIT_PENDING_UNREADABLE' }));
      if ('code' in pr) unknown.push(pr.code); else { auditPending = pr.v; if (pr.v === null) unknown.push('AUDIT_PENDING_UNAVAILABLE'); }
    }
    const mp = await migrationPendingOutcome(w.kv);
    if ('code' in mp) unknown.push(mp.code);
    return { pinnedHeads: heads, pending: { auditPending, migrationPending: 'n' in mp ? mp.n : null }, ...(unknown.length > 0 ? { unknown } : {}) };
  };
}

/** Max entries of a chain segment (the pack validator limit). */
export const CHAIN_SEGMENT_MAX = 1000;
/**
 * R76H: the REAL chain segment of an owner pack: the contiguous live chain entries up to AND INCLUDING the entry the run is linked to (immutable once appended, so the segment cannot change between plan and page).
 * Hash-only entries (the chain stores hashes, not payloads): the verifier checks sequence, predecessor links, declared head/count/root and that the chain link is inside it; the link entry itself is recomputed
 * from the anchor of the pack. At most CHAIN_SEGMENT_MAX entries: a longer chain is cut at its OLD end (`startsAtGenesis` false: TRUNCATED_BEFORE_FIRST_ENTRY, disclosed). Entries older than the 90-day chain retention
 * are gone: the first live entry then has a non-genesis predecessor and `startsAtGenesis` is false. null = the link entry is not (or no longer) in the live chain, or the chain is not contiguous: the section is declared ABSENT.
 */
export function chainSegmentReader(w: Pick<PackCoverageWiring, 'chainEntries' | 'nowMs'>): ((link: { chainIndex: number; entryHash: string }) => Promise<ChainSegmentInput | null | { unavailable: string }>) | undefined {
  const read = w.chainEntries; if (!read) return undefined;
  return async (link) => {
    let live: ReadonlyArray<{ chainIndex: number; previousHash: string; snapshotHash: string; chainHash: string }>;
    try { live = await read(w.nowMs()); } catch { return { unavailable: 'CHAIN_SEGMENT_READ_FAILED' }; }   // a chain that could not be READ is reported as such, not as 'not in the live chain'
    const sorted = [...live].sort((a, b) => a.chainIndex - b.chainIndex);
    const at = sorted.findIndex((e) => e.chainIndex === link.chainIndex && e.chainHash === link.entryHash);
    if (at < 0) return null;
    const upTo = sorted.slice(0, at + 1);
    for (let i = 1; i < upTo.length; i++) if (upTo[i].chainIndex !== upTo[i - 1].chainIndex + 1 || upTo[i].previousHash !== upTo[i - 1].chainHash) return null;
    const entries = upTo.slice(Math.max(0, upTo.length - CHAIN_SEGMENT_MAX)).map((e) => ({ chainIndex: e.chainIndex, previousHash: e.previousHash, snapshotHash: e.snapshotHash, chainHash: e.chainHash }));
    const last = entries[entries.length - 1];
    return { entries, declaredHeadIndex: last.chainIndex, declaredHeadHash: last.chainHash, declaredCount: entries.length, startsAtGenesis: entries[0].chainIndex === 0 && entries[0].previousHash === GENESIS_PREVIOUS_HASH };
  };
}

function installationDigestOutcome(installationId: string): { digest: string } | { code: string } {
  try { return { digest: installationScopeDigest(installationId) }; } catch (digestError) { return { code: errorFields(digestError).errorCode || 'DIGEST_FAILED' }; }
}
export type PackCoverageDepsOutcome = { status: 'READY'; deps: PackCoverageDeps } | { status: 'NO_INSTALLATION' } | { status: 'DIGEST_FAILED'; code: string };
/** Structured form: why no coverage deps exist (no installation id, or the installation digest could not be derived). */
export function packCoverageDepsOutcome(w: PackCoverageWiring, installationId: string | null, scope: ScopeDeclaration): PackCoverageDepsOutcome {
  if (installationId === null) return { status: 'NO_INSTALLATION' };
  const d = installationDigestOutcome(installationId); if ('code' in d) return { status: 'DIGEST_FAILED', code: d.code };
  const deps = createPackCoverageDeps(w, installationId, scope);
  return deps ? { status: 'READY', deps } : { status: 'DIGEST_FAILED', code: 'DEPS_NOT_BUILT' };
}
export function createPackCoverageDeps(w: PackCoverageWiring, installationId: string | null, scope: ScopeDeclaration): PackCoverageDeps | undefined {
  if (installationId === null) return undefined;
  const dg = installationDigestOutcome(installationId); if ('code' in dg) return undefined;   // the structured reason is available from packCoverageDepsOutcome
  const installationDigest = dg.digest;
  // R77 C4: the declared-coverage manifest (format 6) is ALWAYS produced. Signing stays behind ENTERPRISE_SIGNED_EXPORT (default OFF): OFF => explicit UNSIGNED, reason NOT_SIGNED_SIGNING_DISABLED; no key is loaded or created.
  if (!w.enabled()) { const segOff = chainSegmentReader(w); return { installationDigest, scope, heads: packHeadsReader(w), ...(segOff ? { chainSegment: segOff } : {}), unsignedReason: UNSIGNED_REASON_SIGNING_DISABLED }; }
  const keys = w.secrets ? createReceiptKeyStore(w.secrets, w.random) : null;
  const environment = w.signingEnvironment ? w.signingEnvironment() : null;
  const seg = chainSegmentReader(w);
  return {
    installationDigest, scope,
    heads: packHeadsReader(w),
    ...(seg ? { chainSegment: seg } : {}),
    ...(environment ? { signingEnvironment: environment } : { unsignedReason: 'SIGNING_ENVIRONMENT_UNSET' }),
    signingMaterial: async () => { if (!keys || !environment) return null; await keys.prepare(); return await keys.load(); },   // no valid environment label: no key is loaded or created; a key that cannot be READ throws and the export declares SIGNING_KEY_READ_FAILED
    ...(w.keyHistory ? { onKeyUse: async (info) => { const store = w.keyHistory as KeyHistoryStore; await updateKeyHistory(store, (r) => (r.keys.some((k) => k.keyId === info.keyId) ? r : recordActivation(r, info, new Date(w.nowMs()).toISOString(), environment ?? undefined))); } } : {}),
  };
}
export { signingKeyInfo };

/** R76H: what an administrator may see about signing: PUBLIC data only (key id, fingerprint, environment, generation, public history). Never a seed, never an error text from storage. Creates nothing. */
export type SigningState = 'SIGNING_OFF' | 'ENVIRONMENT_UNSET' | 'NO_KEY_YET' | 'KEY_UNREADABLE' | 'READY';
export interface SigningKeyView {
  readonly state: SigningState;
  readonly flagEnabled: boolean;
  readonly environment: SigningEnvironment | null;
  readonly activeKey: { readonly keyId: string; readonly fingerprint: string; readonly fingerprintDisplay: string; readonly generation: number; readonly algorithm: 'Ed25519'; readonly provisioning: 'OWNER_PROVISIONED' | 'APP_GENERATED' } | null;
  readonly history: ReadonlyArray<{ readonly keyId: string; readonly fingerprint: string; readonly generation: number; readonly environment: SigningEnvironment | null; readonly activatedAtUtc: string; readonly retiredAtUtc: string | null; readonly revokedAtUtc: string | null; readonly revocationReason: string | null; readonly revocationStrict: boolean }> | null;
  readonly historyReadable: boolean;
  /** R77: public reason a production label is refused (null otherwise). */
  readonly environmentRefusal: string | null;
  /** R77: the public key history in the format of the offline verifiers' --key-history option (null when unreadable). Public data only. */
  readonly historyExport: { readonly schema: string; readonly keys: unknown[]; readonly fingerprints: string[] } | null;
}
export function createSigningKeyView(w: PackCoverageWiring): () => Promise<SigningKeyView> {
  return async () => {
    const enabled = w.enabled(); const environment = w.signingEnvironment ? w.signingEnvironment() : null;
    const keys = w.secrets ? createReceiptKeyStore(w.secrets, w.random) : null;
    let info: SigningKeyInfo | null = null; let unreadable = false;
    if (keys) { let infoThrew = false; info = await keys.info().catch(() => { infoThrew = true; return null; }); unreadable = infoThrew || keys.readError() !== null; }
    let history: SigningKeyView['history'] = null; let historyReadable = false; let historyExport: SigningKeyView['historyExport'] = null;
    if (w.keyHistory) { try { const r = await w.keyHistory.read(); history = r.keys.map((k) => ({ keyId: k.keyId, fingerprint: k.fingerprint, generation: k.generation, environment: k.environment ?? null, activatedAtUtc: k.activatedAtUtc, retiredAtUtc: k.retiredAtUtc, revokedAtUtc: k.revokedAtUtc, revocationReason: k.revocationReason, revocationStrict: k.revocationStrict })); historyReadable = true; historyExport = exportKeyHistory(r) as SigningKeyView['historyExport']; } catch { history = null; } }
    const state: SigningState = !enabled ? 'SIGNING_OFF' : !environment ? 'ENVIRONMENT_UNSET' : unreadable ? 'KEY_UNREADABLE' : !info ? 'NO_KEY_YET' : 'READY';
    return { state, flagEnabled: enabled, environment, activeKey: info ? { keyId: info.keyId, fingerprint: info.fingerprint, fingerprintDisplay: displayFingerprint(info.fingerprint), generation: info.generation, algorithm: 'Ed25519', provisioning: w.provisioned && w.provisioned() ? 'OWNER_PROVISIONED' : 'APP_GENERATED' } : null, history, historyReadable, environmentRefusal: w.environmentRefusal ? w.environmentRefusal() : null, historyExport };
  };
}

/**
 * R77 B17: administrator key lifecycle (STAGING keys only). Revocation is append-only public history (no secret is read or written); rotation creates the next generation of an APP-GENERATED key and records it at once.
 * Every refusal is a stable code, never a storage error text. The handler (modules/signingKeys.ts) adds the typed-fingerprint confirmation; this port owns the state rules.
 */
export type SigningKeyAdminRefusal = 'SIGNING_OFF' | 'ENVIRONMENT_NOT_STAGING' | 'HISTORY_UNAVAILABLE' | 'KEY_STORE_UNAVAILABLE' | 'UNKNOWN_KEY' | 'KEY_NOT_STAGING' | 'ACTIVE_KEY_ROTATE_FIRST' | 'OWNER_PROVISIONED_KEY_NOT_ROTATABLE' | 'NO_ACTIVE_KEY' | 'FINGERPRINT_MISMATCH' | 'ROTATION_EXHAUSTED' | 'CONTENTION' | 'FAILED';
export type SigningKeyAdminResult<T> = { ok: true; value: T } | { ok: false; code: SigningKeyAdminRefusal };
export interface SigningKeyAdmin {
  /** Fingerprint of the key a confirmation must name, or a refusal. */
  revoke(input: { keyId: string; confirmFingerprint: string; reason: string; strict: boolean }): Promise<SigningKeyAdminResult<{ status: 'REVOKED' | 'ALREADY_REVOKED'; keyId: string; revokedAtUtc: string; strict: boolean }>>;
  rotate(input: { confirmFingerprint: string }): Promise<SigningKeyAdminResult<{ keyId: string; fingerprint: string; generation: number; previousKeyId: string }>>;
}
const normHex = (x: unknown): string => (typeof x === 'string' ? x.replace(/\s+/g, '').toLowerCase() : '');
/** A confirmation names the key by at least 16 leading hex characters of its fingerprint (the card shows 32 in groups). */
export const confirmsFingerprint = (typed: unknown, fingerprint: string): boolean => { const t = normHex(typed); return /^[0-9a-f]{16,64}$/.test(t) && fingerprint.startsWith(t); };
export function createSigningKeyAdmin(w: PackCoverageWiring): SigningKeyAdmin {
  const store = (): KeyHistoryStore | null => (w.keyHistory as KeyHistoryStore | undefined) ?? null;
  return {
    async revoke(i) {
      const h = store(); if (!h) return { ok: false, code: 'HISTORY_UNAVAILABLE' };
      try {
        const rec = await h.read(); const e = rec.keys.find((k) => k.keyId === i.keyId);
        if (!e) return { ok: false, code: 'UNKNOWN_KEY' };
        if (e.environment !== 'staging') return { ok: false, code: 'KEY_NOT_STAGING' };
        if (!confirmsFingerprint(i.confirmFingerprint, e.fingerprint)) return { ok: false, code: 'FINGERPRINT_MISMATCH' };
        const keys = w.secrets ? createReceiptKeyStore(w.secrets, w.random) : null; let active: Awaited<ReturnType<NonNullable<typeof keys>['info']>> | null = null;
        if (keys) { try { active = await keys.info(); } catch { return { ok: false, code: 'KEY_STORE_UNAVAILABLE' }; } }   // fail closed: an unreadable key store cannot prove the key is not the active signer
        if (active && active.keyId === e.keyId && e.revokedAtUtc === null) return { ok: false, code: 'ACTIVE_KEY_ROTATE_FIRST' };   // revoking the key that still signs would make every new export fail verification
        if (e.revokedAtUtc !== null && (!i.strict || e.revocationStrict)) return { ok: true, value: { status: 'ALREADY_REVOKED', keyId: e.keyId, revokedAtUtc: e.revokedAtUtc, strict: e.revocationStrict } };
        const at = new Date(w.nowMs()).toISOString();
        const next = await updateKeyHistory(h, (r) => recordRevocation(r, i.keyId, at, i.reason, i.strict));
        const after = next.keys.find((k) => k.keyId === i.keyId) as NonNullable<typeof e>;
        return { ok: true, value: { status: 'REVOKED', keyId: after.keyId, revokedAtUtc: after.revokedAtUtc as string, strict: after.revocationStrict } };
      } catch (err) { return { ok: false, code: err instanceof Error && err.message === 'KEY_HISTORY_CONTENTION' ? 'CONTENTION' : 'FAILED' }; }
    },
    async rotate(i) {
      if (!w.enabled()) return { ok: false, code: 'SIGNING_OFF' };
      const environment = w.signingEnvironment ? w.signingEnvironment() : null; if (environment !== 'staging') return { ok: false, code: 'ENVIRONMENT_NOT_STAGING' };
      const h = store(); if (!h) return { ok: false, code: 'HISTORY_UNAVAILABLE' };
      if (!w.secrets) return { ok: false, code: 'KEY_STORE_UNAVAILABLE' };
      if (w.provisioned && w.provisioned()) return { ok: false, code: 'OWNER_PROVISIONED_KEY_NOT_ROTATABLE' };
      try {
        const keys = createReceiptKeyStore(w.secrets, w.random); const cur = await keys.info(); if (!cur) return { ok: false, code: keys.readError() ? 'KEY_STORE_UNAVAILABLE' : 'NO_ACTIVE_KEY' };
        if (!confirmsFingerprint(i.confirmFingerprint, cur.fingerprint)) return { ok: false, code: 'FINGERPRINT_MISMATCH' };
        const next = await keys.rotate();
        await updateKeyHistory(h, (r) => (r.keys.some((k) => k.keyId === cur.keyId) ? r : recordActivation(r, cur, new Date(w.nowMs()).toISOString(), 'staging')));   // make sure the retired key is in the history before the new one retires it
        await updateKeyHistory(h, (r) => recordActivation(r, next, new Date(w.nowMs()).toISOString(), 'staging'));
        return { ok: true, value: { keyId: next.keyId, fingerprint: next.fingerprint, generation: next.generation, previousKeyId: cur.keyId } };
      } catch (err) { const m = err instanceof Error ? err.message : ''; return { ok: false, code: m === 'RECEIPT_KEY_ROTATION_EXHAUSTED' ? 'ROTATION_EXHAUSTED' : m === 'KEY_HISTORY_CONTENTION' ? 'CONTENTION' : 'FAILED' }; }
    },
  };
}
