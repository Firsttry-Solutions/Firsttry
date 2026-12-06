/**
 * Lane 5 / resolver classification table (DATA). Every `resolver.define('<key>', ...)` in the app must have exactly one row here; the enumeration test
 * (tests/domain/enterprise/assurance/resolverEnumeration.test.ts) parses src/gadget-resolver.ts and fails when a key is missing from this table, when a
 * row names a key that no longer exists, or when the wrapper used in the source does not match the classification.
 *
 *   PUBLIC_NON_SENSITIVE  wrapper `safeResolver`: callable by any user who can open the app. Must return nothing that Jira shows only to administrators.
 *   ADMIN                 wrapper `adminOnly`: the invoking user must hold the Jira ADMINISTER permission (free-floor operations stay in this class).
 *   ADMIN_LICENSED        wrapper `licensedAdminOnly`: administrator first, then a license (r63 3.2). No such wrapper is registered yet; the first paid
 *                         resolver is added by the integration owner together with its row here.
 *
 * This table encodes the CURRENT source. It does not fix anything: the corrective release branch gates the evidence-bearing read resolvers separately.
 * `expectedToMoveTo: 'ADMIN'` marks the keys that are PUBLIC_NON_SENSITIVE today but carry evidence-derived data and are expected to become ADMIN; the
 * enumeration test accepts either wrapper for those keys so that the corrective release can land without this lane changing, and it prints which state
 * the source is in. A key that is NOT in the move list must match its class exactly.
 */
export const RESOLVER_CLASSES = ['PUBLIC_NON_SENSITIVE', 'ADMIN', 'ADMIN_LICENSED'] as const;
export type ResolverClass = typeof RESOLVER_CLASSES[number];
export const RESOLVER_WRAPPERS = ['safeResolver', 'adminOnly', 'licensedAdminOnly'] as const;
export type ResolverWrapper = typeof RESOLVER_WRAPPERS[number];

export interface ResolverClassification {
  readonly key: string;
  readonly classification: ResolverClass;
  /** Wrapper the CURRENT source uses for the key. */
  readonly wrapper: ResolverWrapper;
  /** Set only for keys expected to be gated as ADMIN by the corrective release. */
  readonly expectedToMoveTo: 'ADMIN' | null;
  /** Gate inside the handler body when the wrapper alone does not gate (informational; verified by reading the source, not by the enumeration test). */
  readonly innerGate: string | null;
  readonly basis: string;
}

const row = (key: string, classification: ResolverClass, wrapper: ResolverWrapper, expectedToMoveTo: 'ADMIN' | null, innerGate: string | null, basis: string): ResolverClassification =>
  Object.freeze({ key, classification, wrapper, expectedToMoveTo, innerGate, basis });

const MOVE = 'Evidence-derived read served without an administrator wrapper; the corrective release branch gates evidence-bearing reads (not duplicated here).';

