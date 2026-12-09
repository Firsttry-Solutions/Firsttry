# Evidence Integrity and Determinism

This document explains how the project reduces nondeterminism in generated evidence and what reviewers should expect.

Determinism approach (evidence-backed)
- The repository includes a determinism harness and operator verification tests (see tests under `tests/credibility/_harness` and related files). These harnesses freeze time, seed randomness, and trap external network calls in tests to minimize flaky outputs.
- Deterministic test runs are used to validate export formats and evidence structure prior to submission. See the submission freeze artifacts for test logs.

How false positives are minimized
- Deterministic seeds and fixed timestamps in the test harness reduce variability in proof-of-life outputs.
- Operator verification tests assert expected evidence fields and report generation behavior; failures are investigated before release.

What the app's stored digests show
- The scan record and the export carry SHA-256 content digests that the app computes and stores itself. They show that a given byte sequence has a given digest; they do not show that the stored record was not modified, because the app and its storage compute and hold both. The export is not tamper-evident.

Integrity checks (repository release process, not the running app)
- The submission freeze includes SHA256 checksums in `SHA256SUMS.txt` for packaged release artifacts (see freeze bundle). Consumers may verify checksums to ensure artifact integrity.

Limitations
- Determinism is enforced within the harness and CI; runtime behavior in production may differ because Forge runtime scheduling and external platform timing can vary. The harness reduces nondeterminism but does not alter platform scheduling guarantees.

## R77 C4: format 6 is always emitted; unsigned is explicit

The production export (owner pack and delegated scoped extract) always emits pack format 6 with the declared-coverage manifest (sections PRESENT/ABSENT/UNKNOWN with reasons, counts, digests, scope declaration, pinned heads, pending counts). Signing stays behind `ENTERPRISE_SIGNED_EXPORT` (default OFF). With signing OFF or unavailable the signature file is `UNSIGNED` with a reason (`NOT_SIGNED_SIGNING_DISABLED`, `SIGNING_KEY_UNAVAILABLE`, `SIGNING_ENVIRONMENT_UNSET`) and the verifier reports AUTHENTICITY `NOT_SIGNED`; `--require-signed` or a pinned fingerprint rejects it.

An unsigned pack detects accidental or partial tampering: any file edit, section removal or coverage-manifest edit that is inconsistent with `manifest.json`, the file digests or the coverage manifest. It does NOT detect a deliberate rewrite that recomputes every digest and rewrites the unsigned manifests consistently, and it never proves who produced the pack. Only a signature checked against an independently obtained key fingerprint proves origin. Format 5 packs still verify, with the weaker-guarantee disclosure.
