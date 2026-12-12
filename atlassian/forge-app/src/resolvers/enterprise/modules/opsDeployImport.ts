/**
 * opsDeployImportModule (R77 OPS-DEPLOY): the three administrator keys that let the deployment journey RECEIVE another site's signed snapshot.
 *   ft_opsDeployImport_v1        import ONE sealed snapshot document (size-bounded, schema-validated, verified against the OWNER-configured source tenant and trust policy; default-deny: without them REFUSED)
 *   ft_opsDeployImports_v1       list the imports with their provenance (source tenant ref hash, signature format, generation authentication, signer, standing, collection and expiry times); read-only
 *   ft_opsDeployImportRevoke_v1  revoke (delete) one import; a revoked snapshot id cannot be imported again until its tombstone expires
 * An import is PROVENANCE, never authority: it is stored in its own family (IMPORTED_SOURCE), bound to the SOURCE tenant, so this installation's own restore engine refuses it (SNAPSHOT_CROSS_TENANT) and the deployment
 * engine reads it only as the read-only source view. The trust policy and source tenant come from the owner's configuration (variant overlay); nothing here ships or activates a signing key or a trust source.
 * DEFAULT OFF, NOT WIRED in production (`deps.opsDeployImport` is never set by the Forge shell): every key answers ENTERPRISE_ADAPTER_NOT_WIRED. The import needs the same flag as the deployment journey; list and revoke never do (erasure must always be possible).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { writeFlagEnabled } from '../../../domain/enterprise/writes/writePort';
import { WRITE_FLAG_TARGET_CHANGE } from '../../../domain/enterprise/writes/targetChange';
import { importConfigured, parseImportText, verifyImport, viewOfImport, type ImportConfig } from '../../../domain/enterprise/writes/importedSource';
import { scopeDigestOf } from '../../../domain/enterprise/auditEvent';
import type { ImportedSourceStore } from '../../../infra/enterprise/importedSourceStore';
import { bad, contextOf, ok, payloadOf, str, type LapseClass } from './journeyKit';

export interface DeployImportWiring { readonly store: ImportedSourceStore; /** the owner's configuration; undefined = not configured (default-deny) */ readonly config: () => ImportConfig | undefined }
export const IMPORT_COPY = Object.freeze({
  provenance: 'An imported snapshot proves what the SOURCE configuration was, as signed by a key the owner trusts. It authorises nothing on this site and cannot be restored here: this site\'s own restore refuses it.',
  expiry: 'An import expires with the source snapshot\'s own maximum age (never later than 7 days after the import) and can be revoked at any time.',
});
const REF16 = /^[0-9a-f]{16}$/; const SNAP = /^snap_[0-9a-f]{8,64}$/;
const wiring = (call: EnterpriseCall): DeployImportWiring | undefined => (call.deps as unknown as { opsDeployImport?: DeployImportWiring }).opsDeployImport;
type Fn = (p: Record<string, unknown>, w: DeployImportWiring, call: EnterpriseCall) => Promise<unknown>;
const run = (allowed: readonly string[], fn: Fn): EnterpriseHandler => async (request, call) => {
  const w = wiring(call); if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
  const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED'); if (!ctx.administrator) return bad(call, 'ADMIN_REQUIRED');
  try { return await fn(p, w, call); } catch (e) { void e; return bad(call, 'IMPORT_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }
};
const scopeOf = (w: DeployImportWiring, p: Record<string, unknown>): string | null => {
  const given = str(p.sourceTenantRef); if (given !== '') return REF16.test(given) ? given : null;
  const c = w.config(); return c && importConfigured(c) ? scopeDigestOf(c.sourceTenantId) : null;
};
const K = { imp: 'ft_opsDeployImport_v1', list: 'ft_opsDeployImports_v1', revoke: 'ft_opsDeployImportRevoke_v1' } as const;
export const opsDeployImportModule: EnterpriseResolverModule = {
  name: 'ops-deploy-import',
  resolvers: {
    [K.imp]: run(['document'], async (p, w, call) => {
      if (!writeFlagEnabled(call.deps.flagEnv?.() ?? {}, WRITE_FLAG_TARGET_CHANGE)) return bad(call, 'WRITE_DISABLED');
      const t = parseImportText(p.document); if ('code' in t) return bad(call, t.code, t.detail ? [t.detail] : []);
      const v = verifyImport({ doc: t.doc, config: w.config(), nowMs: call.deps.clock.nowMs() }); if ('code' in v) return bad(call, v.code, v.detail ? [v.detail.slice(0, 80)] : [], { note: 'Nothing was stored.' });
      const r = await w.store.put(v.record);
      if (r.status !== 'CREATED') return bad(call, r.status === 'REPLAY' ? 'IMPORT_REPLAY' : r.status === 'REVOKED' ? 'IMPORT_REVOKED' : r.status === 'QUOTA_REACHED' ? 'IMPORT_QUOTA_REACHED' : r.status === 'TOO_LARGE' ? 'IMPORT_TOO_LARGE' : 'IMPORT_STORE_UNAVAILABLE', [], { note: 'Nothing was stored or changed.' });
      return ok(call, { imported: viewOfImport(v.record, call.deps.clock.nowMs()), copy: IMPORT_COPY });
    }),
    [K.list]: run(['sourceTenantRef'], async (p, w, call) => {
      const c = w.config(); const configured = importConfigured(c); const scope = scopeOf(w, p);
      const base = { configured, copy: IMPORT_COPY, ...(configured ? { sourceTenantRef: scopeDigestOf((c as ImportConfig).sourceTenantId).slice(0, 16) } : {}) };
      if (scope === null) return ok(call, { ...base, imports: [], note: configured ? 'The source reference is invalid.' : 'No source tenant and trust policy are configured by the owner: every import is refused.' });
      const l = await w.store.list(scope); if (l.status !== 'OK') return bad(call, 'IMPORT_STORE_UNAVAILABLE');
      const now = call.deps.clock.nowMs(); return ok(call, { ...base, imports: l.records.map((r) => viewOfImport(r, now)), invalid: l.invalid });
    }),
    [K.revoke]: run(['snapshotId', 'sourceTenantRef'], async (p, w, call) => {
      const id = str(p.snapshotId); if (!SNAP.test(id)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
      const scope = scopeOf(w, p); if (scope === null) return bad(call, 'REQUEST_INVALID', ['SOURCE_TENANT_REF_REQUIRED']);
      const r = await w.store.revoke(scope, id);
      if (r.status === 'NOT_FOUND') return bad(call, 'IMPORT_NOT_FOUND'); if (r.status === 'ERROR') return bad(call, 'IMPORT_STORE_UNAVAILABLE', [], { note: 'The revocation could not be confirmed; check the list.' });
      return ok(call, { revoked: id });
    }),
  },
  classification: {
    [K.imp]: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, [K.list]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, [K.revoke]: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
export const OPS_DEPLOY_IMPORT_LAPSE_CLASS: Readonly<Record<string, LapseClass>> = Object.freeze({ [K.imp]: 'NEW_PAID_WORK', [K.list]: 'EVIDENCE_ACCESS', [K.revoke]: 'FREE_FLOOR' });
