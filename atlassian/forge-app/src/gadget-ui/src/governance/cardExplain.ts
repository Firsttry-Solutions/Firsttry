/**
 * Shared explanation lines for a recommendation card (presentation only; text is fixed per intent, plus the server's own rationale, evidence hash and limitations). Used by the recommendation inbox
 * and the policy-enforcement list so both cards answer: why raised, what evidence, what to do, what it could disturb, how it is verified, and what was not covered.
 */
export interface ExplainInput { readonly intent?: unknown; readonly rationale?: unknown; readonly evidenceHash?: unknown; readonly evidenceRefs?: unknown; readonly limitations?: unknown }
export interface ExplainLine { readonly key: 'why' | 'evidence' | 'todo' | 'risk' | 'verify' | 'notcovered'; readonly text: string }
/** Fixed plain-language guidance per intent: what to do, what it could disturb, how it is verified. No estimates and no promises; the live plan and the independent read-back are the authority. */
const GUIDE: Readonly<Record<string, { todo: string; risk: string; verify: string }>> = Object.freeze({
  CLEAN_UP: { todo: 'Review the item, then use the guided clean-up: it plans moving the configuration item to the trash and a different administrator approves it.', risk: 'Anything still using the item (screens, workflows, saved filters) may be affected; the plan lists the effects it can see and says which it cannot.', verify: 'Counted as fixed only after an independent re-read of the configuration shows the change.' },
  REVIEW_ONLY: { todo: 'Review by hand in your Jira administration; this app has no governed change for this item.', risk: 'Not applicable: nothing is changed by this app.', verify: 'Not counted as fixed until a later stored snapshot shows the condition gone.' },
  RESTORE: { todo: 'Restore the configuration to the saved state through the guided restore.', risk: 'Work done since the change may rely on the new configuration.', verify: 'Counted as fixed only after an independent re-read matches the saved state.' },
  REVERT: { todo: 'Revert the change through the guided revert.', risk: 'Work done since the change may rely on the new configuration.', verify: 'Counted as fixed only after an independent re-read confirms the revert.' },
  NARROW_ACCESS: { todo: 'Narrow the access by hand in your Jira administration after reviewing who relies on it.', risk: 'Narrowing can remove access people currently use; check with the project owner first.', verify: 'Not counted as fixed until a later stored snapshot shows the access narrowed.' },
  REVOKE_ACCESS: { todo: 'Revoke the access after the recertification decision, with a different administrator approving.', risk: 'The person loses access that may be in use.', verify: 'Counted as fixed only after an independent re-read shows the access gone.' },
});
export function explainLines(it: ExplainInput): ExplainLine[] {
  const why = String(it.rationale ?? '').trim(); const g = GUIDE[String(it.intent)] ?? GUIDE.REVIEW_ONLY; const eh = String(it.evidenceHash ?? ''); const lim = Array.isArray(it.limitations) ? (it.limitations as unknown[]).map((x) => String(x)) : [];
  return [
    { key: 'why', text: why ? `Why this was raised: ${why.slice(0, 200)}` : 'Why this was raised: no reason was recorded for this item, so treat it as a lead to look at, not a finding.' },
    { key: 'evidence', text: `Evidence: stored inventory evidence ${/^[0-9a-f]{64}$/.test(eh) ? eh.slice(0, 12) : 'not recorded'}, ${Number(it.evidenceRefs) || 0} reference(s).` },
    { key: 'todo', text: `What to do: ${g.todo}` }, { key: 'risk', text: `Dependencies and disruption: ${g.risk}` }, { key: 'verify', text: `How it is verified: ${g.verify}` },
    { key: 'notcovered', text: lim.length ? `Not covered: ${lim.slice(0, 3).join('; ').slice(0, 300)}` : 'Not covered: no limit was recorded for this item. It rests on stored evidence only, so anything not stored was not checked.' },
  ];
}

/** One fixed explanation line per alert kind that needs one (the alerts panel shows it under the title). Only the limit state has one: it says what was NOT calculated and what to do, with no count. */
export function alertExplainLine(kind: string): string | null {
  return kind === 'REVIEW_REMINDER_LIMIT'
    ? 'Reminders could not be calculated: coverage is incomplete or the processing limit was reached (a campaign has more review items than can be summarised). This is not "no reviews due". Check the campaign page for deadlines until this clears.'
    : null;
}

/** Plain-language text for each refusal of a compensating clean-up proposal (restore -> trash link). Fixed text per code; nothing from the server is shown except the code. Unknown codes get the generic line. */
const COMPENSATION_TEXT: Readonly<Record<string, string>> = Object.freeze({
  COMPENSATION_REQUEST_INVALID: 'The request was malformed, so nothing was proposed.',
  COMPENSATION_RESTORE_NOT_FOUND: 'The restore this refers to was not found for this installation.',
  COMPENSATION_RESTORE_NOT_WIRED: 'The restore records cannot be read in this installation, so a compensating clean-up cannot be proposed.',
  COMPENSATION_RESTORE_UNREADABLE: 'The restore record could not be read, so nothing was assumed and nothing was proposed.',
  COMPENSATION_PLAN_HASH_MISMATCH: 'The restore plan no longer matches the hash shown here. Reload the change and try again.',
  COMPENSATION_RESTORE_NOT_COMPLETED: 'Only a completed restore can be followed by a compensating clean-up.',
  COMPENSATION_ITEM_NOT_IN_RESTORE: 'This field is not part of that restore.',
  COMPENSATION_NOT_A_RESTORE: 'That change did not restore a trashed field, so there is nothing to compensate.',
  COMPENSATION_ITEM_NOT_VERIFIED: 'This field was not confirmed as restored by a read-back, so it cannot be compensated from here.',
  COMPENSATION_STATE_UNKNOWN: 'The field could not be read right now, so its state is unknown and nothing was proposed.',
  COMPENSATION_FIELD_NOT_ACTIVE: 'The field is no longer active in Jira (it may already be in the trash).',
  COMPENSATION_FIELD_CHANGED_SINCE_RESTORE: 'The field changed since the restore (its contexts, projects or screens differ), so the old plan no longer describes it. Review it in Jira first.',
  COMPENSATION_FIELD_NOW_IN_USE: 'The field is in use (it is attached to contexts, projects or screens). Detach it first; moving a field that is in use to the trash is not proposed.',
  FIELD_NOT_A_CANDIDATE: 'The stored inventory does not show this field as unused, so the clean-up journey cannot propose it.',
  FIELD_REFERENCED_BY_FILTER: 'A saved filter refers to this field, so it is not proposed for the trash.',
  FIELD_DEPENDENCY_UNKNOWN: 'The saved-filter check could not be completed, so the field is not assumed to be unused.',
  NO_INVENTORY_SNAPSHOT: 'No stored inventory exists yet. Collect the inventory first.',
  ENTERPRISE_ADAPTER_NOT_WIRED: 'The clean-up journey is not available in this installation.',
  WRITE_DISABLED: 'Moving fields to the trash is not enabled in this deployment.',
  KILL_SWITCH_OFF: 'The clean-up capability is switched off for this installation.',
});
export function compensationRefusalText(code: unknown): string {
  const c = typeof code === 'string' ? code : '';
  return COMPENSATION_TEXT[c] ?? `The clean-up could not be proposed${c ? ` (${c.slice(0, 60)})` : ''}. Nothing was changed.`;
}
