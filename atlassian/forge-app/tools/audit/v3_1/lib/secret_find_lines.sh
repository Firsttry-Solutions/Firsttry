# Helpers of phase 02. A find is reported ONLY by place, pattern number and sha256 of the whole line; the text of a line is never written to a file or to the output.
# FT_PATS is the array of patterns (set by the caller). Temporary files are removed by the caller's trap.
ft_patnums() { # stdin-free: $1 = line text; prints the numbers (1-based) of the patterns that match it, comma separated
  local i n=""; for i in "${!FT_PATS[@]}"; do if printf '%s' "$1" | rg -P -q -e "${FT_PATS[$i]}" 2>/dev/null; then n+="${n:+,}$((i + 1))"; fi; done; printf '%s' "${n:-0}"
}
ft_linehash() { printf '%s' "$1" | sha256sum | cut -d' ' -f1; }
ft_emit_finds() { # $1 kind (commit|tag) $2 object $3 text file $4 finds file; one line per find: kind, object, path, sha256, pattern numbers
  local out l n t p h
  out=$(rg -a -n -P --no-filename "${FT_ARGS[@]}" "$3" 2>/dev/null) || true
  [ -n "$out" ] || return 0
  while IFS= read -r l; do
    n="${l%%:*}"; t="${l#*:}"; p=""
    if [ "$1" = commit ]; then p=$(awk -v n="$n" '/^diff --(git|cc|combined) /{p=$0; if (p ~ /^diff --git /) sub(/^.* b\//,"",p); else sub(/^diff --[a-z]+ /,"",p)} NR==n{print p; exit}' "$3"); fi
    printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$p" "$(ft_linehash "$t")" "$(ft_patnums "$t")" >> "$4"
  done <<< "$out"
}
