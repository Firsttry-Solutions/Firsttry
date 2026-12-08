# Key publication, fingerprint pinning, rotation and revocation (R76G)

Status: **documentation of owner actions only**. Nothing in this document has been published, no signing key has been enabled in production, and the signing wiring is OFF by default. Evidence class: IMPLEMENTED and CI_PROVEN locally (simulated stores, real export protocol, real ZIP bytes, real offline verifier). Not HOSTED, not PRODUCTION, not CUSTOMER.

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
5. Delegated extracts: verify with `verifyScopedExtract` (src/domain/enterprise/reporting/scopedExtractSigning.ts) using the same pinned fingerprint. A command-line verifier for extracts is a residual item (see section 8).

## 5. Historical-key verification

Rotation retires the previous generation and keeps it in the key history (`ft:gov:v1:ectl:sigkeys`, public data only). Old packs still verify as long as their fingerprint is in the pinned set. Keep every fingerprint ever pinned in the trusted file together with the date range it covered. A pack signed by a retired key verifies; a pack signed by a revoked key follows section 7.

## 6. Rotation (owner action)

1. Rotate through the receipt key store (`rotate()`); the new generation signs from the next export; the previous key stays in the history as retired.
2. Publish the new fingerprint through the chosen channel BEFORE customers see packs signed by it; customers add it to their trusted set (they keep the old one).
3. Verify one pack end to end with the new pin. There is no resolver key that triggers rotation or exports the key history today (no new resolver key was added); rotation is a deployment/maintenance procedure until one is approved.

## 7. Revocation (owner action)

- Ordinary revocation (key retired for hygiene): append-only revocation record with an instant; packs generated before it verify as `VERIFIED_BUT_KEY_LATER_REVOKED` (instant printed), packs at or after it fail (`KEY_REVOKED`). The verifier needs the history file: `--key-history <file>` (export of the `sigkeys` record).
- Compromise: strict revocation; every pack of that key fails, because the signing instant is signer-asserted and a thief can back-date it. Rotate, publish the new fingerprint and the revocation list, ask customers to re-pin; packs signed earlier by the compromised key then fail for pinned verifiers.
- The repository keeps `docs/enterprise/receipt_key_revocations.json` (schema `ft.receipt-key-revocations.v1`, currently empty) as the vendor-side list for deletion receipts; publication of it is an owner action.

## 8. Residual limitations (not hidden)

- The signer is the app code under the installation identity: whoever can run it can sign; back-dating is possible without strict revocation.
- First-use trust: a customer who pins a fingerprint taken from a pack trusts that pack once.
- No command-line verifier for scoped extracts yet; `verifyScopedExtract` is tested but is a library function.
- No in-app display of the fingerprint or key history export; no resolver triggers rotation or revocation.
- The chain segment of the owner pack is declared ABSENT (`CHAIN_SEGMENT_NOT_AVAILABLE`) in the production wiring until a chain reader is wired; it is disclosed in the signed manifest, never implied.
- Hosted behaviour (Forge secret storage under load, concurrent exports across invocations) and customer use are unproven.
