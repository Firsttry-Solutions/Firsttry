// Wiring of the integration-results gate in the deploy and install workflows: the gate step must be EXACTLY the reviewed step (a whole-step comparison, so "|| true", "set +e", GITHUB_SHA in place of the
// validated candidate, continue-on-error, an if: or any other added key all turn it red) and the verify job may carry only the reviewed keys.
export const GATE_STEP_BODY = [
  '        env:',
  '          GH_TOKEN: ${{ github.token }}',
  '        run: |',
  '          set -euo pipefail',
  '          CANDIDATE="$(node -p "require(\'$RUNNER_TEMP/request.validated.json\').candidate_sha")"',
  '          node "$RUNNER_TEMP/val/.github/forge-guarded/integration_results_gate.mjs" "$CANDIDATE"',
];
export const GATE_STEP_NAME = 'Both guard integration results for the exact candidate commit (31 tests each, 0 skipped), before anything is consumed';
/** the shell text of the reviewed step exactly as a runner would hand it to bash (the lines of GATE_STEP_BODY after `run: |`, indentation removed) */
export const GATE_RUN_TEXT = GATE_STEP_BODY.slice(GATE_STEP_BODY.indexOf('        run: |') + 1).map((l) => l.slice(10)).join('\n') + '\n';
/** The lines of the (single) step of a workflow that calls the gate, wherever it stands: [name line, ...body lines]; null if none or more than one. */
export function gateStepLines(workflowText) {
  const lines = workflowText.split('\n'); const idx = lines.reduce((a, l, i) => (l.includes('integration_results_gate.mjs') ? [...a, i] : a), []);
  if (idx.length !== 1) return null;
  let start = idx[0]; while (start >= 0 && !/^      - /.test(lines[start])) start--;
  let end = idx[0] + 1; while (end < lines.length && !/^      - /.test(lines[end])) end++;
  return lines.slice(start, end).filter((l, i, a) => !(i === a.length - 1 && l.trim() === ''));
}
/** the one step a replay may leave out: only in the verify job, only the whole reviewed step (name + body). Anything else that mentions the gate is NOT left out (it runs, and fails without GitHub). */
export function isReviewedGateStep(job, name, run, env) { return job === 'verify' && name === GATE_STEP_NAME && run === GATE_RUN_TEXT && Object.keys(env ?? {}).length === 1 && env.GH_TOKEN === '${{ github.token }}'; }
export const VERIFY_JOB_KEYS = ['name', 'if', 'runs-on', 'timeout-minutes', 'env', 'permissions', 'outputs', 'steps'];
export function verifyJobText(t) { const a = t.indexOf('\n  verify:\n'); if (a < 0) return null; const m = /\n  [a-z-]+:\n/g; m.lastIndex = a + 12; const b = m.exec(t); return t.slice(a, b ? b.index : t.length); }
/** Returns the list of problems (empty = wired as reviewed). */
export function gateWiringProblems(workflowText, name = 'workflow') {
  const why = []; const v = verifyJobText(workflowText);
  const whole = workflowText.split('\n').filter((l) => l.includes('integration_results_gate.mjs')).length; if (whole !== 1) why.push(`${name}: the gate script is named ${whole} times in the whole workflow, expected exactly once (a second copy in another job is not allowed)`);
  if (v === null) return [`${name}: no verify job`];
  const keys = [...v.matchAll(/^    ([a-z][a-z-]*):/gm)].map((m) => m[1]);
  for (const k of keys) if (!VERIFY_JOB_KEYS.includes(k)) why.push(`${name}: the verify job carries the key "${k}" that is not in the reviewed set (${VERIFY_JOB_KEYS.join(', ')})`);
  for (const k of VERIFY_JOB_KEYS) if (!keys.includes(k)) why.push(`${name}: the verify job lacks the key "${k}"`);
  if (!/\n    permissions:\n      contents: read\n      actions: read\n/.test(v)) why.push(`${name}: the verify job permissions are not exactly contents: read, actions: read`);
  const lines = v.split('\n'); const idx = lines.reduce((a, l, i) => (l.includes('integration_results_gate.mjs') ? [...a, i] : a), []);
  if (idx.length !== 1) { why.push(`${name}: the gate is called ${idx.length} times, expected exactly once`); return why; }
  let start = idx[0]; while (start >= 0 && !/^      - /.test(lines[start])) start--;
  let end = idx[0] + 1; while (end < lines.length && !/^      - /.test(lines[end])) end++;
  const step = lines.slice(start, end).filter((l, i, a) => !(i === a.length - 1 && l.trim() === ''));
  if (step[0] !== `      - name: ${GATE_STEP_NAME}`) why.push(`${name}: the gate step has another name or form`);
  const body = step.slice(1);
  if (body.length !== GATE_STEP_BODY.length || body.some((l, i) => l !== GATE_STEP_BODY[i])) why.push(`${name}: the gate step is not exactly the reviewed step (whole-step comparison)`);
  // nothing before the gate in the verify job may switch error handling off for the rest of the job
  const before = lines.slice(0, start).join('\n'); if (/continue-on-error|set \+e|\|\| true/.test(before)) why.push(`${name}: a step before the gate switches off error handling`);
  const validated = lines.findIndex((l) => /^        id: v$/.test(l)); const approval = lines.findIndex((l) => /^        id: vc$/.test(l));
  if (!(validated >= 0 && validated < start && start < approval)) why.push(`${name}: the gate does not stand after the request validation and before the approval verification`);
  return why;
}
