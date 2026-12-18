# Key publication, fingerprint pinning, rotation and revocation (R76G)

Status: **documentation of owner actions only**. Nothing in this document has been published, no signing key has been enabled in production, and the signing wiring is OFF by default. Evidence class: IMPLEMENTED and CI_PROVEN locally (simulated stores, real export protocol, real ZIP bytes, real offline verifiers). Not HOSTED, not PRODUCTION, not CUSTOMER.

R76H additions (staging readiness; see also `STAGING_SIGNING_RUNBOOK_R76.md`): staging and production keys are separated by a signed environment label; the trusted-key list has a defined format (`docs/trust/signing-keys/keys.json`, schema `ft.signing-key-list/1`) with a static page generated from it; both verifiers read it (`--trusted-keys`, `--environment`); a command-line verifier exists for scoped extracts (`tools/verify_scoped_extract.mjs`); the owner pack carries the real chain segment; an administrator can see the active key id, fingerprint and key history in the gadget (resolver `ft_getSigningKeys_v1`, read only).

## 1. What is signed and what is not

- Owner / administrator export: pack format 6 (`coverage-manifest.json` + `coverage-signature.json`, purpose `pack-coverage-v1`). The signature covers the manifest digest and the scope digest; the manifest binds the evidence hash, the enterprise section hash, the run hash and the digest of every other file.
- Delegated auditor extract (`firsttry-scoped-extract/1`): `coverage-signature.json` with schema `ft.scoped-extract-signature/1`, purpose `scoped-extract-v1`, over the digest of every other file of the FINAL filtered extract and the grant scope digest. A pack signature can never be replayed as an extract signature (separate purposes; tested).
- A signature proves integrity of the delivered bytes and that the holder of a private key issued them. It does **not** prove the source was complete (`SOURCE_COMPLETENESS: NOT_ESTABLISHED_BY_SIGNATURE`) and does not prove who the key belongs to unless the fingerprint was obtained out of band.
- Audit history: the audit trail starts at feature enable. The signed manifest declares the `auditExcerpt` section with reason `AUDIT_PERSISTED_FROM_FEATURE_ENABLE_HISTORICAL_GAP`, the period total is `null` (unknown), and the pinned `AUDIT` head and the pending-intent count are inside the signed manifest.

## 2. Turning signing on (owner action)

Signing is behind the deployment flag `ENTERPRISE_SIGNED_EXPORT` (exact value `ON`; default OFF). With the flag OFF the export is the disclosed format 5 and `--require-signed` rejects it. With the flag ON:
- a signing key exists or is created create-only in Forge secret storage (`ft:gov:v1:rcpsec:<generation>`, the receipt key store);
- no key available (storage error): the pack is the explicit UNSIGNED format 6 / UNSIGNED extract with `reason: SIGNING_KEY_UNAVAILABLE`; the verifier reports `NOT_SIGNED`; `--require-signed` exits 1. It is never silently format 5 and never silently signed.
Enabling the flag in production, any publication, and any spend remain owner decisions. This change adds no scope and no manifest permission.

## 3. Publication channel options (choose one, owner)

| Option | Strength | Weakness |
|---|---|---|
| Customer records the fingerprint at the first signed export and stores it with the audit file | Independent of the vendor; no vendor secret handling | The customer must obtain the first fingerprint from a pack (the signature file carries it) before it can be pinned; first-use trust |
| Fingerprint shown by the app administrator page and confirmed by a second administrator | Two-person check | Needs a UI that does not exist yet (no resolver returns the key info today) |
| Vendor publishes a per-installation fingerprint list on a vendor-controlled channel (Marketplace listing page, vendor site) | Out-of-band | The vendor cannot know per-installation keys unless the customer tells it; a shared fingerprint would be a shared key, which this design does not use |
| Customer-published fingerprint in their own change-management system | Fits audit practice | Customer process |

Recommended minimum: customer-held pin, recorded at first export and re-confirmed by a second person. Whatever the channel, a copy of the verifier (`tools/verify_evidence_pack.mjs`, also bundled as `verifierSource.generated`) must be obtained independently of the pack it verifies.

## 4. Customer pinning procedure

