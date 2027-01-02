// Project-pinned ESLint (flat config). Always run through `npm run lint` (node_modules/.bin/eslint, version pinned in package.json
// and package-lock.json), never a global eslint: a global binary has no project config, an unpinned version and different defaults.
//
// Scope: atlassian/forge-app/src (backend TypeScript, excluding the separate src/gadget-ui package) and atlassian/forge-app/tools
// (build / verify / audit scripts). tests/, e2e/, scripts/ and generated or vendored code are out of scope (see `ignores`).
//
// Policy (see tools/lint_ratchet.mjs and lint-ratchet.json):
//   - every rule below is an error; there are no warnings;
//   - rules listed in lint-ratchet.json carry pre-existing findings that are recorded per file and may only shrink;
//   - every other rule is zero-tolerance (any finding fails `npm run lint`).
// Deliberately NOT enabled (documented, not silently dropped):
//   - @typescript-eslint/no-explicit-any: the codebase compiles with strict:false / noImplicitAny:false; ~1250 sites, style only.
//   - @typescript-eslint/no-unnecessary-type-assertion: ~710 sites, no defect class (tsc already rejects wrong assertions).
//   - rules requiring strictNullChecks (no-unnecessary-condition, strict-boolean-expressions): tsc runs with strict:false.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

// Underscore-prefixed names are the conventional "intentionally unused" marker (unused parameters, destructured siblings, caught errors).
const UNUSED = { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'all', caughtErrorsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' };

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**', 'dist/**', 'src/gadget-ui/**', 'src/build/**', 'tools/vendor/**', 'tools/.build_meta.*',
      // out of scope (not shipped backend source / tooling)
      'tests/**', 'e2e/**', 'scripts/**', 'site/**', 'docs/**', 'audit/**', 'audit_artifacts/**', 'audit_reports/**', 'proof/**',
      // deliberately unsafe inputs of the static scanner (they must contain what the rules flag); they are still scanned by the scanner's own fixture check
      'tools/audit/v3_1/semgrep/fixtures/**',
      'enterprise/**', 'marketplace/**', 'legal/**', 'variants/**', '*.js', '*.ts', '*.cjs',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },

  // Backend TypeScript (type-aware): recommended + the correctness rules that matter for an async Forge backend.
  {
    files: ['src/**/*.ts', 'tools/**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      parserOptions: { project: ['./tsconfig.eslint.json'], tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', UNUSED],
      // Promise correctness (floating / unawaited / non-thenable await / promise in a boolean condition or void callback).
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  // Node scripts under tools/ (plain JavaScript, not type-checked).
  {
    files: ['tools/**/*.{js,mjs,cjs}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', UNUSED] },
  },
  // Gates that evaluate code inside a browser page (page.evaluate callbacks).
  {
    files: ['tools/devtools_gate.js', 'tools/devtools_resize_gate.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
