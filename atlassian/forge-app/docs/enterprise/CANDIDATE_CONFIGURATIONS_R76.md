# Candidate configurations (R76 final closure)

Two candidates, never interchangeable; acceptance of the FREE candidate is not acceptance of the LICENSING_ENABLED candidate.

| | FREE | LICENSING_ENABLED |
|---|---|---|
| Manifest | tracked `manifest.yml` (no `app.licensing`) | generated: `node tools/release/candidate_binding.mjs gen-licensing --out <scratch path>` (free manifest + exactly `licensing:\n    enabled: true`); equals tracked `manifest.nonprod-licence.yml` byte for byte (tested) |
| Generated `MANIFEST_LICENSING_ENABLED` | false | true |
| Environments | production, staging, development | non-production only (the guard refuses `--manifest` for production) |

The tool never writes `manifest.yml`, refuses to target it, and `manifest.yml` is not modified by this slice.

## Binding
`node tools/release/candidate_binding.mjs bind --manifest <path> --environment <development|staging|production> [--app-sha <40hex>] [--app-id <uuid>] [--out file]` emits JSON `firsttry.candidate-binding/1`:
`candidate`, `licensingEnabled`, `appSha` (default `git rev-parse HEAD`), `appId` (default public id 21f0bae2-05f4-49ab-96a6-cc4f245bde86), `environment`, `guardSha` (full f03306e49873642e1b9f8beacea27863a455799f; the binding carries the full SHA, which starts f03306e4), `manifestSha256`, `generatedLicenceConfigSha256`, `buildDigest`, `packageLockSha256`, `forgeSdk` (`@forge/*` versions from package-lock) and `bindingDigest` (sha256 of the canonical body).
`verify --binding <file> --manifest <path>` recomputes every field and exits 1 listing mismatches; it also requires the public app id and guard SHA.
`buildDigest` kind is SOURCE_CLOSURE: sha256 over sorted path+hash of `src/**` (excluding the gadget UI project), `package-lock.json`, `tsconfig.json`, with the licence config taken from the manifest rather than from whatever was last generated. It is NOT a hash of a compiled bundle; the compiled-bundle digest remains the existing `verify:bundle:*` gates. The manifest's own app id is the private one; the guard overlays the target id, so `appId` is bound separately and `manifestSha256` is the hash of the tracked/generated file before overlay.

## Not done here
No deploy, no install, no `forge lint` (CLI present but requires login; run coordinator-side on a scratch copy of each candidate with the public app id), no scope or permission change.
