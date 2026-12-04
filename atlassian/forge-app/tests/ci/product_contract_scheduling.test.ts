/**
 * Product contract for scheduling and claims (R18 trace). The five-minute backbone is intentionally NOT wired: current
 * supported mechanisms are the daily drift monitor, the opt-in weekly snapshot (default OFF) and the authenticated,
 * user-initiated refreshNow. This test keeps the manifest from silently adding sub-daily triggers, public web triggers,
 * or advertising real-time behaviour that does not exist.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import YAML from 'yaml';

const APP = path.resolve(__dirname, '..', '..');
const manifest = YAML.parse(fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8'));

describe('manifest product contract', () => {
  it('has no public webtrigger module', () => {
    // HARNESS BRANCH: only the one static harness trigger may exist.
    expect((manifest.modules.webtrigger ?? []).map((w: any) => w.key)).toEqual(['ft-harness-trigger']);
  });
  it('registers no scheduled trigger: the daily drift monitor (mock baseline) and the opt-in weekly job delivered no customer outcome and were removed', () => {
    expect(manifest.modules.scheduledTrigger ?? []).toEqual([]);
    expect((manifest.modules.function ?? []).map((f: any) => f.key)).toEqual(['get-status-snapshot-fn', 'ft-harness-fn']);
  });
  it('does not advertise real-time behaviour', () => {
    const text = JSON.stringify(manifest.modules['jira:dashboardGadget']);
    expect(text).not.toMatch(/real[- ]?time|live monitoring|continuous/i);
  });
  it('no resolver key can enable a schedule that no longer exists', () => {
    const src = fs.readFileSync(path.join(APP, 'src/gadget-resolver.ts'), 'utf8');
    expect(src).not.toMatch(/resolver\.define\('ft_v565_schedule/);
  });
});
