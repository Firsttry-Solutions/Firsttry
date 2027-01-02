// REL-24: the stored-shape inventory is generated from the code. The committed lock must equal a fresh run; a family with no file using it, or an entity not in the manifest, turns this red.
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const ROOT = join(__dirname, '..', '..');
const fresh = () => JSON.parse(execFileSync(process.execPath, [join(ROOT, 'tools/stored_shapes_inventory.mjs')], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }).toString());
describe('REL-24 stored-shape inventory', () => {
  const now = fresh(); const lock = JSON.parse(readFileSync(join(ROOT, 'tests/ci/stored_shapes.lock.json'), 'utf8'));
  it('the lock equals a fresh run (regenerate with: node tools/stored_shapes_inventory.mjs --write; never by hand)', () => { expect(now).toEqual(lock); });
  it('every key family, including the recordKind families, has at least one file that uses it', () => { expect(now.families.filter((f: any) => f.files.length === 0).map((f: any) => f.id)).toEqual([]); expect(now.families.some((f: any) => f.recordKind)).toBe(true); });
  it('the three entity rows are present, and hand-written checks are counted next to compileStrict ones', () => { expect(now.entities).toEqual(['ftlock', 'ftjob', 'ftgov']); expect(now.checkers.some((c: any) => c.kind === 'hand-written')).toBe(true); expect(now.checkers.some((c: any) => c.kind === 'compileStrict')).toBe(true); });
  it('the job, control and flags checks are in the inventory', () => { const names = now.checkers.map((c: any) => c.file); for (const f of ['collection/jobModel', 'collection/installationControl', 'collection/controlFlags']) expect(names.some((n: string) => n.includes(f)), f).toBe(true); });
});
