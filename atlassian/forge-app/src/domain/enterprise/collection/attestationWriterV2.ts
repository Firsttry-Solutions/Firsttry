import { buildManifest, validateChunkManifest, MANIFEST_SCHEMA_VERSION_2, type ChunkManifest, type NewManifestInput } from '../shardedEvidence';
import { contentHashOf, cloneJson, fail, type Validation } from '../canonical';
import { sealAttestation, subjectOfManifest, type AttestationInput, type AttestationKeyProvider } from './attestationV2';

/**
 * Disabled writer. It is NOT reachable from any production code path (tests/ci/attestationV2NotReachable.test.ts pins that) and refuses unless explicitly enabled AND a provider with an
 * installation binding exists; neither holds in production (owner decision: provider OFF; no version 2 write is approved). The principal/read/gate inputs must come from the single
 * executor wrapper that performs the read (not yet wired: the wiring is the step after hosted/provider approval).
 */
export function buildAttestedManifestV2(i: NewManifestInput, att: AttestationInput, deps: { enabled: boolean; provider: AttestationKeyProvider | null }): Validation<ChunkManifest> {
  if (deps?.enabled !== true) return fail('ATTESTATION_WRITER_DISABLED');
  const base = buildManifest(i); if (!base.ok) return base;
  const { manifestHash: _h, schemaVersion: _s, ...rest } = cloneJson(base.value) as ChunkManifest;
  const subject = subjectOfManifest({ ...rest, coverage: rest.coverage } as never);
  const attestation = sealAttestation(att, subject, deps.provider);
  if (!attestation) return fail('ATTESTATION_NO_KEY_PROVIDER_OR_BINDING');
  const body = { schemaVersion: MANIFEST_SCHEMA_VERSION_2, ...rest, attestation };
  return validateChunkManifest({ ...body, manifestHash: contentHashOf(body as never) });
}
