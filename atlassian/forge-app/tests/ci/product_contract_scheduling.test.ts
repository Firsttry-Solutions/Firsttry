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
    expect(Object.keys(manifest.modules)).not.toContain('webtrigger');
  });
  it('registers exactly ONE scheduled trigger: the hourly collection pump (R66), a no-op unless an administrator opted in; never fiveMinute; no other trigger', () => {
    expect((manifest.modules.scheduledTrigger ?? []).map((t: any) => [t.key, t.function, t.interval])).toEqual([['ft-collection-pump', 'ft-collection-pump-fn', 'hour']]);
    expect((manifest.modules.function ?? []).map((f: any) => f.key)).toEqual(['get-status-snapshot-fn', 'ft-collection-pump-fn', 'ft-collection-consumer-fn']);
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
