// @vitest-environment jsdom
/** OPS-BACKUP / OPS-LICENCE gadget screens (R77): driven by clicks in jsdom; the fake invoke is the REAL resolver modules over a SYNTHETIC Jira. Presentation only. */
import { describe, it, expect } from 'vitest';
import { wireOpsBackupJourneys } from '../../../../src/gadget-ui/src/governance/opsBackupJourney';
import { backupWorld } from '../../../support/r77/backupWorld.mts';

const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (id: string) => { const el = document.getElementById(id) as HTMLElement | null; expect(el, id).not.toBeNull(); el!.click(); await flush(); };
function ui(over: Parameters<typeof backupWorld>[0] = {}) {
  const w = backupWorld(over); document.body.innerHTML = '';
  const roots = wireOpsBackupJourneys((k, p) => w.invoke(k.startsWith('ft_opsBackup') ? 'backup' : 'licence', k, p, 1), document); return { w, roots };
}

describe('ops backup and licence screens', () => {
  it('two closed sections; nothing is requested until opened; unwired says "not available" and offers no control', async () => {
    const u = ui({ wired: false }); expect(u.roots).toHaveLength(2); expect(u.w.log).toHaveLength(0);
    for (const r of u.roots) { await open(r); expect(r.textContent).toMatch(/not available in this installation/i); expect(r.querySelectorAll('button')).toHaveLength(0); } expect(u.w.log).toHaveLength(0);
  });
  it('coverage lists every class with reasons and never calls the portable export restorable; create -> differences -> queue are driven by clicks and write nothing to Jira', async () => {
    const u = ui(); await open(u.roots[0]); const t = u.roots[0].textContent ?? ''; expect(t).toMatch(/not a backup product/); expect(t).toMatch(/Issues[^.]*NOT_COVERED/i); expect(t).toMatch(/NO_SNAPSHOT_COLLECTED/);
    expect(u.roots[0].textContent).not.toMatch(/Portable[^.]*: RESTORABLE/i);
    await click('ft-ob-run'); expect(document.getElementById('ft-ob-status')!.textContent).toMatch(/DONE snap_/); const sid = /snap_[0-9a-f]+/.exec(document.getElementById('ft-ob-status')!.textContent ?? '')![0];
    u.w.jira.fields.get('customfield_10001')!.state = 'TRASHED'; (document.getElementById('ft-ob-sid') as HTMLInputElement).value = sid;
    await click('ft-ob-diff'); expect(document.getElementById('ft-ob-out')!.textContent).toMatch(/FIELD_IS_IN_THE_TRASH/); await click('ft-ob-rec'); expect(document.getElementById('ft-ob-status')!.textContent).toMatch(/Queued 1/);
    await click('ft-ob-exp'); expect(document.getElementById('ft-ob-status')!.textContent).toMatch(/cannot be restored from/); expect(u.w.jira.posts).toHaveLength(0); expect(u.w.jira.deletes).toHaveLength(0);
  });
  it('licence section states measured counts, the unsupported list and no saving; a bad id is refused with a stated reason', async () => {
    const u = ui(); await open(u.roots[1]); const t = u.roots[1].textContent ?? ''; expect(t).toMatch(/Savings: NONE_CLAIMED|No measured account collection/); expect(t).toMatch(/Deactivating or deleting an account/); expect(t).not.toMatch(/\$|EUR|USD/);
    (document.getElementById('ft-ol-rid') as HTMLInputElement).value = 'nope'; await click('ft-ol-rev'); expect(document.getElementById('ft-ol-status')!.textContent).toMatch(/Not recorded/);
  });
});
