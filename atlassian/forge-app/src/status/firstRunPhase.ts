/**
 * First-run classification for the status response (no state-machine framework: one pure function).
 *
 * INITIALIZING is a genuine condition: a newly installed app that has not yet collected its first evidence snapshot.
 * It must not hide a failure forever, so after FIRST_RUN_STALL_AFTER_HOURS without any collected evidence the same condition is
 * reported as STALLED with an actionable message. Collection FAILURES are reported through their own error reasons and are never
 * relabelled INITIALIZING. Evidence completeness is never inferred: this only reports that NO evidence exists yet.
 */
export const FIRST_RUN_STALL_AFTER_HOURS = 24;

export type FirstRunPhase = 'INITIALIZING' | 'STALLED';
export interface FirstRunInfo { phase: FirstRunPhase; reason: string; hoursSinceFirstSeen: number | null }

function strictMs(v: unknown): number {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/.test(v)) return NaN;
  return Date.parse(v);
}

/**
 * @param evidence  what the stored snapshot says exists: lastSuccessIso / lastSnapshotIso are null when nothing was ever collected
 * @param firstSeenIso when the app first created its on-load snapshot for this installation
 * @returns null when evidence exists (nothing to say), otherwise the first-run phase
 */
export function classifyFirstRun(
  evidence: { lastSuccessIso?: string | null; lastSnapshotIso?: string | null },
  firstSeenIso: string | null | undefined,
  nowMs: number,
): FirstRunInfo | null {
  if (evidence.lastSuccessIso || evidence.lastSnapshotIso) return null;
  const seen = strictMs(firstSeenIso);
  if (!Number.isFinite(seen) || !Number.isFinite(nowMs)) {
    return { phase: 'STALLED', hoursSinceFirstSeen: null, reason: 'No evidence has been collected and the installation time is unavailable. Select "Refresh now"; if that fails, the error is shown here.' };
  }
  const hours = Math.max(0, (nowMs - seen) / 3_600_000);
  if (hours < FIRST_RUN_STALL_AFTER_HOURS) {
    return { phase: 'INITIALIZING', hoursSinceFirstSeen: hours, reason: 'No evidence snapshot has been collected yet. Select "Refresh now" to collect the first one, or it will be collected by the next scheduled check.' };
  }
  return { phase: 'STALLED', hoursSinceFirstSeen: hours, reason: `No evidence has been collected ${Math.floor(hours)} hours after installation. Select "Refresh now"; if that fails, the error is shown here. Check that the app has its Jira read permissions.` };
}
