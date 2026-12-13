// @vitest-environment jsdom
/**
 * LMR-03 through the REAL gadget mount (mountGovernanceAdmin) with an invoke bound to the REAL enterprise registry over the simulated platform. Inbox (default, no egress): empty state, alerts harvested by the pump step
 * appear, acknowledge works, the shipped shape shows external delivery as OFF with no form. Destination (flag ON + adapter, test world only): save through the UI stores the address in secret storage only, the page keeps
 * no address, removal needs a confirmation. A non-administrator sees a refusal. LOCALLY_REACHABLE only; no hosted claim.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';
import { alertFromCampaignLimit, alertFromCampaignDeadlines } from '../../../src/domain/enterprise/alerting/sources';
import { raiseAlert } from '../../../src/domain/enterprise/alerting/engine';
import { memSecretPort, fakeDelivery, evt, SLACK_URL } from '../../support/alerting/alertingFakes.mts';

const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const mk = (o: { flag?: boolean; admin?: boolean } = {}) => {
  const secrets = memSecretPort(); const a = makeAcceptance({ identity: 'ON', alerting: { secrets, delivery: fakeDelivery() }, ...(o.flag ? { extraEnv: { ENTERPRISE_ALERT_EGRESS: 'ON' } } : {}) } as never);
  const calls: string[] = [];
  const open = () => { document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); a.transport.script = o.admin === false ? 'NOT_ADMIN' : 'ADMIN'; mountGovernanceAdmin(host, async (k, p) => { calls.push(k); return a.call(k, p, { accountId: o.admin === false ? 'SYN_user' : 'SYN_admin' }, LICENSE.active as never); }); return q(host, '#ft-alerts-mount'); };
  return { a, secrets, calls, open };
};

describe('alerts panel (real mount + real resolvers)', () => {
  it('shipped shape: empty inbox, an alert appears after it is raised, acknowledge works, external delivery shown OFF with no form and nothing sent', async () => {
    const { a, open, secrets } = mk(); let p = open(); await flush();
    expect(p.getAttribute('data-ft-alerts-panel')).toBe('1'); expect(q(p, '[data-ft-alerts-inbox]').getAttribute('data-ft-state')).toBe('EMPTY'); expect(p.textContent).toMatch(/No alerts yet/);
    expect(q(p, '[data-ft-alerts-egress]').textContent).toMatch(/switched off/); expect(p.querySelector('[data-ft-alerts-url]')).toBeNull(); expect(p.querySelector('[data-ft-alerts-clear]')).toBeNull();
    const alerting = { kv: a.deps.kv, secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env } as never;
    expect(await raiseAlert(alerting, evt())).toMatchObject({ status: 'RAISED' });
    p = open(); await flush(); expect(q(p, '[data-ft-alerts-inbox]').getAttribute('data-ft-state')).toBe('READY'); expect(p.querySelectorAll('[data-ft-alert]').length).toBe(1);
    q<HTMLButtonElement>(p, '[data-ft-alert-ack]').click(); await flush(); expect(p.textContent).toMatch(/Acknowledged/); expect(p.querySelector('[data-ft-alert-ack]')).toBeNull();
    expect(secrets.m.size).toBe(0);
  });
  it('fatigue: repeats are grouped into one digest line with the suppressed count, marked in the list (nothing deleted); no names in the panel', async () => {
    const { a, open, secrets } = mk(); const alerting = { kv: a.deps.kv, secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env } as never;
    for (let i = 0; i < 3; i++) await raiseAlert(alerting, evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:0${i}:00.000Z` }));
    const p = open(); await flush(); const g = p.querySelectorAll('[data-ft-alert-group]'); expect(g).toHaveLength(1); expect(g[0].textContent).toMatch(/3 alerts \(2 repeats suppressed\)/); expect(g[0].getAttribute('data-ft-alert-suppressed')).toBe('2');
    expect(p.querySelectorAll('[data-ft-alert]').length).toBe(3); expect((p.textContent ?? '').match(/repeat, not sent again/g)).toHaveLength(2); expect(p.querySelector('[data-ft-alerts-suppressed-note]')!.textContent).toMatch(/nothing is deleted/);
    expect(p.textContent).not.toMatch(/@|accountId|customfield|PROJ/);
  });
  it('fatigue: a worsening condition is shown at once, never folded into the repeat count', async () => {
    const { a, open, secrets } = mk(); const alerting = { kv: a.deps.kv, secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env } as never;
    await raiseAlert(alerting, evt({ sourceId: 'src-0001', occurredAtUtc: '2026-06-01T11:00:00.000Z' })); await raiseAlert(alerting, evt({ sourceId: 'src-0002', occurredAtUtc: '2026-06-01T11:01:00.000Z' })); await raiseAlert(alerting, evt({ sourceId: 'src-0003', occurredAtUtc: '2026-06-01T11:02:00.000Z', severity: 'CRITICAL', count: 8 }));
    const p = open(); await flush(); expect(p.querySelector('[data-ft-alert-group]')!.textContent).toMatch(/3 alerts \(1 repeat suppressed\).*worst CRITICAL.*1 change reported at once/); expect(p.textContent).toMatch(/changed since the last alert/); expect((p.textContent ?? '').match(/repeat, not sent again/g)).toHaveLength(1);
  });
  it('CRITICAL VISIBILITY through the real resolver and panel: an old unresolved CRITICAL alert stays visible, counted and acknowledgeable when 30 newer lower-severity alerts exist', async () => {
    const { a, open, secrets } = mk(); const alerting = { kv: a.deps.kv, secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env } as never;
    await raiseAlert(alerting, evt({ severity: 'CRITICAL', sourceId: 'src-crit1', occurredAtUtc: '2026-05-01T00:00:00.000Z' }));
    for (let i = 0; i < 30; i++) await raiseAlert(alerting, evt({ severity: 'LOW', count: i + 1, sourceId: `src-${String(i).padStart(4, '0')}`, occurredAtUtc: `2026-06-01T10:${String(i).padStart(2, '0')}:00.000Z` }));
    let p = open(); await flush(); expect(p.querySelector('[data-ft-alerts-critical-head]')!.textContent).toMatch(/^1 critical alert not yet acknowledged/); expect(p.querySelectorAll('[data-ft-alert-critical]')).toHaveLength(1); expect(p.querySelectorAll('[data-ft-alert]').length).toBe(20);   // the latest list is capped at 20 and does not contain it
    q<HTMLButtonElement>(p, '[data-ft-alert-critical] [data-ft-alert-ack]').click(); await flush(); p = open(); await flush(); expect(p.querySelector('[data-ft-alerts-critical-head]')).toBeNull();
  });
  it('G10 three states: reviews due show a count; "unable to calculate reminders" is a distinct row with its own title and explanation and NO count (never 0)', async () => {
    const { a, open, secrets } = mk(); const alerting = { kv: a.deps.kv, secrets, clock: a.deps.clock, env: (a.deps as any).alerting.env } as never;
    const now = Date.parse('2026-06-01T12:00:00.000Z'); const iso = new Date(now).toISOString();
    const due = alertFromCampaignDeadlines({ rows: [{ campaignId: 'cmp_' + 'a'.repeat(32), state: 'ACTIVE', dueAtUtc: new Date(now + 86_400_000).toISOString(), itemsTotal: 9, itemsDecided: 2 }], activeTotal: 1, overdueTotal: null } as never, now, iso)!;
    expect(await raiseAlert(alerting, due)).toMatchObject({ status: 'RAISED' }); expect(await raiseAlert(alerting, alertFromCampaignLimit(iso))).toMatchObject({ status: 'RAISED' });
    const p = open(); await flush(); const rows = p.querySelectorAll('[data-ft-alert]'); expect(rows).toHaveLength(2);
    const lim = q(p, '[data-ft-alert-kind="REVIEW_REMINDER_LIMIT"]'); const dueRow = q(p, '[data-ft-alert-kind="REVIEW_REMINDER"]');
    expect(dueRow.textContent).toMatch(/Reviews are waiting for a reviewer/); expect(dueRow.querySelector('[data-ft-alert-count]')!.textContent).toBe('7');
    expect(lim.textContent).toMatch(/Reminders could not be calculated/); expect(lim.textContent).toMatch(/coverage is incomplete or the processing limit was reached/); expect(lim.textContent).not.toMatch(/waiting for a reviewer/);
    expect(lim.querySelector('[data-ft-alert-count]')!.textContent).toBe('Not calculated'); expect(lim.querySelector('[data-ft-alert-explain]')).not.toBeNull(); expect(lim.textContent).not.toMatch(/\b0\b/);
  });
  it('a non-administrator gets a visible refusal, not an empty inbox', async () => {
    const { open } = mk({ admin: false }); const p = open(); await flush();
    expect(q(p, '[data-ft-alerts-inbox] [data-ft-state]').getAttribute('data-ft-state')).toMatch(/UNAUTHORISED_OR_REFUSED|ERROR/); expect(p.querySelector('[data-ft-alert]')).toBeNull();
  });
  it('destination (flag ON + adapter, test world): saved through the UI, address only in secret storage, never in the page; removal needs confirmation and clears the secret', async () => {
    const { open, secrets } = mk({ flag: true }); let p = open(); await flush();
    expect(q(p, '[data-ft-alerts-destination]').getAttribute('data-ft-egress')).toBe('AVAILABLE');
    q<HTMLInputElement>(p, '[data-ft-alerts-url]').value = SLACK_URL; q<HTMLButtonElement>(p, '[data-ft-alerts-save]').click(); await flush();
    expect(secrets.m.size).toBe(1); expect(document.body.innerHTML).not.toContain(SLACK_URL); expect(q(p, '[data-ft-alerts-current]').textContent).toMatch(/SLACK at https:\/\/hooks\.slack\.com/);
    expect(q<HTMLInputElement>(p, '[data-ft-alerts-url]').value).toBe('');
    q<HTMLButtonElement>(p, '[data-ft-alerts-clear]').click(); await flush(); expect(secrets.m.size).toBe(1);   // first click only arms
    q<HTMLButtonElement>(p, '[data-ft-alerts-clear]').click(); await flush(); expect(secrets.m.size).toBe(0); expect(p.querySelector('[data-ft-alerts-current]')).toBeNull();
    p = open(); await flush(); q<HTMLInputElement>(p, '[data-ft-alerts-url]').value = 'https://169.254.169.254/x'; q<HTMLButtonElement>(p, '[data-ft-alerts-save]').click(); await flush();
    expect(q(p, '[data-ft-alerts-note]').textContent).toMatch(/not accepted/); expect(secrets.m.size).toBe(0);
  });
});
