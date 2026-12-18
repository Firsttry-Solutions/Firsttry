/**
 * R77 paid-licensing PREPARATION (owner decisions D14 and the edition and transition decisions of 2026-12): pure data and pure functions, NOTHING IS ACTIVATED. Not imported by any runtime path (a test pins that), so
 * the shipped bundle's behaviour does not change: production manifest.yml stays FREE with no `app.licensing` block, and `DEFAULT_LICENSING_CONFIG` (src/infra/enterprise/licenseRuntime.ts) stays 0 / 0.
 *
 * 1. EDITION TABLE. ONE paid edition now (`PAID`), with extension points for later ones. Only `context.license.active` decides whether anything is paid (entitlement.ts: `capabilitySet` is a marker, never an authority),
 *    so today every active licence is the PAID edition. A later edition is a DATA change: add its id to EDITION_IDS, give it a row in EDITIONS (its paid features and, once the platform's `capabilitySet` strings are
 *    CONFIRMED on a hosted environment, the marker string), and move features between rows. The invariants below keep that safe: every PAID feature belongs to exactly one edition, no FREE feature belongs to any
 *    edition (the free floor can never be sold), and an unrecognised marker maps to no edition (fail closed). No price, no edition name for customers, no public statement lives here.
 * 2. EXISTING-INSTALL TRANSITION PROPOSAL. A CONFIGURABLE config object (default 90 days) built on the EXISTING `LicensingConfig` / `existingFreeInstallTransition` code (assurance/licensing.ts). It is a PROPOSAL: subject to
 *    the platform's written answer on free-to-paid for an existing listing (G1) and to a separate owner approval. It only sets how long administrators of an existing FREE install see the transition notice; it moves no
 *    free-floor feature behind a licence, at any time, for ever (the free floor is never time-limited: `existingFreeInstallTransition` returns freeFeatures ALL_PRESERVED and appBroken false after the period too).
 */
import { FEATURE_IDS, FEATURE_POLICY, type FeatureId } from './capabilityTiers';
import { MAX_LICENSING_PERIOD_MS, validateLicensingConfig, type LicensingConfig } from './assurance/licensing';

// ---- editions ---------------------------------------------------------------------------------------------------------------------------------------------------

/** Extension point: add an id here (and a row in EDITIONS) to introduce an edition later. Exactly one exists today. */
export const EDITION_IDS = ['PAID'] as const;
export type EditionId = typeof EDITION_IDS[number];
export interface EditionRow {
  readonly id: EditionId;
  /** Internal engineering label only: not a customer-facing name, not a price. */
  readonly label: string;
  /** The PAID features this edition unlocks (FeatureId of capabilityTiers). */
  readonly features: readonly FeatureId[];
  /**
   * The platform `capabilitySet` string that marks this edition, ONLY after it is confirmed on a hosted environment (HOSTED_UNVERIFIED today, so null). It selects an edition among ACTIVE licences; it never makes a
   * licence active.
   */
  readonly capabilitySetMarker: string | null;
}
const paidFeatures = (): readonly FeatureId[] => Object.freeze(FEATURE_IDS.filter((f) => FEATURE_POLICY[f].tier === 'PAID'));
export const EDITIONS: Readonly<Record<EditionId, EditionRow>> = Object.freeze({
  PAID: Object.freeze({ id: 'PAID' as const, label: 'paid (the single initial edition)', features: paidFeatures(), capabilitySetMarker: null }),
});

/** The edition of an ACTIVE licence. Any active licence is the single PAID edition today; a recognised marker of a future edition would be consulted first. Never called for an inactive licence. */
export function editionOfActiveLicence(capabilitySet: unknown): EditionId {
  if (typeof capabilitySet === 'string') {
    const m = capabilitySet.trim();
    for (const id of EDITION_IDS) { const row = EDITIONS[id]; if (row.capabilitySetMarker !== null && row.capabilitySetMarker === m) return id; }
  }
  return 'PAID';   // one edition: an absent or unrecognised marker is the paid edition (only `active` decided that the licence is paid at all)
}

