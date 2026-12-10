# FROZEN HISTORICAL CODE: NOT TO BE BUILT OR DEPLOYED

This directory is a frozen, historical copy of an earlier Forge app tree. It is preserved unchanged as evidence.

- It is **not to be built, linted, packaged, installed or deployed** by any supported build, workflow, release or deploy path. Its `manifest.yml` carries the same Forge app id as the supported app, so running `forge deploy` or `forge install --upgrade` from this directory would target that app. Do not.
- The supported source is `atlassian/forge-app/`. Where `AUTHORITATIVE_SOURCE.md` in this directory (dated 2026-03-08) says otherwise, it is a historical statement and is superseded by this notice and the repository root README.
- The code here has known defects that are deliberately **not** fixed here, so that the historical evidence stays byte-identical. Example (R77-CONV-11): `src/gadget-resolver.ts` lines 287 and 443 compute the snapshot integrity value with `JSON.stringify(canonicalInput, Object.keys(canonicalInput).sort())`; the array replacer is a property allow-list at every depth, so nested `data` members are not covered by the hash. The supported app uses a versioned recursive canonical form instead.
- Guard: `atlassian/forge-app/tools/release/mirror_isolation_check.mjs` (run by `npm run release:consistency` and by `tests/release/mirrorIsolationR77.test.ts`) fails when any supported build, manifest or workflow references this directory, when this notice is removed, or when the pinned file `src/gadget-resolver.ts` is modified. Changing the frozen evidence requires an explicit owner decision.
