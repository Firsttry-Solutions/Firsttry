// Builds a throw-away copy of src/ in which ONLY src/gadget-ui/src/main.ts differs (FT_L0_MODE = false, so the legacy dashboard path runs); everything else is a symlink to the real file,
// so every module the page imports is the real one. Used by the hostile-value tests of the legacy panels (they are not reachable in the shipped L0 mode).
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function legacyMainCopy(appRoot: string, transform: (text: string) => string = (t) => t): string {
  const real = join(appRoot, 'src'); mkdirSync(join(appRoot, '.tmp-legacy'), { recursive: true }); const tmp = mkdtempSync(join(appRoot, '.tmp-legacy', 'c-')); const dst = join(tmp, 'src');
  mkdirSync(join(dst, 'gadget-ui', 'src'), { recursive: true });
  for (const n of readdirSync(real)) if (n !== 'gadget-ui') symlinkSync(join(real, n), join(dst, n));
  for (const n of readdirSync(join(real, 'gadget-ui'))) if (n !== 'src') symlinkSync(join(real, 'gadget-ui', n), join(dst, 'gadget-ui', n));
  for (const n of readdirSync(join(real, 'gadget-ui', 'src'))) if (n !== 'main.ts') symlinkSync(join(real, 'gadget-ui', 'src', n), join(dst, 'gadget-ui', 'src', n));
  let text = readFileSync(join(real, 'gadget-ui', 'src', 'main.ts'), 'utf8');
  if (!text.includes('const FT_L0_MODE = true;')) throw new Error('FT_L0_MODE line not found');
  text = transform(text.replace('const FT_L0_MODE = true;', 'const FT_L0_MODE = false;'));
  writeFileSync(join(dst, 'gadget-ui', 'src', 'main.ts'), text);
  return join(dst, 'gadget-ui', 'src', 'main.ts');
}
/** Remove every copy made by legacyMainCopy (call from afterAll). */
export function removeLegacyCopies(appRoot: string): void { rmSync(join(appRoot, '.tmp-legacy'), { recursive: true, force: true }); }
