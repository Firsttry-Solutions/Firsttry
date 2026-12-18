# Verifying a FirstTry scoped extract offline (R77)

Status: staging key only; signed export is OFF by default (`ENTERPRISE_SIGNED_EXPORT`). Nothing here is hosted-proven or published for production.

A delegated auditor extract is a ZIP. You can check it on your own machine, with no network, no Jira access and no FirstTry account. You need Node 18 or later and two files obtained **independently of the extract**: `tools/verify_scoped_extract.mjs` and `tools/verify_evidence_pack.mjs` (same folder). The tool has no dependencies.

```
node verify_scoped_extract.mjs --trusted-key-fingerprint <fingerprint-from-the-administrator> --require-authentic extract.zip
```

- `--trusted-key-fingerprint` takes the full SHA-256 fingerprint of the signing key, or the first 32 or more hex characters (spaces allowed). Get it from the person who administers the installation (Jira gadget card "Signing key of exported evidence") and from a second channel. Repeat the option to trust several keys, for example after a rotation.
- `--trusted-keys <list.json>` takes a published key list instead; `--key-history <file>` takes the exported key history so a revoked key is detected; `--environment staging|production` refuses a key labelled for the other environment; `--expect-installation <digest>` refuses an extract of another installation; `--json` prints the full result.
- Exit code 0 with `--require-authentic` means: every file is unchanged since signing, the signature has the scoped-extract purpose (`scoped-extract-v1`, a pack signature cannot be replayed), and the key matches the fingerprint you supplied and is not revoked.

## What the result means

| Result | Meaning |
|---|---|
| `AUTHENTICITY: VERIFIED` | Unchanged since signing, and signed by the key you pinned. |
| `AUTHENTICITY: UNVERIFIED_KEY_PROVENANCE` | **Internal consistency only.** The files agree with each other and with a signature made by the key embedded in the extract. Because you did not pin a fingerprint obtained independently, who issued the extract is not established. |
| `AUTHENTICITY: NOT_SIGNED` | No signature. Integrity of the files against each other only. |
| `KEY_REVOKED`, `KEY_NOT_TRUSTED`, `SIGNATURE_INVALID` | Rejected. Any one-byte change, or an edit whose digests were recomputed, ends here or in a file-integrity failure. |
| `VERIFIED_BUT_KEY_LATER_REVOKED` | Signed before the key was revoked; read the revocation reason before relying on it. |

A signature does not show that every source record is in the extract (`SOURCE_COMPLETENESS` is never established), does not name who performed any action (`ATTRIBUTION`), and says nothing about a compliance status. The extract contains only the records inside the auditor's grant.
