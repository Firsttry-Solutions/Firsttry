/**
 * Management briefing model (pure). GENERATION produces an immutable, content-hashed Briefing; DISTRIBUTION is a separate port (delivery.ts) that has no
 * implementation here. Every statement carries evidence references (record id + content hash); every section states what its evidence does not cover.
 */
import type { Capability } from '../sharedContracts';
import type { RoleSlot } from '../assurance/authorize';

export const BRIEFING_SCHEMA = 'firsttry-briefing/1';
export const SECTION_IDS = ['WHAT_CHANGED', 'WHAT_MATTERS_NOW', 'HANDLED_AUTOMATICALLY', 'UNRESOLVED', 'NEEDS_HUMAN_AUTHORITY', 'AWAITING_INDEPENDENT_VERIFICATION'] as const;
export type SectionId = typeof SECTION_IDS[number];
export type SectionStatus = 'OK' | 'NOT_AVAILABLE' | 'NOT_INCLUDED_FOR_AUDIENCE';

export interface RecordRef { readonly recordId: string; readonly contentHash: string }
/** The scope a statement needs from a VIEWER: the capability that governs its source and the project it concerns (null: not project-bound). Checked again at every view and download. */
export interface StatementScope { readonly capability: Capability; readonly projectId: string | null }
export interface Statement { readonly id: string; readonly text: string; readonly roleSlot: RoleSlot | null; readonly evidence: readonly RecordRef[]; readonly scope: StatementScope }
export interface BriefingSection {
  readonly id: SectionId; readonly title: string; readonly status: SectionStatus;
  /** Present only for NOT_AVAILABLE: never zero, never an all-clear. */
  readonly notAvailableText: string | null;
  readonly statements: readonly Statement[];
  /** Items that exist but are not listed (cap or size bound); never silent. `pagedExports` names the paged export lists that hold them by record id. */
  readonly notShown: number;
  readonly pagedExports: readonly string[];
  /** What the evidence behind this section does NOT cover (always non-empty). */
  readonly notCovered: readonly string[];
}
/** The audience the briefing was made for. `capabilities` are the capabilities the central decision ALLOWED for it: opening needs all of them. */
export interface Audience { readonly kind: 'ADMIN' | 'ROLE_SLOT'; readonly roleSlot: RoleSlot | null; readonly capabilities: readonly Capability[] }
export interface Briefing {
  readonly schema: typeof BRIEFING_SCHEMA;
  readonly briefingId: string;
  readonly audienceKey: string;
  readonly audience: Audience;
  /** 1 for the first briefing of an audience, previous + 1 afterwards. */
  readonly version: number;
  readonly periodIndex: number;
  readonly generatedAtUtc: string;
  readonly previous: { readonly briefingId: string; readonly contentHash: string } | null;
  readonly sections: readonly BriefingSection[];
  readonly contentHash: string;
}
