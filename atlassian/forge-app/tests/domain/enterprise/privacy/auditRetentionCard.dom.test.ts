// @vitest-environment jsdom
/** R76 AUDIT3 gadget retention card: rendered by the REAL dashboard renderer, wired by wireAuditRetention; every number and the truncation warning come from the server, an increase needs the acknowledgement the server asks for, a reduction is offered in every state, no timers, only the registered key. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderL0Dashboard, mapL0SnapshotResponse } from '../../../../src/gadget-ui/src/l0_snapshot_mapper';
import { wireAuditRetention } from '../../../../src/gadget-ui/src/governance/auditRetention';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const click = async (id: string) => { (document.getElementById(id) as HTMLElement).click(); await flush(); };
const text = (id: string) => document.getElementById(id)!.textContent ?? '';
const rt = (over: Record<string, unknown> = {}) => ({ ttlDays: 365, cap: 5000, trimAgeDays: 364, retainedEvents: 4200, eventsPerDay: 400, rateBasis: 'OBSERVED', effectiveRetentionDays: 12.5, effectiveIsUpperBound: false, bindingLimit: 'CAP', droppedByCap: 0, droppedByAge: 0, warning: true,
  warningText: 'At the current rate (about 400 events per day) the 5000-event cap is reached in about 2 days; older events will then be removed. Effective retention is about 12.5 days, not 365.', cost: { retainedEventsMax: 5000, storedBytesMax: 3_000_000, kvsWritesPerDay: 1200, kvsReadsPerDay: 1200 }, ...over });
const get = (over: Record<string, unknown> = {}) => ({ ok: true, data: { settings: { ttlDays: 365, cap: 5000 }, seq: 0, retention: rt(over) } });
const boot = async (invoke: (k: string, p: any) => Promise<any>) => { document.body.innerHTML = ''; document.body.appendChild(renderL0Dashboard(mapL0SnapshotResponse({}))); wireAuditRetention(invoke); await flush(); };

describe('audit retention card (gadget)', () => {
  it('shows the COMPUTED effective retention (never the configured 365 as a promise) and the truncation warning from the server; no timers; only the registered key', async () => {
    await boot(async () => get());
    expect(document.querySelector('details.l0-audit-retention')).not.toBeNull();
    expect(text('ft-art-state')).toMatch(/Effective retention: about 12\.5 days at about 400 events per day/); expect(text('ft-art-state')).toMatch(/age limit 365 days, cap 5,000 events/);
    const w = document.getElementById('ft-art-warning')!; expect(w.hidden).toBe(false); expect(w.getAttribute('role')).toBe('alert'); expect(w.textContent).toMatch(/^Truncation warning: .*not 365/);
    expect(text('ft-art-cost')).toMatch(/at most 5,000 events, about 2\.9 MB stored, about 1200 storage writes/);
    expect((document.getElementById('ft-art-ttl') as HTMLInputElement).value).toBe('365'); expect((document.getElementById('ft-art-cap') as HTMLInputElement).value).toBe('5000');
    const src = readFileSync('src/gadget-ui/src/governance/auditRetention.ts', 'utf8'); expect([...new Set([...src.matchAll(/'(ft_[A-Za-z]+_v1)'/g)].map((m) => m[1]))]).toEqual(['ft_auditRetention_v1']);
    const reg = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers))); expect(reg.has('ft_auditRetention_v1')).toBe(true);
    expect(/setTimeout|setInterval|requestAnimationFrame|innerHTML/.test(src)).toBe(false);
  });
  it('no warning and an upper bound when the rate is not estimable; the warning element stays hidden', async () => {
    await boot(async () => get({ warning: false, warningText: null, eventsPerDay: null, effectiveIsUpperBound: true, effectiveRetentionDays: 364, rateBasis: 'INSUFFICIENT_HISTORY', cost: { retainedEventsMax: 5000, storedBytesMax: 3_000_000, kvsWritesPerDay: null, kvsReadsPerDay: null } }));
    expect(document.getElementById('ft-art-warning')!.hidden).toBe(true); expect(text('ft-art-state')).toMatch(/at most 364 days \(the event rate cannot be estimated yet\)/); expect(text('ft-art-cost')).toMatch(/worst case/);
  });
  it('an INCREASE preview shows the acknowledgement; SET sends the version it saw and the acknowledgement; a reduction needs none; a refusal is shown and nothing is claimed', async () => {
    const calls: Array<[string, any]> = [];
    await boot(async (k, p) => { calls.push([k, p]); if (p.action === 'GET') return get({ warning: false, warningText: null });
      if (p.action === 'PREVIEW') return { ok: true, data: { settings: { ttlDays: 365, cap: 5000 }, seq: 0, proposal: { change: p.cap > 5000 ? 'INCREASE' : 'REDUCTION', cost: { retainedEventsMax: p.cap, storedBytesMax: p.cap * 600, kvsWritesPerDay: null, kvsReadsPerDay: null } } } };
      if (p.cap > 5000 && p.acknowledgeProjectedCost !== true) return { ok: false, code: 'INCREASE_NEEDS_COST_ACKNOWLEDGEMENT', message: 'Raising the retention stores and trims more data. Review the projected cost and confirm it.' };
      return { ok: true, data: { status: 'APPLIED', settings: { ttlDays: p.ttlDays, cap: p.cap }, seq: 1, retention: rt({ cap: p.cap, warning: false, warningText: null }) } }; });
    (document.getElementById('ft-art-cap') as HTMLInputElement).value = '9000'; await click('ft-art-preview-btn');
    expect((document.getElementById('ft-art-ack-row') as HTMLElement).hidden).toBe(false); expect(text('ft-art-status')).toMatch(/An increase: it needs an active licence or trial/);
    await click('ft-art-save-btn'); expect(calls.at(-1)).toEqual(['ft_auditRetention_v1', { action: 'SET', ttlDays: 365, cap: 9000, expectedSeq: 0, acknowledgeProjectedCost: false }]); expect(text('ft-art-status')).toMatch(/Review the projected cost/);
    (document.getElementById('ft-art-ack') as HTMLInputElement).checked = true; await click('ft-art-save-btn'); expect(calls.at(-1)![1].acknowledgeProjectedCost).toBe(true); expect(text('ft-art-status')).toMatch(/^Saved\./);
    (document.getElementById('ft-art-cap') as HTMLInputElement).value = '1000'; await click('ft-art-preview-btn'); expect((document.getElementById('ft-art-ack-row') as HTMLElement).hidden).toBe(true); expect(text('ft-art-status')).toMatch(/A reduction: it takes effect at once.*always allowed/);
  });
  it('a failed or unauthorised load is stated, not hidden', async () => {
    await boot(async () => ({ ok: false, message: 'Only Jira administrators can view this setting.' })); expect(text('ft-art-state')).toBe('Unavailable.'); expect(text('ft-art-status')).toMatch(/administrators/);
  });
});
