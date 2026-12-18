# Staging signing runbook (R76H): what the owner does

Scope: validate signed exports (owner pack format 6 and delegated extract) in a STAGING deployment with a dedicated NON-PRODUCTION signing key. Nothing here was run against a hosted environment by the builder; every step below is an owner action. Evidence class of the code: IMPLEMENTED and CI_PROVEN locally; hosted behaviour is UNPROVEN until this runbook is executed. No production deployment, no spend and no new permission is involved (scopes stay `read:jira-user`, `read:jira-work`, `storage:app`; the manifest is unchanged).

Staging and production keys are strictly separate: different key files, different Forge environments, a different environment label inside every signed document, and a verifier that rejects a mismatch. Never reuse a staging key in production.

## 1. Generate the staging key offline

On a machine you control, outside any git work tree (the tool refuses a path inside one and never overwrites):

```
node tools/gen_signing_key.mjs --environment staging --private-out /secure/path/ft-staging-signing.key
```

It prints ONLY public data (key id, algorithm, fingerprint, public key, created time, environment label and a key-list entry). The private seed is written to the file with mode 0600 and is never printed. Confirm a stored private file against a published fingerprint at any time without revealing it: `node tools/gen_signing_key.mjs --check /secure/path/ft-staging-signing.key --expect-fingerprint <64 hex>`.

## 2. Publish the public entry (before the first signed export)

Replace the STAGING test entry in `docs/trust/signing-keys/keys.json` with the `keyListEntry` printed in step 1 (increase `version`), regenerate the page with `node tools/gen_signing_keys_page.mjs`, review and merge through the normal gated pull request. Publishing the page (Pages deployment) is a separate owner decision; until then give the fingerprint to your testers over a channel independent of the pack (a second person confirms it).

## 3. Put the private key into Forge (encrypted variable)

The app reads an owner-provisioned seed from an ENCRYPTED Forge variable; nothing is stored in the repository. For the staging environment only:

```
forge variables set --encrypt --environment staging ENTERPRISE_SIGNING_SEED_HEX
forge variables set --environment staging ENTERPRISE_SIGNING_ENVIRONMENT staging
forge variables set --environment staging ENTERPRISE_SIGNED_EXPORT ON
```

The first command should prompt for the value (paste the single line from the key file; it is not echoed). If your CLI version requires the value as an argument, take care it does not enter shell history or logs. Optional: `ENTERPRISE_SIGNING_SEED_GENERATION` (integer 1..16, default 1) for rotation. Check with `forge variables list --environment staging`: the seed is shown masked. Deploy to staging yourself (`forge deploy --environment staging`); the variables take effect at the next deploy. Without the seed variable the app generates its own key in Forge secret storage on the first signed export (the fingerprint is then known only afterwards and shown in the gadget card), which is the first-use trust case.

Rules enforced in code: with the flag ON and no valid `ENTERPRISE_SIGNING_ENVIRONMENT` the export is explicitly UNSIGNED (`SIGNING_ENVIRONMENT_UNSET`); a malformed seed or generation is explicitly UNSIGNED (`SIGNING_KEY_UNAVAILABLE`), never a silent fallback to a generated key and never format 5. `ENTERPRISE_SIGNED_EXPORT` is OFF unless exactly `ON`.

## 4. Check in the app

Open the gadget, section "Signing key of exported evidence": state READY, environment staging, source "provided by the app owner", and the key id and fingerprint equal the ones from step 1. A second person compares them.

## 5. Export and verify (staging)

1. Run a collection, then export the evidence pack from the admin page; download the ZIP. For the delegated extract grant an auditor (staging licence/trial) and export as that account.
2. Obtain `verify_evidence_pack.mjs` and `verify_scoped_extract.mjs` (repository `tools/`, same directory) and `keys.json` independently of the archives.
3. Pack: `node verify_evidence_pack.mjs --trusted-keys keys.json --environment staging --require-authentic pack.zip` -> exit 0, `AUTHENTICITY: VERIFIED`, `CHAIN_INTEGRITY: SEGMENT_LINKS_VERIFIED`, `DECLARED_COVERAGE: VERIFIED`. Extract: `node verify_scoped_extract.mjs --trusted-keys keys.json --environment staging --require-authentic extract.zip`.
4. Negative checks worth recording: the same archive with `--environment production` must exit 1 (`AUTH_ENVIRONMENT_MISMATCH`); a pack with one byte changed must exit 1; verification without the key list prints `UNVERIFIED_KEY_PROVENANCE` and `--require-authentic` exits 1.
5. Record: forge deploy id, app version, the fingerprint, the archive hashes, the verifier output. Hosted behaviour (secret storage under load, concurrent exports) is what this run adds; label any claim from it HOSTED, not PRODUCTION.

## 6. Rotation, revocation, compromise

- Owner-provisioned key: generate a new key (step 1), publish its entry (status active) and mark the old entry `retired` with `retiredAtUtc` (increase `version`), set `ENTERPRISE_SIGNING_SEED_HEX` to the new seed and `ENTERPRISE_SIGNING_SEED_GENERATION` to a higher number, deploy. Old archives keep verifying against the list. Keep the retired entry forever.
- App-generated key: rotate through the receipt key store (maintenance procedure); the old public key stays in the key history as retired.
- Revocation (hygiene): set the old entry to `revoked` with `revokedAtUtc` and `revocationReason`; archives generated before the instant report `VERIFIED_BUT_KEY_LATER_REVOKED`, at or after it `KEY_REVOKED`.
- Compromise: `revocationStrict: true`; every archive of that key fails. Rotate at once, publish the revocation, tell customers to re-pin. Because the generation instant inside an archive is asserted by the signer, only strict revocation excludes back-dating.
- Destroy the local private-key file when the key is stored in your own vault or retired.

## 7. Production later (not part of this validation)

Repeat steps 1 to 6 with `--environment production`, a separate private-key file, the Forge production environment and `ENTERPRISE_SIGNING_ENVIRONMENT production`, and replace the `not yet published` production entry in `keys.json`. Production deployment, publication of the page and any external commitment need exact owner approval.
