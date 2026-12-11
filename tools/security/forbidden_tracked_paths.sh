#!/usr/bin/env bash
# Fails if a path that previously held credentials or PII is tracked again. Prints paths only, never content.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
PAT='(^|/)(\.playwright-smoke-artifacts/|rg_secrets[^/]*\.txt$|smoke_trace[^/]*\.zip$|S3_INTEGRATION_GUIDE\.md$)'
# Scans the git INDEX and the committed HEAD tree (not the working directory), so a staged or committed path is caught either way.
hits=$( { git ls-files; git ls-tree -r --name-only HEAD 2>/dev/null || true; } | sort -u | grep -E "$PAT" || true)
if [ -n "$hits" ]; then echo "FORBIDDEN_TRACKED_PATHS:"; echo "$hits"; exit 1; fi
echo "forbidden_tracked_paths: OK"
