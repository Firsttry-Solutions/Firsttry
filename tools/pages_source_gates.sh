#!/usr/bin/env bash
# pages_source_gates.sh - the source-level gates shared by the validation workflow and the deploy workflow, so the two can
# never drift apart. Run from the repo root. Fails on the first failing gate.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/atlassian/forge-app"
# enterprise_docs_gate.sh is BLOCKING. Its step 1 (forge CLI / trivy prerequisite check) is non-fatal inside the gate by design:
# those tools are not installed on CI runners, so tool-based evidence (forge lint, trivy scan) is NOT verified by this gate;
# step 11 (evidence bundle artifacts) only runs when a docs/evidence/*_release bundle exists. All other checks run and fail closed.
bash tools/enterprise_docs_gate.sh
node tools/md_link_check.mjs
node tools/truth_claims_gate.mjs
node tools/email_integrity_gate.mjs
bash tools/verify_contacts_consistent.sh
node tools/verify_claims_denylist.mjs --sources
AUDIT_DIR="${AUDIT_DIR:-$(mktemp -d)}" node tools/audit_trust_portal_source_full.mjs
cd "$ROOT"
bash tools/build_pages.sh --check
