/**
 * Evidence scope statements derived from the authoritative evidence record (CORRECTIVE D9). The gadget used one static line, "Permission schemes and public (anonymous) project access: not evaluated",
 * for every snapshot whatever had actually been evaluated, so "Evidence Scope > Excluded" contradicted "What was checked". The states are the evaluation states of buildEvidenceDocument
 * (EVALUATED / PARTIAL / NOT_EVALUATED) and are never merged; anything else, or a missing record, is UNKNOWN, never EVALUATED and never silently NOT_EVALUATED.
 */
export type EvaluationState = 'EVALUATED' | 'PARTIAL' | 'NOT_EVALUATED' | 'UNKNOWN';
const STATES: readonly string[] = ['EVALUATED', 'PARTIAL', 'NOT_EVALUATED'];
export const stateOf = (v: unknown): EvaluationState => (typeof v === 'string' && STATES.includes(v) ? (v as EvaluationState) : 'UNKNOWN');

export interface ScopeStatements { readonly included: string[]; readonly excluded: string[] }

const LABELS: ReadonlyArray<readonly [string, string]> = [['permissionSchemes', 'Permission schemes'], ['publicProjectAccess', 'Public (anonymous) project access'], ['groupToProjectAccess', 'Group-to-project access']];
const reasonSuffix = (reason: unknown): string => (typeof reason === 'string' && /^[A-Z0-9_]{3,60}$/.test(reason) ? ` (reason ${reason})` : '');

/** `evaluation` and `accessGrants` are the fields of the evidence document built from the stored record (null when no record could be read). `kind` is the snapshot kind. */
export function deriveScopeStatements(input: { evaluation: unknown; accessGrantsReason?: unknown; kind?: unknown }): ScopeStatements {
  const included: string[] = []; const excluded: string[] = [];
  const ev = input.evaluation && typeof input.evaluation === 'object' ? input.evaluation as Record<string, unknown> : null;
  if (!ev) {
    const gov = input.kind === 'GOVERNANCE';
    excluded.push(gov
      ? 'Permission schemes, public (anonymous) project access and group-to-project access: evaluation state is UNKNOWN (the evidence record for this snapshot could not be read)'
      : 'Permission schemes, public (anonymous) project access and group-to-project access: not part of this snapshot type (see the governance snapshot)');
    return { included, excluded };
  }
  for (const [k, label] of LABELS) {
    const s = stateOf(ev[k]);
    if (s === 'EVALUATED') included.push(`${label}: evaluated`);
    else if (s === 'PARTIAL') excluded.push(`${label}: only partly evaluated; absence of findings is not an all-clear${reasonSuffix(input.accessGrantsReason)}`);
    else if (s === 'NOT_EVALUATED') excluded.push(`${label}: not evaluated${reasonSuffix(input.accessGrantsReason)}`);
    else excluded.push(`${label}: evaluation state UNKNOWN`);
  }
  return { included, excluded };
}

/** Replace the permission/public-access line of a snapshot scope with the derived statements; every other (static, evaluation-independent) line is kept. */
export function applyDerivedScope<T extends { scope?: { included?: string[]; excluded?: string[] } }>(snapshots: T[], derive: (snap: T) => ScopeStatements): T[] {
  return snapshots.map((s) => {
    const d = derive(s);
    const baseIncluded = (s.scope?.included ?? []);
    const baseExcluded = (s.scope?.excluded ?? []).filter((l) => !/^Permission schemes and public \(anonymous\) project access/.test(l));
    return { ...s, scope: { included: [...baseIncluded, ...d.included], excluded: [...baseExcluded, ...d.excluded] } };
  });
}
