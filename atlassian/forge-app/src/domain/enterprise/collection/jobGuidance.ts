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
const unknown = () => result('STATUS_UNVERIFIED', 'Collection status unavailable', 'The collection status could not be understood. Nothing can be said about whether it finished.', 'Refresh the collection status. If the problem continues, contact support.');

export function buildJobGuidance(input: JobGuidanceInput, nowMs: number): JobGuidance {
  if (!input || !validTime(nowMs) || !validTime(input.deadlineAtMs)) return unknown();
  const { state, terminal, terminalReason, resumeAfterMs, deadlineAtMs } = input;
  if (!TERMINAL_STATES.includes(state) && !ACTIVE_STATES.includes(state)) return unknown();
  if (terminal !== TERMINAL_STATES.includes(state)) return unknown();
  if (terminal ? typeof terminalReason !== 'string' || terminalReason.length === 0 : terminalReason !== null) return unknown();
  if (resumeAfterMs !== null && !validTime(resumeAfterMs)) return unknown();
  if ((state === 'WAITING_QUOTA' || state === 'RETRYING') && resumeAfterMs === null) return unknown();
  if (terminal && resumeAfterMs !== null) return unknown();
  if (!terminal && nowMs >= deadlineAtMs) return result('DEADLINE_REACHED', 'Collection deadline reached', 'The last status said it was running, but its time limit has passed. The final outcome is not known.', 'Refresh the status before starting another collection.');
  const next = resumeAfterMs !== null && resumeAfterMs > nowMs ? resumeAfterMs : null;
  switch (state) {
    case 'QUEUED': return result('QUEUED', 'Collection queued', 'The collection is waiting to start. It has not finished.', 'Check collection status. Do not start a duplicate job.', next);
    case 'RUNNING': return result('RUNNING', 'Collection in progress', 'The collection is running. Results are not final.', 'Check the progress and what each kind of data covers. Do not start another collection.');
    case 'CHECKPOINTED': return result('CHECKPOINTED', 'Collection progress saved', 'The collection saved its progress. It has not finished.', 'Check the status to see it continue. Do not treat saved progress as a finished result.');
    case 'WAITING_QUOTA': return result('WAITING_QUOTA', 'Waiting for Jira API capacity', 'The collection is waiting to try again. The time shown is not a promise that it will continue or finish.', 'Check the status after that time. Do not start a second collection.', next);
    case 'RETRYING': return result('RETRYING', 'Collection retry pending', 'A retry is planned. It has not recovered yet.', 'Check the status after the retry time. If retries stop, read the reported error.', next);
    case 'PARTIAL': return result('PARTIAL', 'Collection ended with partial results', 'Some evidence may have been collected, but it has not been saved as a final result and full coverage is not shown.', 'Check what each kind of data covers and the options shown to administrators.');
    case 'COMMITTED':
      if (terminalReason === 'PARTIAL_COMMITTED') return result('PARTIAL_COMMITTED', 'Partial evidence saved', 'A partial result was saved. Missing evidence is not proof that something is absent or fixed.', 'Read the gaps in coverage before using this evidence for a decision or audit.');
      if (terminalReason !== 'COMPLETE') return unknown();
      return result('COMMITTED', 'Collection saved', 'The collection finished and was saved. This does not show that the whole site was checked, that it is up to date, or that anything was fixed.', 'Read the evidence and what it covers before relying on it.');
    case 'FAILED':
      if (terminalReason === 'INTEGRITY_FAILURE') return result('INTEGRITY_FAILURE', 'Evidence integrity check failed', 'This collection failed a tamper check. Do not rely on it.', 'Read the reported error and contact support before relying on the affected evidence.');
      return result('FAILED', 'Collection failed', 'This collection did not succeed. The status alone does not show what earlier evidence is still available.', 'Read the reported error and check the earlier evidence before starting another collection.');
    case 'ABANDONED': return result('ABANDONED', 'Collection stopped', 'The collection was stopped and did not succeed.', 'Read why it stopped, check the collection settings and earlier evidence, then decide whether to run it again.');
    default: return unknown();
  }
}
