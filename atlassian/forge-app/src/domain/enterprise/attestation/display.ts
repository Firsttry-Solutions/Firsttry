/** Render-only display of the attestation ledger (same generic shape as the other reviews). Every row carries a state word; nothing here claims a certification. Pure. */
import type { ReviewDisplay, ReviewRow, RowState } from '../inventory/display';
import { ATTESTATION_LIMITS, ATTESTATION_STATEMENT, type SealView } from './ledger';
const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });

export interface BindingNow { readonly runReadable: boolean; readonly runHashMatches: boolean; readonly policyReadable: boolean; readonly policyHashMatches: boolean }
export interface AttestationViewData { readonly ledgerOk: boolean; readonly reasons: readonly string[]; readonly headSeq: number; readonly total: number; readonly seals: ReadonlyArray<SealView & { bindingNow: BindingNow | null }> }

export function attestationDisplay(v: AttestationViewData): ReviewDisplay {
  const head: ReviewRow[] = [v.ledgerOk
    ? row('OBSERVED', `Ledger verified: ${v.total} entr${v.total === 1 ? 'y' : 'ies'}, ${v.seals.length} seal(s)`, 'The hash links and the separation check recompute. The ledger is not signed.')
    : row('ATTENTION', 'Ledger does not verify', `Reasons: ${v.reasons.join(', ') || 'unknown'}. Do not rely on this ledger.`)];
  const seals = v.seals.map((s): ReviewRow => {
    const b = s.bindingNow;
    const stale = s.state === 'OPEN' && b !== null && (!b.runReadable || !b.runHashMatches || !b.policyReadable || !b.policyHashMatches);
    const st: RowState = s.state === 'ATTESTED' ? 'OBSERVED' : s.state === 'REJECTED' ? 'ATTENTION' : stale ? 'ATTENTION' : 'UNKNOWN';
    const word = s.state === 'ATTESTED' ? 'Attested' : s.state === 'REJECTED' ? 'Rejected' : stale ? 'Open, no longer matches' : 'Open, waiting for a different person';
    return row(st, `Seal ${s.sealSeq}: ${word}`, `Run ${s.runId} (content ${s.runContentHash.slice(0, 12)}), policy ${s.policy.policyId} v${s.policy.policyVersion} (${s.policy.source.toLowerCase()}, ${s.policy.policyContentHash.slice(0, 12)}). Sealed ${s.sealedAtUtc}; chain anchor at that time: ${s.runAnchorStateAtSeal}.${s.decidedAtUtc ? ` Decided ${s.decidedAtUtc} by a different pseudonym.` : ''}${stale ? ` Now: run ${b && b.runReadable ? (b.runHashMatches ? 'unchanged' : 'CHANGED') : 'NOT READABLE (raw evidence may have expired)'}, policy ${b && b.policyReadable ? (b.policyHashMatches ? 'unchanged' : 'CHANGED') : 'NOT READABLE (the selected policy could not be read or verified; it is not reported as changed)'}. An attestation of this seal is refused.` : ''}`);
  });
  return { id: 'attestation', title: 'Review attestation ledger', statement: ATTESTATION_STATEMENT, sections: [
    { heading: 'Ledger', rows: head },
    { heading: `Seals (${v.seals.length}${v.total > 0 ? ', newest first' : ''})`, rows: seals.length ? seals : [row('NOT_AVAILABLE', 'No seal yet', 'Nothing was sealed. An empty ledger says nothing about whether a review took place.')] },
    { heading: 'Limits', rows: ATTESTATION_LIMITS.map((l) => row('UNKNOWN', 'Limit', l)) },
  ] };
}
