/** Deterministic "briefing due" (campaign recurrence semantics): missed periods give ONE current briefing, never a burst. Pure; the pump decides whether to act. */
import { nextInstanceToCreate, validateRecurrence, type NextInstance, type RecurrenceRule } from '../campaigns/recurrence';

export const defaultBriefingRule = (anchorUtc: string): RecurrenceRule => {
  const v = validateRecurrence({ frequency: 'EVERY_N_DAYS', intervalDays: 7, anchorUtc });
  if (!v.ok) throw new Error('BRIEFING_ANCHOR_INVALID');
  return v.value;
};
export const briefingDue = (rule: RecurrenceRule, nowUtc: string, last: { index: number; createdAtUtc: string } | null): NextInstance => nextInstanceToCreate(rule, 1, nowUtc, last);
