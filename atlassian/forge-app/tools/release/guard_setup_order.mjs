// Production checker: in every job of every workflow, the shared guard-file step must run BEFORE the first step that can start the test suite, directly or indirectly.
// The list of entry points is DERIVED from the repository's own scripts (not typed in): every package.json script and every shell script that reaches vitest / `npm test` (also through
// another script, to any depth) is an entry point, so a new script that starts the suite is covered the moment it exists. A workflow step is an entry point when it runs vitest, `npm test`
// (any flags, `--prefix`, `--silent`), `npm run <entry script>`, or a shell script that is an entry point.
import { parse } from 'yaml';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep, basename } from 'node:path';

export const SETUP = './.github/actions/guard-file';
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage']);
const stripComments = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
const DIRECT = /(?:^|[\s;&|(`\/"'])(?:npx\s+(?:--no-install\s+)?)?vitest(?:\.m?js)?(?=[\s"';&|)]|$)|\bnpm\s+(?:(?:--prefix|-C|--workspace|-w)\s+\S+\s+|--?[A-Za-z-]+\s+)*(?:run(?:-script)?\s+(?:--?[A-Za-z-]+\s+)*)?(?:test|t|tst)(?=\s|$|;|&|\||["'`)])|\b(?:yarn|pnpm)\s+(?:(?:--cwd|-C|--filter|-F|--dir)\s+\S+\s+|--?[A-Za-z-]+\s+)*(?:run(?:-script)?\s+(?:--?[A-Za-z-]+\s+)*)?(?:test|t|tst)(?=\s|$|;|&|\||["'`)])/;
const NPM_RUN = /\bnpm\s+(?:(?:--prefix|-C|--workspace|-w)\s+\S+\s+|--?[A-Za-z-]+\s+)*run(?:-script)?\s+(?:--?[A-Za-z-]+\s+)*([A-Za-z0-9:_.-]+)/g;

// A JavaScript file starts the suite when it launches a child process (spawn/exec family) with vitest or `npm test` / `npm run test*` in it (as a string, an argument list or a path).
const JS_FILE = /\.(?:mjs|cjs|js|mts|cts|ts)$/;
// Starting the runner through its programmatic interface counts too (startVitest / createVitest / an import of vitest/node).
// (built from parts so that this checker's own source never reads as a file that starts the runner)
const RUNNER_API = new RegExp(`\\b(?:${['start', 'create'].map((x) => x + 'Vitest').join('|')})\\b|(?:from\\s*|require\\s*\\(\\s*|import\\s*\\(\\s*)['"\`]${['vitest', 'node'].join('/')}['"\`]`);
const LAUNCHES = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/;
const JS_STARTS_SUITE = /(?:^|[\s'"`,(\[\/])(?:npx\s+(?:--no-install\s+)?)?vitest(?:\.m?js)?(?=[\s'"`,)\]]|$)|['"`]npm(?:\.cmd)?['"`]\s*,\s*\[\s*(?:['"`]--?[A-Za-z-]+['"`]\s*,\s*)*(?:['"`]run(?:-script)?['"`]\s*,\s*)?['"`]test[A-Za-z0-9:_.-]*['"`]|\bnpm\s+(?:--?[A-Za-z-]+\s+)*(?:run\s+)?test(?=[:\s'"`)]|$)/;
const stripJsComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, ' ').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
// Only what a launch call is given counts (its next 400 characters): a file that merely talks about vitest, or that spawns git, is not an entry point.
const launchWindows = (text) => { const t = stripJsComments(text); const out = []; for (const m of t.matchAll(new RegExp(LAUNCHES.source, 'g'))) out.push(t.slice(m.index, m.index + 400)); return out.join('\n'); };
// Argument-list form given to any wrapper (sh('npx', ['vitest', ...]), cmd(..., 'npm', ['run', 'test:ci'])): counts anywhere in the code.
const LIST_FORM = /['"`](?:npx|npm|node)(?:\.cmd)?['"`]\s*,\s*\[\s*(?:['"`]--?[A-Za-z-]+['"`]\s*,\s*)*(?:['"`]run(?:-script)?['"`]\s*,\s*)?['"`](?:vitest(?:\.m?js)?|test[A-Za-z0-9:_.-]*)['"`]|['"`][^'"`\n]*node_modules\/(?:\.bin\/vitest|vitest\/vitest\.m?js)['"`]/;
const jsStartsSuite = (text) => JS_STARTS_SUITE.test(launchWindows(text)) || LIST_FORM.test(stripJsComments(text)) || RUNNER_API.test(stripJsComments(text));

function walk(dir, out = []) {
  let names; try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) { if (SKIP_DIRS.has(n)) continue; const p = join(dir, n); let st; try { st = statSync(p); } catch { continue; } if (st.isDirectory()) walk(p, out); else out.push(p); }
  return out;
}

/** Scripts (package.json scripts, shell scripts) that reach the test runner. Returns { npmScripts: Set<string>, shellScripts: Set<string> (repo-relative paths) }. */
export function deriveEntryPoints(root) {
  const files = walk(root);
  const pkgs = files.filter((f) => basename(f) === 'package.json').map((f) => { try { return JSON.parse(readFileSync(f, 'utf8')).scripts ?? {}; } catch { return {}; } });
  const shells = files.filter((f) => /\.(sh|bash)$/.test(f) || JS_FILE.test(f)).map((f) => ({ rel: relative(root, f).split(sep).join('/'), text: stripComments(readFileSync(f, 'utf8')) }));
  const npmScripts = new Set(), shellScripts = new Set();
  const mentionsShell = (text) => shells.some((s) => shellScripts.has(s.rel) && (text.includes(s.rel) || new RegExp(`(?:^|[\\s/"'])${basename(s.rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s"';&|)]|$)`).test(text)));
  const reaches = (text) => {
    if (DIRECT.test(text)) return true;
    for (const m of text.matchAll(NPM_RUN)) if (npmScripts.has(m[1])) return true;
    return mentionsShell(text);
  };
  const reachesJs = (rel, text) => { if (!JS_FILE.test(rel)) return reaches(text); const w = launchWindows(text); return jsStartsSuite(text) || mentionsShell(w) || [...w.matchAll(NPM_RUN)].some((m) => npmScripts.has(m[1])); };
  for (let changed = true; changed;) {
    changed = false;
    for (const scripts of pkgs) for (const [name, cmd] of Object.entries(scripts)) if (!npmScripts.has(name) && typeof cmd === 'string' && reaches(cmd)) { npmScripts.add(name); changed = true; }
    for (const s of shells) if (!shellScripts.has(s.rel) && reachesJs(s.rel, s.text)) { shellScripts.add(s.rel); changed = true; }
  }
  return { npmScripts, shellScripts };
}

export function isEntryRun(run, entry) {
  const text = stripComments(run);
  if (DIRECT.test(text)) return true;
  for (const m of text.matchAll(NPM_RUN)) if (entry.npmScripts.has(m[1])) return true;
  for (const rel of entry.shellScripts) {
    const b = basename(rel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (text.includes(rel) || new RegExp(`(?:^|[\\s/"'])${b}(?=[\\s"';&|)]|$)`).test(text)) return true;
  }
  return false;
}

export function checkGuardSetupOrder(workflowTexts, entry) {
  if (!entry) throw new Error('checkGuardSetupOrder needs the derived entry points (deriveEntryPoints(root))');
  const why = [];
  for (const [file, text] of Object.entries(workflowTexts)) {
    let doc; try { doc = parse(text); } catch { why.push(`${file}: not valid YAML`); continue; }
    for (const [job, def] of Object.entries(doc?.jobs ?? {})) {
      const steps = def?.steps ?? []; let setupAt = -1, entryAt = -1;
      steps.forEach((s, i) => { if (s.uses === SETUP && setupAt < 0) setupAt = i; if (entryAt < 0 && typeof s.run === 'string' && isEntryRun(s.run, entry)) entryAt = i; });
      if (entryAt >= 0 && (setupAt < 0 || setupAt > entryAt)) why.push(`${file} job ${job}: test entry point at step ${entryAt + 1} (${steps[entryAt].name ?? ''}) is not preceded by the guard-file step`);
      // the keys themselves are refused, whatever their value (if: false, an empty text, an expression, continue-on-error: true)
      if (setupAt >= 0) for (const k of ['if', 'continue-on-error']) if (Object.prototype.hasOwnProperty.call(steps[setupAt], k)) why.push(`${file} job ${job}: the guard-file step must be unconditional and must fail the job: it carries the key ${k}`);
    }
  }
  return why;
}
