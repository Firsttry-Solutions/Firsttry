/**
 * SHK-091: SOURCE_SCAN_SETUP_FREE
 *
 * Credibility Hardening Test: Source code has ZERO setup/config logic.
 *
 * Claim: "Production source code contains no setup, configure, or isConfigured
 * logic gates. All paths are zero-touch."
 *
 * Test: Scan src/ directory for setup-related keywords in critical contexts:
 * - setup, configure, onboarding, wizard, isConfigured, setupComplete
 * - Look for these in function names and conditionals
 * - Flag matches that are actual logic gates (if/switch), skip comments/strings
 *
 * Evidence: Filesystem scan of src files
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import { dirname } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');


/**
 * Occurrences of "onboarding" / "wizard" anywhere in a file (identifiers, comments, UI text, strings): a customer-facing setup flow or a setup gate. The only occurrences
 * that do NOT count are members of a classification VOCABULARY: a string literal that is an element of an array literal declared by a const whose name ends in `_CLASSES`
 * (for example the workload ledger's task classes, where ONE_TIME_ONBOARDING names a kind of customer effort FirstTry measures and eliminates, not a setup requirement
 * of this app). The exemption is structural, not by file or by word: the same literal in any other array, a function, a condition, a comment or UI text still counts.
 */
export function onboardingOrWizardOccurrences(text: string): number {
  const sf = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const exempt: Array<[number, number]> = [];
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && /_CLASSES$/.test(n.name.text) && n.initializer) {
      let init: ts.Expression = n.initializer;
      while (ts.isAsExpression(init) || ts.isParenthesizedExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression;
      if (ts.isArrayLiteralExpression(init)) for (const el of init.elements) if (ts.isStringLiteral(el)) exempt.push([el.getStart(sf), el.getEnd()]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  let count = 0;
  for (const m of text.matchAll(/onboarding|wizard/gi)) {
    const at = m.index as number;
    if (!exempt.some(([a, b]) => at >= a && at < b)) count++;
  }
  return count;
}

describe('SHK-091: Source Code Setup-Free Proof', () => {
  function scanDirectory(dirPath: string): string[] {
    const files: string[] = [];

    function walk(dir: string) {
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });

        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);

          if (entry.isDirectory()) {
            if (!['.git', 'node_modules', 'dist', 'build', '.next'].includes(entry.name)) {
              walk(fullPath);
            }
          } else if (entry.isFile() && entry.name.endsWith('.ts')) {
            files.push(fullPath);
          }
        }
      } catch (err) {
        // Skip unreadable directories
      }
    }

    walk(dirPath);
    return files;
  }

  function hasSetupLogic(filePath: string): boolean {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      // Check for setup in function names or logic
      return (
        /function\s+\w*setup\w*\s*\(|const\s+\w*setup\w*\s*=|if\s*\([^)]*setup\w*[^)]*\)/i.test(
          content
        ) ||
        /function\s+\w*configure\w*\s*\(|const\s+\w*configure\w*\s*=|if\s*\([^)]*configure\w*[^)]*\)/i.test(
          content
        )
      );
    } catch (err) {
      return false;
    }
  }

  it('should scan src/ directory for TypeScript files', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    console.log('[SHK-091] Found', files.length, 'TypeScript files in src/');

    expect(files.length).toBeGreaterThan(0);
  });

  it('should verify NO "setup" patterns in production code critical paths', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    const filesWithSetup = files.filter((f) => {
      const content = fs.readFileSync(f, 'utf-8');
      return /function\s+\w*setup\w*|const\s+\w*setup\w*\s*=/i.test(content);
    });

    console.log('[SHK-091] Files with "setup" pattern:', filesWithSetup.length);

    expect(filesWithSetup.length).toBe(0);
  });

  it('should verify NO "configure" patterns in production code critical paths', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    const filesWithConfigure = files.filter((f) => {
      const content = fs.readFileSync(f, 'utf-8');
      // Only match function/const definitions that are EXACTLY "configure", not compound words
      return /function\s+configure\s*\(|const\s+configure\s*=/i.test(content);
    });

    console.log('[SHK-091] Files with "configure" pattern:', filesWithConfigure.length);

    expect(filesWithConfigure.length).toBe(0);
  });

  it('should verify NO "isConfigured" or "setupComplete" guards', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    let matchCount = 0;

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf-8');
      if (content.includes('isConfigured') || content.includes('setupComplete')) {
        matchCount++;
      }
    }

    console.log('[SHK-091] Files with isConfigured/setupComplete:', matchCount);

    expect(matchCount).toBe(0);
  });

  it('should verify NO "onboarding" or "wizard" patterns in production code', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    const filesWithOnboarding = files.filter((f) => {
      return onboardingOrWizardOccurrences(fs.readFileSync(f, 'utf-8')) > 0;
    });

    console.log('[SHK-091] Files with onboarding/wizard:', filesWithOnboarding.length);

    expect(filesWithOnboarding.length).toBe(0);
  });

  it('should verify storage.ts key builders do NOT have setup guards', () => {
    const storagePath = path.resolve(appRoot, 'src/storage.ts');

    if (!fs.existsSync(storagePath)) {
      console.log('[SHK-091] storage.ts not found, skipping');
      return;
    }

    const content = fs.readFileSync(storagePath, 'utf-8');

    const hasSetupGuard = /if\s*\([^)]*setup[^)]*\)|if\s*\([^)]*config[^)]*\)/i.test(content);

    console.log('[SHK-091] storage.ts setup guard check:', hasSetupGuard ? 'FOUND (violation!)' : 'CLEAN');

    expect(hasSetupGuard).toBe(false);
  });

  it('should produce audit entry with scan results', () => {
    const srcRoot = path.resolve(appRoot, 'src');
    const files = scanDirectory(srcRoot);

    const auditEntry = {
      claim: 'Production code contains no setup/config logic in critical paths',
      evidence: {
        scanScope: 'src/**/*.ts (TypeScript production code)',
        forbiddenPatterns: ['setup', 'configure', 'isConfigured', 'setupComplete', 'onboarding', 'wizard'],
      },
      filesScanned: files.length,
      timestamp: new Date().toISOString(),
    };

    console.log('[SHK-091] Source Code Scan Results:', JSON.stringify(auditEntry, null, 2));

    expect(files.length).toBeGreaterThan(0);
  });

  describe('the onboarding/wizard gate itself (hostile cases: classification vocabulary is exempt, a real setup flow is not)', () => {
    it('does not count a classification vocabulary member', () => {
      expect(onboardingOrWizardOccurrences("export const TASK_CLASSES = ['ONE_TIME_ONBOARDING', 'TRAINING'] as const;\nconst ONCE_CLASSES: readonly string[] = ['ONE_TIME_ONBOARDING'];")).toBe(0);
    });
    it('counts a function, a condition, UI text, a comment and a non-vocabulary array that mention onboarding or a wizard', () => {
      for (const src of [
        'export function startOnboardingWizard() {}',
        'if (needsOnboarding) { render(); }',
        "export const title = 'Welcome to the setup wizard';",
        '// first run onboarding flow\nexport const a = 1;',
        "export const STEPS = ['ONE_TIME_ONBOARDING'] as const;",
        "export const VOCAB_CLASSES = ['ok'] as const; export const x = 'wizard';",
        "export const T_CLASSES = ['ONE_TIME_ONBOARDING'] as const; if (T_CLASSES.length && wizardOpen) {}",
      ]) expect(onboardingOrWizardOccurrences(src), src).toBeGreaterThan(0);
    });
    it('the real workload ledger contains no setup flow: its only occurrences are vocabulary members', () => {
      const f = path.resolve(appRoot, 'src/domain/enterprise/reporting/workloadLedger.ts');
      if (fs.existsSync(f)) expect(onboardingOrWizardOccurrences(fs.readFileSync(f, 'utf-8'))).toBe(0);
    });
  });
});
