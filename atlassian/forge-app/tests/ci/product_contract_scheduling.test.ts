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
  it('only day or week scheduled triggers (no sub-daily polling without a reviewed decision)', () => {
    const intervals = (manifest.modules.scheduledTrigger ?? []).map((t: any) => t.interval).sort();
    expect(intervals).toEqual(['day', 'week']);
  });
  it('does not advertise real-time behaviour', () => {
    const text = JSON.stringify(manifest.modules['jira:dashboardGadget']);
    expect(text).not.toMatch(/real[- ]?time|live monitoring|continuous/i);
  });
  it('the weekly snapshot is opt-in: its handler gates on a stored enable flag defaulting to OFF', () => {
    const src = fs.readFileSync(path.join(APP, 'src/jobs/v565/snapshotScheduleKickoff.ts'), 'utf8');
    expect(src).toContain('default OFF');
    expect(src).toContain('SCHEDULE_ENABLED_KEY');
  });
});
