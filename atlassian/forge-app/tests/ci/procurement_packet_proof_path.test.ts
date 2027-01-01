import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const APP = join(__dirname, '..', '..');
describe('procurement packet names a determinism test that exists and tests determinism', () => {
  const src = readFileSync(join(APP, 'src', 'phase9', 'procurement_packet.ts'), 'utf8');
  const m = src.match(/determinism_test_location: '([^']+)'/);
  it('the named file exists, is under tests/ (collected) and is about determinism', () => {
    expect(m).not.toBeNull(); const p = m![1];
    expect(p).toMatch(/^tests\/.+\.test\.ts$/); expect(existsSync(join(APP, p)), p).toBe(true);
    expect(readFileSync(join(APP, p), 'utf8')).toMatch(/determinis/i);
  });
});
