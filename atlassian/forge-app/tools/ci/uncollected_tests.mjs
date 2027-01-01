// A tracked test file under src/ that no command collects is a test that never runs. The vitest configuration collects tests/**/*.ts only, so every tracked test-shaped file under src/ must be in the
// register (tests/ci/uncollected_src_tests.json) with a reason, the result of its last run and the sha256 of the file as reviewed; anything else is red. Pure function: the caller supplies the lists.
export const TEST_SHAPED = /(?:\.(?:test|spec|selftest)\.(?:ts|tsx|js|jsx|mjs|cjs)$)|(?:\/__tests__\/[^/]+\.(?:ts|tsx|js|jsx|mjs|cjs)$)/;
export const isTestShaped = (p) => TEST_SHAPED.test(p);
/** tracked: repo-relative paths under src/ (from git); register: { files: { path: { disposition, reason, lastRun, sha256 } } }; shaOf(path) -> sha256 or null; collectedByAnyCommand(path) -> boolean */
export function checkUncollected(tracked, register, shaOf, collectedByAnyCommand = () => false) {
  const why = []; const reg = register?.files ?? {};
  const cands = tracked.filter(isTestShaped).filter((p) => !collectedByAnyCommand(p));
  for (const p of cands) {
    const e = reg[p];
    if (!e) { why.push(`${p}: a tracked test file under src/ that no command collects and that is not in the register`); continue; }
    if (e.disposition !== 'quarantined') why.push(`${p}: disposition must be "quarantined"`);
    if (typeof e.reason !== 'string' || e.reason.trim().length < 20) why.push(`${p}: the register needs a reason of at least 20 characters`);
    if (typeof e.lastRun !== 'string' || e.lastRun.trim().length < 5) why.push(`${p}: the register needs the result of the last run`);
    if (shaOf(p) !== e.sha256) why.push(`${p}: the file changed since it was reviewed (sha256 differs from the register)`);
  }
  for (const p of Object.keys(reg)) {
    if (!tracked.includes(p)) why.push(`${p}: register entry for a file that is not tracked any more (remove the entry)`);
    else if (collectedByAnyCommand(p)) why.push(`${p}: register entry for a file that is collected now (remove the entry)`);
  }
  return why;
}
