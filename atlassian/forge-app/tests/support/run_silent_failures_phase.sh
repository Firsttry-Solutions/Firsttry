#!/usr/bin/env bash
# Runs audit phase 10 (lib/silent_failures.sh) of tools/audit/v3_1 against an arbitrary repository directory. Used by tests/audit/silent_failures_fixtures_r77.test.ts.
# usage: run_silent_failures_phase.sh <repo dir to scan> <real forge-app dir holding tools/audit/v3_1/lib>
set -uo pipefail
REPO_DIR="$(cd "$1" && pwd)"; export REPO_DIR
LIB="$2/tools/audit/v3_1/lib"
E="$(mktemp -d /tmp/ft_sf_fixture_XXXXXX)"; export E
# shellcheck disable=SC1091
source "$LIB/common.sh"; source "$LIB/scoring.sh"; source "$LIB/silent_failures.sh"
run_silent_failures