1. Produce the first signed pack (flag ON). Read the fingerprint: `node verify.mjs --json pack.zip` prints `dimensions.AUTHENTICITY.fingerprint` (status `UNVERIFIED_KEY_PROVENANCE`).
2. Obtain the same fingerprint through the second channel (second administrator, change record). Do not accept it from the pack alone.
3. Verify every later pack: `node verify.mjs --trusted-key-fingerprint <fp> --require-authentic pack.zip`. Exit 0 requires AUTHENTICITY `VERIFIED` (signature valid and the key pinned). A fingerprint may be given in full or as a 32+ hex-character prefix; several `--trusted-key-fingerprint` values (or `--trusted-keys <file>`) are allowed so rotated keys stay trusted.
4. Also pass `--expect-installation <digest>` once the installation digest of the first pack is recorded, so a pack of another installation is rejected.
5. Delegated extracts: `node verify_scoped_extract.mjs --trusted-keys keys.json --environment production --require-authentic extract.zip` (needs `verify_evidence_pack.mjs` in the same directory; obtain both independently of the extract). The library function `verifyScopedExtract` (src/domain/enterprise/reporting/scopedExtractSigning.ts) gives the same verdicts (tested on the same bytes).
6. Compare the fingerprint with the one the administrator sees in the gadget card "Signing key of exported evidence" (resolver `ft_getSigningKeys_v1`) and with the published list; a second person confirms it.

## 5. Historical-key verification

Rotation retires the previous generation and keeps it in the key history (`ft:gov:v1:ectl:sigkeys`, public data only). Old packs still verify as long as their fingerprint is in the pinned set. Keep every fingerprint ever pinned in the trusted file together with the date range it covered. A pack signed by a retired key verifies; a pack signed by a revoked key follows section 7.

## 6. Rotation (owner action)

1. Rotate through the receipt key store (`rotate()`); the new generation signs from the next export; the previous key stays in the history as retired.
2. Publish the new fingerprint through the chosen channel BEFORE customers see packs signed by it; customers add it to their trusted set (they keep the old one).
3. Verify one pack end to end with the new pin. No resolver key triggers rotation or revocation (R76H added one READ-ONLY key, `ft_getSigningKeys_v1`, which shows the active key and the public key history); rotation is a deployment/maintenance procedure (app-generated key: `rotate()` of the receipt key store; owner-provisioned key: a new seed with a higher `ENTERPRISE_SIGNING_SEED_GENERATION`, runbook section 6).

## 7. Revocation (owner action)

- Ordinary revocation (key retired for hygiene): append-only revocation record with an instant; packs generated before it verify as `VERIFIED_BUT_KEY_LATER_REVOKED` (instant printed), packs at or after it fail (`KEY_REVOKED`). The verifier needs the history file: `--key-history <file>` (export of the `sigkeys` record).
- Compromise: strict revocation; every pack of that key fails, because the signing instant is signer-asserted and a thief can back-date it. Rotate, publish the new fingerprint and the revocation list, ask customers to re-pin; packs signed earlier by the compromised key then fail for pinned verifiers.
- The repository keeps `docs/enterprise/receipt_key_revocations.json` (schema `ft.receipt-key-revocations.v1`, currently empty) as the vendor-side list for deletion receipts; publication of it is an owner action.

## 7a. Environments (staging and production), the key list and the root-key decision (R76H)

