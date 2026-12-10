#!/usr/bin/env bash
# Deterministic, integrity-verified ripgrep provisioning for CI (no apt, no indefinite retries).
#   1. If a working `rg` is already on PATH (runner image), use it.            (RG_SKIP_PREINSTALLED=1 disables this)
#   2. Otherwise download the PINNED upstream release archive, verify its SHA-256 against the value committed
#      below, extract it, and require a runnable `rg` reporting the pinned version.
# FAILS CLOSED: any download failure, checksum mismatch, missing binary or version mismatch exits non-zero.
# There is no waiver path and no stub: ripgrep stays mandatory for the repository gates.
# Overrides exist ONLY so tests/ci can prove the failure modes against local fixtures (file:// URLs):
#   RG_PIN_URL, RG_PIN_SHA256, RG_PIN_VERSION, RG_INSTALL_DIR, RG_SKIP_PREINSTALLED
set -euo pipefail

RG_PIN_VERSION="${RG_PIN_VERSION:-14.1.1}"
RG_PIN_URL="${RG_PIN_URL:-https://github.com/BurntSushi/ripgrep/releases/download/${RG_PIN_VERSION}/ripgrep-${RG_PIN_VERSION}-x86_64-unknown-linux-musl.tar.gz}"
# SHA-256 of ripgrep-14.1.1-x86_64-unknown-linux-musl.tar.gz (matches the upstream published .sha256 asset).
RG_PIN_SHA256="${RG_PIN_SHA256:-4cf9f2741e6c465ffdb7c26f38056a59e2a2544b51f7cc128ef28337eeae4d8e}"
RG_INSTALL_DIR="${RG_INSTALL_DIR:-${RUNNER_TEMP:-/tmp}/ft-ripgrep-${RG_PIN_VERSION}}"

fail() { echo "ERROR(provision_ripgrep): $*" >&2; exit 1; }

if [ "${RG_SKIP_PREINSTALLED:-0}" != "1" ] && command -v rg >/dev/null 2>&1 && rg --version >/dev/null 2>&1; then
  echo "ripgrep already present: $(command -v rg) ($(rg --version | head -n1))"
  exit 0
fi

case "$RG_PIN_URL" in
  file://*) ;;
  *) [ "$(uname -s)/$(uname -m)" = "Linux/x86_64" ] || fail "pinned archive is linux x86_64 only (got $(uname -s)/$(uname -m))" ;;
esac
case "$RG_PIN_SHA256" in [0-9a-f]*) ;; *) fail "pinned SHA-256 is not a lowercase hex digest" ;; esac
[ "${#RG_PIN_SHA256}" = "64" ] || fail "pinned SHA-256 must be 64 hex characters"

work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
archive="$work/rg.tar.gz"
# Bounded: 3 attempts inside curl, 120s cap per attempt. Not an unbounded retry loop.
curl --fail --silent --show-error --location --retry 3 --retry-delay 2 --max-time 120 -o "$archive" "$RG_PIN_URL" \
  || fail "download failed: $RG_PIN_URL"
actual="$(sha256sum "$archive" | cut -d' ' -f1)"
if [ "$actual" != "$RG_PIN_SHA256" ]; then
  fail "SHA-256 mismatch for pinned ripgrep archive (expected $RG_PIN_SHA256, got $actual); refusing to install"
fi
echo "ripgrep archive SHA-256 verified: $actual"

rm -rf "$RG_INSTALL_DIR"; mkdir -p "$RG_INSTALL_DIR"
tar -xzf "$archive" -C "$work" || fail "archive could not be extracted"
bin="$(find "$work" -type f -name rg -perm -u+x | head -n1)"
[ -n "$bin" ] || fail "no executable 'rg' found in verified archive"
install -m 0755 "$bin" "$RG_INSTALL_DIR/rg"
"$RG_INSTALL_DIR/rg" --version >"$work/ver" 2>&1 || fail "installed rg does not run"
grep -q "ripgrep ${RG_PIN_VERSION}" "$work/ver" || fail "installed rg version is not the pinned ${RG_PIN_VERSION}: $(head -n1 "$work/ver")"

if [ -n "${GITHUB_PATH:-}" ]; then echo "$RG_INSTALL_DIR" >> "$GITHUB_PATH"; fi
export PATH="$RG_INSTALL_DIR:$PATH"
echo "ripgrep provisioned: $RG_INSTALL_DIR/rg ($(head -n1 "$work/ver"))"
