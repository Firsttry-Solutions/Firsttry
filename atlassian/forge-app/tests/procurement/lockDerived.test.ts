/** Stale generated hashes, SBOMs and licence inventories are detected BEFORE the long suite (the PR #79 failure mode), and refresh restores them. Uses a temp copy; never touches the repo files. */
import { describe, it, expect } from 'vitest';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain ESM tool
import { driftOf, refresh, expectedDerived } from '../../tools/procurement/lock_derived.mjs';

const APP = join(__dirname, '../..');
function copy() {
  const d = mkdtempSync(join(tmpdir(), 'ft-lockderived-'));
  for (const f of ['package-lock.json', 'src/gadget-ui/package-lock.json', 'tools/procurement/licence_policy.json', 'docs/evidence/baselines/package-lock.json.sha256', 'site/evidence/baselines/package-lock.json.sha256', 'docs/trust/generated/sbom_forge_app.cdx.json', 'docs/trust/generated/sbom_gadget_ui.cdx.json', 'docs/trust/generated/licence_inventory.json']) {
    mkdirSync(join(d, f, '..'), { recursive: true }); cpSync(join(APP, f), join(d, f));
  }
  return d;
}
describe('lock-derived artifacts', () => {
  it('the committed repository state has no drift', () => { expect(driftOf(APP)).toEqual([]); });
  it('a lockfile change with no regeneration is reported with every stale file; refresh clears it', () => {
    const d = copy(); const p = join(d, 'package-lock.json'); const lock = JSON.parse(readFileSync(p, 'utf8'));
    const k = Object.keys(lock.packages).find((x) => x && !lock.packages[x].dev)!; lock.packages[k].version = '999.0.0'; writeFileSync(p, JSON.stringify(lock, null, 2) + '\n');
    const drift = driftOf(d); expect(drift).toContain('docs/evidence/baselines/package-lock.json.sha256'); expect(drift).toContain('docs/trust/generated/sbom_forge_app.cdx.json');
    refresh(d); expect(driftOf(d)).toEqual([]);
  });
  it('a hand-edited baseline hash, SBOM or inventory is each detected, and a missing derived file is drift', () => {
    for (const f of ['docs/evidence/baselines/package-lock.json.sha256', 'site/evidence/baselines/package-lock.json.sha256', 'docs/trust/generated/sbom_gadget_ui.cdx.json', 'docs/trust/generated/licence_inventory.json']) {
      const d = copy(); writeFileSync(join(d, f), readFileSync(join(d, f), 'utf8') + ' '); expect(driftOf(d), f).toEqual([f]);
    }
    const d = copy(); writeFileSync(join(d, 'docs/trust/generated/licence_inventory.json'), ''); expect(driftOf(d)).toContain('docs/trust/generated/licence_inventory.json');
  });
  it('the expected set is exactly the five files the pinned gates compare', () => { expect([...expectedDerived(APP).keys()].sort()).toEqual(['docs/evidence/baselines/package-lock.json.sha256', 'docs/trust/generated/licence_inventory.json', 'docs/trust/generated/sbom_forge_app.cdx.json', 'docs/trust/generated/sbom_gadget_ui.cdx.json', 'site/evidence/baselines/package-lock.json.sha256']); });
});
