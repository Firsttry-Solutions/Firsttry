/** Pure, read-only guidance for the existing collection job status DTO.
 * This is presentation guidance, never an authorisation decision or assurance claim.
 * A committed collection is not proof that all Jira data was assessed.
 */
export interface JobGuidanceInput {
  readonly state: string;
  readonly terminal: boolean;
  readonly terminalReason: string | null;
  readonly resumeAfterMs: number | null;
  readonly deadlineAtMs: number;
}

export interface JobGuidance {
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly nextStep: string;
  readonly nextEligibleAtMs: number | null;
}

const validTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000;
const TERMINAL_STATES: readonly string[] = Object.freeze(['PARTIAL', 'FAILED', 'COMMITTED', 'ABANDONED']);
const ACTIVE_STATES: readonly string[] = Object.freeze(['QUEUED', 'RUNNING', 'CHECKPOINTED', 'WAITING_QUOTA', 'RETRYING']);
const result = (code: string, title: string, detail: string, nextStep: string, nextEligibleAtMs: number | null = null): JobGuidance => ({ code, title, detail, nextStep, nextEligibleAtMs });
const unknown = () => result('STATUS_UNVERIFIED', 'Collection status unavailable', 'The reported collection status is inconsistent or unsupported. No completion or recovery claim can be made.', 'Refresh collection status; if the problem persists, contact support.');

export function buildJobGuidance(input: JobGuidanceInput, nowMs: number): JobGuidance {
  if (!input || !validTime(nowMs) || !validTime(input.deadlineAtMs)) return unknown();
  const { state, terminal, terminalReason, resumeAfterMs, deadlineAtMs } = input;
  if (!TERMINAL_STATES.includes(state) && !ACTIVE_STATES.includes(state)) return unknown();
  if (terminal !== TERMINAL_STATES.includes(state)) return unknown();
  if (terminal ? typeof terminalReason !== 'string' || terminalReason.length === 0 : terminalReason !== null) return unknown();
  if (resumeAfterMs !== null && !validTime(resumeAfterMs)) return unknown();
  if ((state === 'WAITING_QUOTA' || state === 'RETRYING') && resumeAfterMs === null) return unknown();
  if (terminal && resumeAfterMs !== null) return unknown();
  if (!terminal && nowMs >= deadlineAtMs) return result('DEADLINE_REACHED', 'Collection deadline reached', 'The last reported state was active, but its deadline has passed. A final outcome has not been established.', 'Refresh status before starting another collection.');
  const next = resumeAfterMs !== null && resumeAfterMs > nowMs ? resumeAfterMs : null;
  switch (state) {
    case 'QUEUED': return result('QUEUED', 'Collection queued', 'The job is queued; evidence collection is not yet established as complete.', 'Check collection status. Do not start a duplicate job.', next);
    case 'RUNNING': return result('RUNNING', 'Collection in progress', 'The job is reported as running. Results are not final.', 'Check progress and dataset coverage; avoid starting another job.');
    case 'CHECKPOINTED': return result('CHECKPOINTED', 'Collection checkpointed', 'The job reached a checkpoint. Further processing and publication are not yet confirmed.', 'Check status for continuation; do not treat the checkpoint as a finished assessment.');
    case 'WAITING_QUOTA': return result('WAITING_QUOTA', 'Waiting for Jira API capacity', 'The job is waiting for its next eligible attempt. That time is not a guarantee of resumption or completion.', 'Check status after the eligible time; avoid duplicate collection.', next);
    case 'RETRYING': return result('RETRYING', 'Collection retry pending', 'A retry was recorded. Recovery and publication are not yet confirmed.', 'Check status after the eligible time; if retries stop, inspect the reported error.', next);
    case 'PARTIAL': return result('PARTIAL', 'Collection ended with partial results', 'Some evidence may have been collected, but final publication and complete coverage are not established.', 'Review dataset coverage and the available administrator resolution options.');
    case 'COMMITTED':
      if (terminalReason === 'PARTIAL_COMMITTED') return result('PARTIAL_COMMITTED', 'Partial evidence published', 'A partial run was committed. Missing or unverified evidence must not be treated as proof of absence or remediation.', 'Inspect coverage gaps before using this evidence for a decision or audit.');
      if (terminalReason !== 'COMPLETE') return unknown();
      return result('COMMITTED', 'Collection plan published', 'The job reports a committed collection plan. This does not establish site-wide completeness, freshness or successful remediation.', 'Review the evidence and its coverage limitations before relying on it.');
    case 'FAILED':
      if (terminalReason === 'INTEGRITY_FAILURE') return result('INTEGRITY_FAILURE', 'Evidence integrity check failed', 'The job failed an integrity check. Do not rely on this attempt as a successful assessment.', 'Inspect the reported error and contact support before relying on affected evidence.');
      return result('FAILED', 'Collection failed', 'This job did not establish a successful collection. The state alone does not establish what prior evidence remains available.', 'Inspect the reported error and prior evidence status before starting another collection.');
    case 'ABANDONED': return result('ABANDONED', 'Collection stopped', 'The job was abandoned. A successful outcome is not established.', 'Review the stop reason, collection controls and prior evidence status before deciding whether to run again.');
    default: return unknown();
  }
}