export const RESOLVER_CLASSIFICATION: readonly ResolverClassification[] = Object.freeze([
  // ---- safeResolver today: public-looking keys ------------------------------------------------------------------------------------------------------
  row('getBuildInfo', 'PUBLIC_NON_SENSITIVE', 'safeResolver', null, null, 'Build identity (version, sha, time); no tenant data.'),
  row('getBackendBuildIdentity', 'PUBLIC_NON_SENSITIVE', 'safeResolver', null, null, 'Backend build identity marker; no tenant data.'),
  row('ping', 'PUBLIC_NON_SENSITIVE', 'safeResolver', null, null, 'Liveness; static response.'),
  row('ft_uiLogRelay_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', null, null, 'Relays UI log markers to the backend log; returns { ok }; reads no tenant data (the relayed text is client-supplied and must not be trusted).'),
  row('ft_getTrustPanelProof_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', null, null, 'Trust panel data classified from the source comment (ECL-5); payload not re-verified here (UNVERIFIED).'),
  row('getStatusSnapshot', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', null, `Gadget-load status read of the stored snapshot. ${MOVE}`),
  row('getSnapshotVariant', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', null, `Reads a stored snapshot by variant (latest or seed). ${MOVE}`),
  row('getDashboardSnapshotV1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', null, `Dashboard snapshot contract. ${MOVE}`),
  row('ft_getDashboardState_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', 'RUN_ACCESS_REVIEW and EXPORT_PHASE1_PACK call isJiraAdmin in the handler; the evidence summary, history and comparison are withheld from non-administrators', `Dashboard state and action router. ${MOVE}`),
  row('ft_getRuntimeProof_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', 'documented admin-only in the handler (isJiraAdmin)', `Runtime proof. ${MOVE}`),
  row('ft_getEnterpriseGovernanceState_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', null, `Enterprise governance aggregate. ${MOVE}`),
  row('ft_getEnterpriseSellabilityPanels_v1', 'PUBLIC_NON_SENSITIVE', 'safeResolver', 'ADMIN', 'tenant identity from the invocation context only (fails closed without it)', `Enterprise panels built from tenant data. ${MOVE}`),
  // ---- adminOnly today ---------------------------------------------------------------------------------------------------------------------------------
  row('refreshNow', 'ADMIN', 'adminOnly', null, null, 'Triggers a collection (free floor: manual collection).'),
  row('exportTrustSnapshot', 'ADMIN', 'adminOnly', null, null, 'Exports a snapshot (free floor).'),
  row('debugSnapshotState', 'ADMIN', 'adminOnly', null, null, 'Diagnostic read of snapshot state.'),
  row('getSnapshotDebug', 'ADMIN', 'adminOnly', null, null, 'Diagnostic read of a snapshot.'),
  row('ensureFirstSnapshot', 'ADMIN', 'adminOnly', null, null, 'Creates the first snapshot (collection).'),
  row('probe', 'ADMIN', 'adminOnly', null, null, 'Diagnostic probe.'),
  row('ft_deleteSnapshots_v1', 'ADMIN', 'adminOnly', null, null, 'Deletion of stored evidence (free floor, DPA obligation: never paywalled).'),
  row('ft_setUiBuildSha_v1', 'ADMIN', 'adminOnly', null, null, 'Writes the UI build identity marker.'),
  row('ft_contractProof_dashEnvelope_v1', 'ADMIN', 'adminOnly', null, null, 'Contract proof of the dashboard envelope.'),
  row('ft_getInstallMarker_v1', 'ADMIN', 'adminOnly', null, null, 'Reads the install marker from storage.'),
  row('ft_getSnapshotAnchor_v1', 'ADMIN', 'adminOnly', null, null, 'Reads the snapshot anchor from storage.'),
  row('getMonitoringConfig', 'ADMIN', 'adminOnly', null, null, 'Reads monitoring configuration (existing free configuration surface).'),
  row('saveMonitoringConfig', 'ADMIN', 'adminOnly', null, null, 'Writes monitoring configuration (existing free configuration surface).'),
  row('ft_smokeIdentity_v1', 'ADMIN', 'adminOnly', null, null, 'Backend build identity for UI coherence checks.'),
]);

export const classificationFor = (key: string): ResolverClassification | null => RESOLVER_CLASSIFICATION.find((r) => r.key === key) ?? null;
export const EXPECTED_TO_MOVE_TO_ADMIN: readonly string[] = Object.freeze(RESOLVER_CLASSIFICATION.filter((r) => r.expectedToMoveTo === 'ADMIN').map((r) => r.key));

/** The wrapper names a classification accepts in source. A moving key accepts the public wrapper (today) and the admin wrapper (after the corrective release). */
export function acceptedWrappers(r: ResolverClassification): readonly ResolverWrapper[] {
  const base: ResolverWrapper = r.classification === 'PUBLIC_NON_SENSITIVE' ? 'safeResolver' : r.classification === 'ADMIN' ? 'adminOnly' : 'licensedAdminOnly';
  return r.expectedToMoveTo === 'ADMIN' ? [base, 'adminOnly'] : [base];
}

// ---- R66: enterprise modules are covered automatically ------------------------------------------------------------------------------------------------
/** A row derived from a registered enterprise module (resolvers/enterprise/registry.ts `enterpriseClassificationRows`). */
export interface EnterpriseKeyRow { readonly key: string; readonly classification: Extract<ResolverClass, 'ADMIN' | 'ADMIN_LICENSED'>; readonly wrapper: 'adminOnly' | 'licensedAdminOnly'; readonly capability: string; readonly module: string }

/**
 * The shipped table plus one row per enterprise module key. Enterprise keys are never hand-added to RESOLVER_CLASSIFICATION: they are registered through
 * `registerEnterpriseModules`, which refuses an unclassified key, so the module's own classification map IS the row and this function derives it. A key that is
 * already in the shipped table, or listed twice, is a collision and throws (the registry rejects the same cases at registration time).
 */
export function combinedClassification(enterprise: readonly EnterpriseKeyRow[]): readonly ResolverClassification[] {
  const seen = new Set(RESOLVER_CLASSIFICATION.map((r) => r.key));
  const rows: ResolverClassification[] = [...RESOLVER_CLASSIFICATION];
  for (const e of enterprise) {
    if (seen.has(e.key)) throw new Error(`RESOLVER_KEY_COLLISION:${e.key}`);
    seen.add(e.key);
    rows.push(row(e.key, e.classification, e.wrapper, null, null, `Enterprise module ${e.module}, capability ${e.capability}; classified by the module and registered through registerEnterpriseModules (not by a hand-edited row).`));
  }
  return Object.freeze(rows);
}