- **Environment label.** Every signed owner pack declares `scope.declaration.signingEnvironment` (covered by the scope digest, the manifest digest and the signature); every signed extract declares `environment` in `coverage-signature.json` (covered by the signed files digest). The deployment chooses it with `ENTERPRISE_SIGNING_ENVIRONMENT` = `staging` | `production`. With the signing flag ON and no valid label the export is the explicit UNSIGNED format 6 with reason `SIGNING_ENVIRONMENT_UNSET`, and no key is loaded or created. The label is not part of the key id (the key id stays `rk_` plus 16 hex characters of the fingerprint); the key list labels each key with its environment and the generator names it `ft-<environment>-<key id>`.
- **Verifier rules.** `--environment staging|production` fails a document that declares another environment or none (`AUTH_ENVIRONMENT_MISMATCH`). With a key list, a key published for one environment cannot authenticate a document declaring the other (`AUTH_KEY_ENVIRONMENT_MISMATCH`). A key is rejected for a document generated before `validFromUtc` (`AUTH_KEY_NOT_YET_VALID`) and, when retired, for a document generated after `retiredAtUtc` (`AUTH_KEY_RETIRED`). Revocation follows section 7.
- **Key list format** (`ft.signing-key-list/1`): `version` (counter, only increases), `keys[]` with `keyId`, `algorithm` (Ed25519), `fingerprint` (SHA-256 of the 32-byte public key), `publicKey`, `environment`, `validFromUtc`, `status` (`active` | `retired` | `revoked` | `not_yet_published`), `retiredAtUtc`, `revokedAtUtc`, `revocationReason`, `revocationStrict`. A `not_yet_published` entry has no fingerprint and trusts nothing. Revoked keys stay in the list; entries are never deleted.
- **Root key: not needed at this stage, optional later.** The list is not signed. Its authenticity rests on the channel (a FirstTry-controlled page over HTTPS) and on the fingerprint the customer records in their own change records. A root key adds a second offline key with its own custody and rotation burden and only pays off with many signing keys and many customers. The field `listSignature` is reserved (`null`); if a root key is introduced later it signs the canonical JSON of the list without that field and its fingerprint is published separately. No private key is in the repository either way.
- **What the repository contains.** `docs/trust/signing-keys/keys.json` and `index.html` (generated by `tools/gen_signing_keys_page.mjs`, drift-checked by a test) with ONE clearly labelled STAGING test entry (its private half was destroyed at generation) and the production entry marked `not yet published`. Nothing is deployed: the Pages pipeline publishes only the Markdown documents listed in its manifest, so these two files are not served until the owner decides to publish them (a pipeline change plus a Pages deployment are owner actions).

## 8. Residual limitations (not hidden)

- The signer is the app code under the installation identity: whoever can run it can sign; back-dating is possible without strict revocation.
- First-use trust: a customer who pins a fingerprint taken from a pack trusts that pack once.
- The scoped-extract verifier is a separate file that imports the pack verifier (the pack embeds only `verify.mjs`); a customer needs both files for extracts.
- The gadget shows the fingerprint and the public key history (read only); no resolver triggers rotation or revocation, so a revocation recorded in the key list is an owner publication, and the in-app history only changes through `recordRevocation` in a maintenance procedure.
- The chain segment of the owner pack is now read from the live chain (contiguous entries up to and including the linked entry, hash-only; the CHAIN head is pinned in the signed manifest). It is declared ABSENT (`CHAIN_SEGMENT_NOT_AVAILABLE`) only when the link entry is no longer in the live chain (the chain keeps 90 days), the live chain has a gap, or no chain reader is wired. A chain older than the entries still stored starts at a non-genesis entry and says so (`TRUNCATED_BEFORE_FIRST_ENTRY`). Entries carry no payload except the anchor, so entry hashes other than the linked entry are linked, not recomputed.
- Hosted behaviour (Forge secret storage under load, concurrent exports across invocations) and customer use are unproven.

## 6. R77 C5: offline verification of a delegated scoped extract (step by step)
1. Obtain `verify_evidence_pack.mjs`, `verify_scoped_extract.mjs` and the trusted key list (`keys.json`) from FirstTry through a channel independent of the extract. Put the two scripts in the same directory (the extract verifier imports the pack verifier's hardened ZIP reader).
2. `node verify_scoped_extract.mjs --trusted-keys keys.json --environment production --require-authentic extract.zip`. No network, installation access or secret is used.
3. Read the dimensions separately: FILE_INTEGRITY (every file against the signed digest), AUTHENTICITY (VERIFIED only when the signature is valid AND the key is pinned in your trusted list; `NOT_SIGNED` when the extract is explicitly unsigned, e.g. signing OFF; `UNVERIFIED_KEY_PROVENANCE` when no pinned key was supplied), DECLARED_COVERAGE (manifest consistency), key standing (ACTIVE, ROTATED, REVOKED; a strict revocation fails every document of that key), signing environment (a staging key never authenticates a production extract). SOURCE_COMPLETENESS and ATTRIBUTION are never established by a signature.
4. Exit code 0 requires every demanded property; `--require-authentic` or `--require-signed` rejects an unsigned extract. An unsigned extract is still checked for internal consistency, which detects accidental or partial tampering but not a deliberate consistent rewrite.
5. The administrator card "Signing key of exported evidence" (resolver `ft_getSigningKeys_v1`, read only, public data) shows the active key, the full key history, rotation (retired) and revocation standing with reasons. Compare it with your trusted list; the card cannot create, rotate or revoke a key.
