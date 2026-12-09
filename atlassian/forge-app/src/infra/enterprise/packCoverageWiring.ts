/**
 * R76G integration: composition of the format 6 PackCoverageDeps of the PRODUCTION export path. No Forge import (the secret storage, KvStore and audit store are injected).
 *
 *  - installation digest: installationScopeDigest(installationId) (never an account id or a site URL);
 *  - scope: supplied by the caller (owner / administrator export: every class, every project, every campaign; a delegated extract has its own scope);
 *  - signing material: the receipt key store (Forge secret generations). Signing is behind the ENTERPRISE_SIGNED_EXPORT flag (default OFF, owner action): with the flag OFF this function returns
 *    undefined and the export stays the disclosed format 5. With the flag ON and no usable key the pack is the explicit UNSIGNED format 6 (reason SIGNING_KEY_UNAVAILABLE), never silently format 5;
 *  - pinned heads / pending counts: the audit trail head and pending-intent count, the pending identity transformation certificates (UNKNOWN is null, never 0).
 */
import { installationScopeDigest } from '../../domain/enterprise/attributionBinding';
import { KEY_FAMILIES, auditHeadKey } from '../../domain/enterprise/storageKeys';
import { recordActivation } from '../../domain/enterprise/keyHistory';
import type { PinnedHead, PendingCounts, ScopeDeclaration } from '../../domain/enterprise/reporting/packCoverage';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { PackCoverageDeps } from './exportSource';
import { createReceiptKeyStore } from './receiptSigningKey';
import { updateKeyHistory, type KeyHistoryStore } from './keyHistoryStore';
import type { SecretPort } from './installSecret';
import type { RandomPort } from './sealer';
import type { AuditStore } from './auditStore';
import { signingKeyInfo } from '../../domain/enterprise/receiptSignature';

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
}

export const ADMIN_SCOPE_DECLARATION: ScopeDeclaration = Object.freeze({ classes: Object.freeze(['SNAPSHOTS', 'PACKS', 'AUDIT_HISTORY', 'REMEDIATION_HISTORY']) as readonly string[], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null });

async function migrationPending(kv: KvStore): Promise<number | null> {
  try {
    let cursor: string | null = null; let n = 0;
    do {
      const page = await kv.list(KEY_FAMILIES.TRANSFORM_CERT.prefix, cursor, 100);
      for (const k of page.keys) { const raw = await kv.get(k); const o = typeof raw === 'string' ? JSON.parse(raw) : raw; if (!o || (o as { state?: string }).state !== 'COMPLETE') n++; }
      cursor = page.nextCursor ?? null;
    } while (cursor !== null);
    return n;
  } catch { return null; }
}

/** Heads and pending counts of THIS moment (the export source reads them before and after the build set and retries or fails on a change). */
/** The audit events an export session itself causes (its own mandatory intent / event): they are not pending operations OF THE EVIDENCE and must not make the plan differ between open and page. */
export const EXPORT_OWN_AUDIT_KINDS: readonly string[] = Object.freeze(['EVIDENCE_EXPORT_OPENED', 'DELEGATION_USED_EXPORT']);
export function packHeadsReader(w: Pick<PackCoverageWiring, 'kv' | 'audit'>): (ctx?: { periodEndUtc: string }) => Promise<{ pinnedHeads: readonly PinnedHead[]; pending: PendingCounts }> {
  return async (ctx) => {
    const heads: PinnedHead[] = [];
    let auditPending: number | null = null;
    if (w.audit) {
      const h = await (ctx ? w.audit.headAsOf(ctx.periodEndUtc) : w.audit.head()).catch(() => null);
      if (h) heads.push({ ledger: 'AUDIT', head: h.seq === 0 ? null : h.headHash, count: h.count });
      auditPending = await w.audit.pendingCountOrNull({ excludeKinds: EXPORT_OWN_AUDIT_KINDS }).catch(() => null);
    }
    return { pinnedHeads: heads, pending: { auditPending, migrationPending: await migrationPending(w.kv) } };
  };
}

export function createPackCoverageDeps(w: PackCoverageWiring, installationId: string | null, scope: ScopeDeclaration): PackCoverageDeps | undefined {
  if (!w.enabled()) return undefined;
  if (installationId === null) return undefined;
  let installationDigest: string; try { installationDigest = installationScopeDigest(installationId); } catch { return undefined; }
  const keys = w.secrets ? createReceiptKeyStore(w.secrets, w.random) : null;
  return {
    installationDigest, scope,
    heads: packHeadsReader(w),
    signingMaterial: async () => { if (!keys) return null; try { await keys.prepare(); return await keys.load(); } catch { return null; } },
    ...(w.keyHistory ? { onKeyUse: async (info) => { const store = w.keyHistory as KeyHistoryStore; await updateKeyHistory(store, (r) => (r.keys.some((k) => k.keyId === info.keyId) ? r : recordActivation(r, info, new Date(w.nowMs()).toISOString()))); } } : {}),
  };
}
export { signingKeyInfo };
