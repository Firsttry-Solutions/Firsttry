<!-- BEGIN SUPERSEDED BANNER (added by owner decision, R77-CONV-11; the original text below is unchanged) -->
# SUPERSEDED - DO NOT DEPLOY

**This document is superseded by the owner decision recorded in `FROZEN_HISTORICAL_NOTICE.md` (same directory).**

- This directory is **prohibited as a future authorised deployment source**. Do not run `forge deploy`, `forge install --upgrade`, `forge lint` for release, or any CI/CD, freeze-lock, reviewer-demo or marketplace-submission step from it, whatever the text below says.
- The supported source is `atlassian/forge-app/`. The statement below that this directory is the "single authoritative source" was true only as of its declaration date (2026-03-08) and is **withdrawn**.
- The text below is preserved verbatim as a historical record. It is not an instruction.
- Evidence about whether this tree was ever deployed, and what is unknown, is in `FROZEN_HISTORICAL_NOTICE.md` and `SUPERSEDED_DEPLOYMENT_INSTRUCTIONS.md`.
<!-- END SUPERSEDED BANNER -->

---

# ✅ AUTHORITATIVE MARKETPLACE RELEASE SOURCE

**Status**: ACTIVE — canonical production source  
**Declared authoritative**: 2026-03-08  
**Supersedes**: `atlassian/forge-app/` (comparison-only, non-authoritative)

---

## This directory is the single authoritative source for:

- `forge deploy` (run from this directory)
- `forge install --upgrade` (run from this directory)
- CI/CD pipelines
- Freeze lock generation
- Reviewer demo infrastructure
- Marketplace listing submission
- All live production references

## Non-authoritative (comparison only)

```
atlassian/forge-app/
```

`atlassian/forge-app/` is retained as a read-only comparison reference only.  
It must NOT be used for any deploy, upgrade, listing, or proof operation.

## Canonical source proof

- **Manifest**: `FirstTry---Audit-Evidence-for-Jira/manifest.yml`
- **Freeze lock**: `FirstTry---Audit-Evidence-for-Jira/audit/FREEZE_LOCK.json`
- **Reviewer gate**: `FirstTry---Audit-Evidence-for-Jira/audit/reviewer_ready_gate.sh`
- **Audit evidence**: `audit_artifacts/vendor_tree_release_readiness_20260308T050102Z/`
