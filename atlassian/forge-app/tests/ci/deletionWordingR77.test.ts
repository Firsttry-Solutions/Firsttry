/** R77 C8: the deletion UI wording is bounded by the registry and the receipt, never unconditional. Pins the corrected strings. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const UI = join(__dirname, '../../src/gadget-ui/src');
const main = readFileSync(join(UI, 'main.ts'), 'utf8'); const mapper = readFileSync(join(UI, 'l0_snapshot_mapper.ts'), 'utf8');
describe('deletion wording', () => {
  it('the DELETED status text names the registry scope, the receipt and kept-by-design records; the unconditional sentence is gone', () => {
    expect(main).not.toContain("'Stored evidence deleted.'");
    expect(main).toContain('The registered stored records were deleted and read back as absent. The signed receipt lists what was checked and any record kept by design.');
  });
  it('DELETED_IDENTIFIED and TRANCHE_DELETED never read as complete', () => {
    expect(main).toContain('Completeness could not be proven, so records the app could not enumerate may remain; see the receipt for the limits.');
    expect(main).toContain('The oldest part of the stored evidence was deleted. More remains, and the deletion is not complete.');
  });
  it('the Delete-stored-evidence paragraph scopes retention to legacy snapshots, defers other retention to the receipt, and discloses the registry limit', () => {
    expect(mapper).not.toMatch(/"Snapshots are kept for 90 days/);
    for (const t of ['How long snapshots are kept, and how far back the history can answer, is shown (computed for this site)', 'other stored records follow the retention shown in the deletion receipt', 'lists any record kept by design', 'outside its storage registry) is not covered', 'Atlassian keeps soft-deleted copies and backups']) expect(mapper, t).toContain(t);
  });
});
