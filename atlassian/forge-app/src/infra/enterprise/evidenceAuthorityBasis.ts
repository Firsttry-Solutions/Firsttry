/**
 * S1b: the authority basis of the datasets a remediation assertion depends on, derived by the SERVER from the stored evidence (never from a request).
 *  - A single-value (legacy) snapshot carries no provable collection authority: not established.
 *  - A committed sharded run is judged per dataset the assertion needs (DEPENDENT_DATASETS.VERIFY_REMEDIATION) from the sealed context and dataset kind: a dataset collected by an
 *    established app principal counts, an administrator-initiated read without execution-time attestation does not. Nothing is rewritten and nothing is persisted.
 * A single function so the decision can be read, and tested, in one place.
 */
import { DEPENDENT_DATASETS } from '../../domain/enterprise/evidenceRef';
import { authorityBasisOfRun, type AuthorityBasis } from '../../domain/enterprise/collection/authority';
import { authorityBasisOfRunWithAttestation, type AttestationContext } from '../../domain/enterprise/collection/attestationV2';

export type SealedManifests = Parameters<typeof authorityBasisOfRun>[0];

/**
 * `attestation` is supplied ONLY by tests today. Production callers pass nothing: the per-install provider is disabled, so a version 2 attestation can never verify and the
 * result is exactly the version 1 derivation (fail closed).
 */
export function authorityBasisOfLoaded(sharded: boolean, manifests: SealedManifests | null, attestation?: Omit<AttestationContext, 'required'>): AuthorityBasis {
  if (sharded !== true || !Array.isArray(manifests)) return { established: false, gaps: [...DEPENDENT_DATASETS.VERIFY_REMEDIATION] };
  if (attestation) return authorityBasisOfRunWithAttestation(manifests, DEPENDENT_DATASETS.VERIFY_REMEDIATION, { ...attestation, required: DEPENDENT_DATASETS.VERIFY_REMEDIATION });
  return authorityBasisOfRun(manifests, DEPENDENT_DATASETS.VERIFY_REMEDIATION);
}
