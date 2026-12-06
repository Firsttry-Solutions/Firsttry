/**
 * Campaign templates: versioned and IMMUTABLE. A template version is stored create-only under a key derived from (templateId, version) and carries a
 * content hash; a campaign embeds the template body and the hash, so a later "edit" can only be a new version and a stored campaign can never be
 * re-pointed at changed text. Immutability is enforced from creation (stricter than "once used"): changing anything requires a new version number.
 */
import { compileStrict, contentHashOf, fail, cloneJson, deepFreeze, type Validation } from '../canonical';
import { containsDirectIdentifier } from '../actorRef';
import { DECISION_OUTCOMES, type DecisionOutcome } from './types';
import { validateRecurrence, type RecurrenceRule } from './recurrence';

export const COVERAGE_REQUIREMENTS = ['ALL_ITEMS_REVIEWABLE', 'REPORT_NOT_REVIEWABLE'] as const;
export type CoverageRequirement = typeof COVERAGE_REQUIREMENTS[number];

export interface CompletionCriteria {
  /** Outcomes that count as a finished review of an item. DEFER is not in the default set: a deferral is not a completed review. */
  readonly acceptableOutcomes: readonly DecisionOutcome[];
  readonly requireApproval: boolean;
  /** ALL_ITEMS_REVIEWABLE: any NOT_REVIEWABLE item blocks completion (the campaign must be revised on sufficient evidence or cancelled). REPORT_NOT_REVIEWABLE: they are listed and do not block. */
  readonly coverageRequirement: CoverageRequirement;
  readonly minimumReviewableItems: number;
}
export interface CampaignTemplate {
  readonly templateId: string; readonly version: number; readonly name: string;
  readonly dueOffsetDays: number;
  /** Permit an administrator to assign an item to themselves. Off by default (single-administrator policy is an open owner decision); when on, the item carries a permanent SINGLE_ADMIN_SELF_ASSIGNED flag. */
  readonly allowSelfAssignment: boolean;
  readonly completion: CompletionCriteria;
  readonly recurrence: RecurrenceRule | null;
}

const check = compileStrict({
  type: 'object', additionalProperties: false, required: ['templateId', 'version', 'name', 'dueOffsetDays', 'allowSelfAssignment', 'completion', 'recurrence'],
  properties: {
    templateId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{2,47}$' }, version: { type: 'integer', minimum: 1, maximum: 9999 },
    name: { type: 'string', minLength: 1, maxLength: 120 }, dueOffsetDays: { type: 'integer', minimum: 1, maximum: 366 }, allowSelfAssignment: { type: 'boolean' },
    completion: { type: 'object', additionalProperties: false, required: ['acceptableOutcomes', 'requireApproval', 'coverageRequirement', 'minimumReviewableItems'], properties: {
      acceptableOutcomes: { type: 'array', minItems: 1, maxItems: DECISION_OUTCOMES.length, items: { enum: [...DECISION_OUTCOMES] } },
      requireApproval: { type: 'boolean' }, coverageRequirement: { enum: [...COVERAGE_REQUIREMENTS] }, minimumReviewableItems: { type: 'integer', minimum: 1, maximum: 1000 },
    } },
    recurrence: { anyOf: [{ type: 'null' }, { type: 'object' }] },
  },
});

export function validateTemplate(input: unknown): Validation<CampaignTemplate> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('TEMPLATE_INVALID_SHAPE');
  const errors = check(input);
  if (errors.length > 0) return fail(...errors);
  const t = cloneJson(input) as CampaignTemplate;
  if (containsDirectIdentifier(t.name)) return fail('TEMPLATE_NAME_CONTAINS_IDENTIFIER');
  const out = [...new Set(t.completion.acceptableOutcomes)].sort();
  let rec: RecurrenceRule | null = null;
  if (t.recurrence !== null) { const r = validateRecurrence(t.recurrence); if (!r.ok) return fail(...r.errors); rec = r.value; }
  return { ok: true, value: deepFreeze({ ...t, completion: { ...t.completion, acceptableOutcomes: out as DecisionOutcome[] }, recurrence: rec }) };
}

/** Hash of the validated template body: what a campaign commits to. */
export const templateHashOf = (t: CampaignTemplate): string => contentHashOf(t);

/** Does the template text a campaign embeds still hash to the hash it recorded? (tamper / silent edit detection) */
export function verifyTemplateIntegrity(template: unknown, recordedHash: unknown): { ok: boolean; code: string | null } {
  const v = validateTemplate(template);
  if (!v.ok) return { ok: false, code: 'TEMPLATE_INVALID' };
  return templateHashOf(v.value) === recordedHash ? { ok: true, code: null } : { ok: false, code: 'TEMPLATE_HASH_MISMATCH' };
}
