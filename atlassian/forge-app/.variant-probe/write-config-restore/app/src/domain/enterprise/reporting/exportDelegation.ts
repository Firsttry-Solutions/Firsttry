/**
 * R76: delegated (non-administrator) evidence export: configuration and acceptance status. PURE constants, no I/O.
 *
 * `EXPORT_DELEGATION_ENABLED` is the production switch and is FALSE: export stays ADMINISTRATOR-ONLY (registry class ADMIN, capability EXPORT_EVIDENCE verified-admin only).
 * With it false, `assembleHistoryInput` DENIES any exporter that is not an administrator even if a central decision allowed EXPORT_EVIDENCE. It must not be flipped
 * until every item of docs/enterprise/DELEGATED_EXPORT_ACCEPTANCE.md is PASS (including the items that need registry / shared-contract changes outside this slice).
 *
 * The role that carries a delegated export is AUDITOR (same slot as VIEW_CAMPAIGNS / VIEW_AUDIT_HISTORY). This table is DELIBERATELY NOT merged into
 * sharedContracts DELEGATED_CAPABILITY_ROLE yet: doing so would change production authorisation for every consumer of that table.
 */
import type { AuthRoleSlot } from '../sharedContracts';

export const EXPORT_DELEGATION_ENABLED = false;
export const DELEGATED_EXPORT_ROLE: AuthRoleSlot = 'AUDITOR';