/** Violations of the edition invariants over a candidate table (the shipped table is checked by tests; a hostile table is rejected by the same function). Empty = valid. */
export function editionTableViolations(table: Readonly<Record<string, EditionRow>>): string[] {
  const v: string[] = []; const owner = new Map<FeatureId, string>(); const markers = new Set<string>();
  for (const [id, row] of Object.entries(table)) {
    if (row.id !== id) v.push(`ID_MISMATCH:${id}`);
    for (const f of row.features) {
      if (!(FEATURE_IDS as readonly string[]).includes(f)) { v.push(`UNKNOWN_FEATURE:${id}:${f}`); continue; }
      if (FEATURE_POLICY[f].tier !== 'PAID') v.push(`FREE_FEATURE_IN_EDITION:${id}:${f}`);
      const prev = owner.get(f); if (prev !== undefined) v.push(`FEATURE_IN_TWO_EDITIONS:${f}:${prev}:${id}`); else owner.set(f, id);
    }
    if (row.capabilitySetMarker !== null) { if (markers.has(row.capabilitySetMarker)) v.push(`DUPLICATE_MARKER:${row.capabilitySetMarker}`); markers.add(row.capabilitySetMarker); }
  }
  for (const f of FEATURE_IDS) if (FEATURE_POLICY[f].tier === 'PAID' && !owner.has(f)) v.push(`PAID_FEATURE_IN_NO_EDITION:${f}`);
  return v;
}

// ---- existing-install transition (PROPOSAL, not activated) -------------------------------------------------------------------------------------------------------

export const TRANSITION_PROPOSAL_STATUS = 'PROPOSAL_NOT_ACTIVATED' as const;
export const DEFAULT_TRANSITION_NOTICE_DAYS = 90;
const DAY_MS = 86_400_000;
export interface ExistingInstallTransitionProposal {
  readonly status: typeof TRANSITION_PROPOSAL_STATUS;
  /** How long administrators of an existing FREE install see the transition notice. Configurable; default 90. */
  readonly noticeDays: number;
  /** Always true: the platform's written answer on free-to-paid for an existing listing (G1) is outstanding. */
  readonly requiresPlatformConfirmation: true;
  /** Always true: activation needs a separate owner approval. */
  readonly requiresOwnerApproval: true;
  /** Always true: the free floor is never time-limited, before or after the period. */
  readonly freeFloorPermanent: true;
  /** The engine config this proposal maps to (existing `LicensingConfig`); `lapseGraceMs` stays 0 unless the owner sets one separately. */
  readonly licensingConfig: LicensingConfig;
}

/** Builds the proposal config; refuses (never clamps) a value outside 0..365 days or a non-whole number. `lapseGraceDays` defaults to 0 (refuse paid work immediately after a lapse, as the shipped default does). */
export function proposeExistingInstallTransition(input: { noticeDays?: unknown; lapseGraceDays?: unknown } = {}): { ok: true; value: ExistingInstallTransitionProposal } | { ok: false; errors: string[] } {
  const noticeDays = input.noticeDays === undefined ? DEFAULT_TRANSITION_NOTICE_DAYS : input.noticeDays; const lapseGraceDays = input.lapseGraceDays === undefined ? 0 : input.lapseGraceDays;
  const bad = (x: unknown): boolean => typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x * DAY_MS > MAX_LICENSING_PERIOD_MS;
  const errors: string[] = []; if (bad(noticeDays)) errors.push('NOTICE_DAYS_INVALID'); if (bad(lapseGraceDays)) errors.push('LAPSE_GRACE_DAYS_INVALID'); if (errors.length > 0) return { ok: false, errors };
  const cfg = validateLicensingConfig({ lapseGraceMs: (lapseGraceDays as number) * DAY_MS, transitionNoticeMs: (noticeDays as number) * DAY_MS });
  if (cfg.ok === false) return { ok: false, errors: cfg.errors };
  return { ok: true, value: Object.freeze({ status: TRANSITION_PROPOSAL_STATUS, noticeDays: noticeDays as number, requiresPlatformConfirmation: true as const, requiresOwnerApproval: true as const, freeFloorPermanent: true as const, licensingConfig: cfg.value }) };
}

// ---- capability-based edition MAPPING SEAM (UNRATIFIED, INERT) ------------------------------------------------------------------------------------------------------
// Platform facts this encodes (app-editions pages, read 2026-12-13; reference data): editions are two pricing editions of ONE Paid-via-Atlassian Forge app version; the app learns its edition ONLY from
// `license.capabilitySet` ("capabilitystandard", "capabilityadvanced", or null; null = no state transition or old billing, to be treated as the lower edition); editions carry NO separate OAuth scopes or
// manifest (a scope change is a major version needing consent); a downgrade takes effect at the end of the billing period; the entitlement id does not change on an edition switch. Neutral keys only: the
// real tier table is the owner's decision (L16) and nothing here names, prices or claims an edition. Not imported by any runtime path (pinned by a test): nothing is activated.
import { KNOWN_CAPABILITY_SETS } from './entitlement';

export const EDITION_MAPPING_STATUS = 'UNRATIFIED_INERT' as const;
/** Ordered low to high. A higher edition holds every feature of a lower one. */
export const EDITION_KEYS = ['EDITION_BASE', 'EDITION_EXTENDED'] as const;
export type EditionKey = typeof EDITION_KEYS[number];
/** Editions never change the permission set: no per-edition scope, manifest or egress difference exists to model. */
export const EDITIONS_SHARE_ONE_PERMISSION_SET = true as const;
/** Platform marker to neutral key. Only documented strings; anything else (including null) is the LOWEST edition. */
const MARKER_TO_KEY: Readonly<Record<typeof KNOWN_CAPABILITY_SETS[number], EditionKey>> = Object.freeze({ capabilitystandard: 'EDITION_BASE', capabilityadvanced: 'EDITION_EXTENDED' });
/** DEFAULT (inert): every PAID feature sits in the lowest edition, so any active licence holds all paid features exactly as today. The owner moves features up by editing this table once L16 is decided. */
export const FEATURE_EDITION_MAP: Readonly<Partial<Record<FeatureId, EditionKey>>> = Object.freeze(Object.fromEntries(FEATURE_IDS.filter((f) => FEATURE_POLICY[f].tier === 'PAID').map((f) => [f, 'EDITION_BASE' as EditionKey])));

export function editionKeyOfCapabilitySet(capabilitySet: unknown): EditionKey {
  if (typeof capabilitySet === 'string') { const m = capabilitySet.trim().toLowerCase(); if ((KNOWN_CAPABILITY_SETS as readonly string[]).includes(m)) return MARKER_TO_KEY[m as typeof KNOWN_CAPABILITY_SETS[number]]; }
  return 'EDITION_BASE';
}
const rank = (k: EditionKey): number => EDITION_KEYS.indexOf(k);

/** Violations of a candidate mapping: a FREE feature in it (the free floor is never sold), a PAID feature missing, an unknown feature or key. Empty = valid. */
export function editionMappingViolations(map: Readonly<Record<string, string | undefined>>): string[] {
  const v: string[] = [];
  for (const [f, k] of Object.entries(map)) {
    if (!(FEATURE_IDS as readonly string[]).includes(f)) { v.push(`UNKNOWN_FEATURE:${f}`); continue; }
    if (FEATURE_POLICY[f as FeatureId].tier !== 'PAID') v.push(`FREE_FEATURE_IN_MAPPING:${f}`);
    if (k === undefined || !(EDITION_KEYS as readonly string[]).includes(k)) v.push(`UNKNOWN_EDITION_KEY:${f}:${String(k)}`);
  }
  for (const f of FEATURE_IDS) if (FEATURE_POLICY[f].tier === 'PAID' && map[f] === undefined) v.push(`PAID_FEATURE_UNMAPPED:${f}`);
  return v;
}

/**
 * Edition-aware availability. `licenceActive` MUST come from the existing entitlement engine (`paidFeaturesAllowed`): only `active` makes anything paid; `capabilitySet` only selects among active licences.
 * A FREE feature (evidence read, export, offline verification, deletion, manual collection) is available in EVERY state and edition: an expired, inactive, downgraded or unrecognised entitlement never locks
 * a customer out of their stored evidence.
 */
export function featureAvailableForEdition(feature: FeatureId, licenceActive: boolean, capabilitySet: unknown, map: Readonly<Partial<Record<FeatureId, EditionKey>>> = FEATURE_EDITION_MAP): boolean {
  if (FEATURE_POLICY[feature].tier === 'FREE') return true;
  if (licenceActive !== true) return false;
  const need = map[feature]; if (need === undefined) return false;   // an unmapped paid feature is refused (fail closed), never granted
  return rank(editionKeyOfCapabilitySet(capabilitySet)) >= rank(need);
}
