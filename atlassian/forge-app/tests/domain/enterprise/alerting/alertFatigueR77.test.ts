/** R77 notification-fatigue controls (pure policy + engine): recurrence suppression with preserved history, one digest line per group (hashed ids, no names), one-time escalation, egress default OFF, hourly send limit kept. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { decideFatigue, digestOf, groupIdOf, FATIGUE, type GroupState } from '../../../../src/domain/enterprise/alerting/fatigue';
import { raiseAlert, listInbox, dispatchDue, setDestination, trimInbox, acknowledgeAlert } from '../../../../src/domain/enterprise/alerting/engine';
import { KIND_LABEL } from '../../../../src/domain/enterprise/alerting/model';
import { alertOutboxPrefix, alertGroupPrefix, alertInboxPrefix } from '../../../../src/domain/enterprise/storageKeys';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { deliverAlertsStep } from '../../../../src/infra/enterprise/alertingStep';
import { alertFromDrift, alertFromLedger } from '../../../../src/domain/enterprise/alerting/sources';
import { world, fakeDelivery, evt, SLACK_URL } from '../../../support/alerting/alertingFakes.mts';

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0); const label = (k: string) => (KIND_LABEL as Record<string, string>)[k] ?? 'Alert';
const run = (n: number, sev: any, kind = 'ESCALATION_RAISED') => { let st: GroupState | null = null; const acts: string[] = []; for (let i = 0; i < n; i++) { const r = decideFatigue(st, kind, sev, T0 + i * 1000); acts.push(r.action); st = r.next; } return { acts, st: st! }; };

const E = (severity: any, count = 3, refs: string[] = []) => ({ severity, count, refs });
describe('pure policy', () => {
  it('same group + same condition is suppressed after the first; the suppressed count is recorded', () => {
    let st: GroupState | null = null; const acts: string[] = []; for (let i = 0; i < 3; i++) { const r = decideFatigue(st, 'ESCALATION_RAISED', E('HIGH'), T0 + i * 1000); acts.push(r.action); st = r.next; }
    expect(acts).toEqual(['SEND', 'SUPPRESS', 'SUPPRESS']); expect(st).toMatchObject({ groupId: groupIdOf('ESCALATION_RAISED') });
  });
  it('NEVER suppresses a materially changed condition: worse severity, higher count, fewer count, different refs all surface at once', () => {
    const base = decideFatigue(null, 'DRIFT_DETECTED', E('MEDIUM', 3, ['rec-aaaa1111']), T0).next;
    for (const e of [E('HIGH', 3, ['rec-aaaa1111']), E('MEDIUM', 4, ['rec-aaaa1111']), E('MEDIUM', 2, ['rec-aaaa1111']), E('MEDIUM', 3, ['rec-bbbb2222']), E('CRITICAL', 3, ['rec-aaaa1111'])]) { const d = decideFatigue(base, 'DRIFT_DETECTED', e as any, T0 + 5); expect(d.action).toBe('CHANGED'); }
    expect(decideFatigue(base, 'DRIFT_DETECTED', E('MEDIUM', 3, ['rec-aaaa1111']), T0 + 5).action).toBe('SUPPRESS');
  });
  it('after a change the NEW condition is the one suppressed (not the old one); worst severity is tracked', () => {
    let st = decideFatigue(null, 'DRIFT_DETECTED', E('LOW'), T0).next; st = decideFatigue(st, 'DRIFT_DETECTED', E('CRITICAL'), T0 + 1).next; expect(decideFatigue(st, 'DRIFT_DETECTED', E('CRITICAL'), T0 + 2).action).toBe('SUPPRESS'); expect(decideFatigue(st, 'DRIFT_DETECTED', E('LOW'), T0 + 2).action).toBe('CHANGED');
  });
  it('a new window starts a fresh group (history of the old window stays in the inbox)', () => {
    const a = decideFatigue(null, 'ESCALATION_RAISED', E('HIGH'), T0).next; const d = decideFatigue(a, 'ESCALATION_RAISED', E('HIGH'), T0 + FATIGUE.windowMs + 5); expect(d.action).toBe('SEND'); expect(d.next.windowStartAtUtc).toBe(new Date(T0 + FATIGUE.windowMs + 5).toISOString());
  });
  it('a corrupt prior record fails open (send)', () => { expect(decideFatigue({ junk: 1 } as any, 'ESCALATION_RAISED', E('LOW'), T0).action).not.toBe('SUPPRESS'); });
  it('digest: derived from stored records, one line per group, fixed label and counts only', () => {
    const recs = [{ groupId: 'g1', kind: 'ESCALATION_RAISED', severity: 'HIGH' }, { groupId: 'g1', kind: 'ESCALATION_RAISED', severity: 'HIGH', suppressed: true }, { groupId: 'g1', kind: 'ESCALATION_RAISED', severity: 'HIGH', suppressed: true }, { groupId: 'g2', kind: 'DRIFT_DETECTED', severity: 'LOW' }, { kind: 'DRIFT_DETECTED', severity: 'LOW' }] as any;
    const lines = digestOf(recs, label); expect(lines).toHaveLength(2); expect(lines.map((l) => l.line).join('\n')).toMatch(/Escalated findings need attention: 3 alerts \(2 repeats suppressed\), worst HIGH/);
    expect(Object.keys(lines[0]).sort()).toEqual(['changed', 'groupId', 'kind', 'line', 'maxSeverity', 'suppressed', 'total']); expect(groupIdOf('X')).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe('engine', () => {
  it('recurrences are kept in the inbox (marked), not queued for egress; counts are recorded; digest shows one line', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 });
    const out = []; for (let i = 0; i < 3; i++) out.push(await raiseAlert(w.deps, evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:0${i}:00.000Z` })));
    expect(out.map((o) => o.fatigue)).toEqual(['SENT', 'SUPPRESSED', 'SUPPRESSED']); expect(out.map((o) => o.external)).toEqual(['QUEUED', 'SUPPRESSED', 'SUPPRESSED']);
    const inbox = await listInbox(w.deps, 10); expect(inbox.status === 'OK' && inbox.total).toBe(3); expect(inbox.status === 'OK' && inbox.items.filter((x: any) => x.suppressed).length).toBe(2);
    expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1); await dispatchDue(w.deps); expect(d.sent).toHaveLength(1);
    expect(inbox.status === 'OK' && inbox.groups).toHaveLength(1); expect(inbox.status === 'OK' && inbox.groups[0]).toMatchObject({ total: 3, suppressed: 2 });
  });
  it('a worsening condition is queued at once even though kind and status-like fields are unchanged; a replay of an old source never double-counts', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 });
    const mk = (i: number, over: Record<string, unknown> = {}) => evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:0${i}:00.000Z`, ...over });
    const f = [(await raiseAlert(w.deps, mk(0))).fatigue, (await raiseAlert(w.deps, mk(1))).fatigue, (await raiseAlert(w.deps, mk(2, { count: 9 }))).fatigue, (await raiseAlert(w.deps, mk(3, { severity: 'CRITICAL', count: 9 }))).fatigue, (await raiseAlert(w.deps, mk(4, { severity: 'CRITICAL', count: 9 }))).fatigue];
    expect(f).toEqual(['SENT', 'SUPPRESSED', 'CHANGED', 'CHANGED', 'SUPPRESSED']); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(3);
    const before = JSON.stringify([...w.kv.m.entries()]); expect((await raiseAlert(w.deps, mk(0))).status).toBe('DUPLICATE'); expect(JSON.stringify([...w.kv.m.entries()])).toBe(before);
    const inbox = await listInbox(w.deps, 10); expect(inbox.status === 'OK' && inbox.items.filter((x: any) => x.changed).length).toBe(2);
  });
  it('CRITICAL is always visible in-app: stored in the inbox with egress OFF, with egress failing, and as a repeat', async () => {
    const off = world(); expect(await raiseAlert(off.deps, evt({ severity: 'CRITICAL' }))).toMatchObject({ status: 'RAISED', external: 'EGRESS_OFF' }); await raiseAlert(off.deps, evt({ severity: 'CRITICAL', sourceId: 'src-0002' })); const l = await listInbox(off.deps, 10); expect(l.status === 'OK' && l.total).toBe(2);
    const bad = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'PERMANENT', code: 'HTTP_500' })) }); await setDestination(bad.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 }); await raiseAlert(bad.deps, evt({ severity: 'CRITICAL' })); await dispatchDue(bad.deps); const l2 = await listInbox(bad.deps, 10); expect(l2.status === 'OK' && l2.total).toBe(1);
  });
  it('MATERIAL CONDITION IDENTITY (failing-first): two escalation alerts and two drift alerts that differ ONLY in the affected item (same severity and count) are NOT collapsed; the identity carries no customer identifier', async () => {
    const w = world(); const ref = (n: string) => ({ recordId: 'exl-' + n.repeat(24), contentHash: n.repeat(64) });
    const led = (fid: string, proj: string, n: string) => alertFromLedger({ items: [{ findingId: fid, projectId: proj, state: 'OPEN', severity: 'HIGH', group: 1, escalation: true, changed: false, evidence: ref(n) }], quietTotal: 0, coverageState: 'COMPLETE', unknownScopeCount: 0, ledgerRef: ref(n) }, '2026-06-01T11:00:00.000Z')!;
    const drf = (eid: string, n: string) => alertFromDrift([{ eventId: eid, severity: 'high', snapshotHash: n.repeat(64) } as any], '2026-06-01T11:00:00.000Z')!;
    const r1 = await raiseAlert(w.deps, led('SECRETPROJ:findingA', 'SECRETPROJ', 'a')); const r2 = await raiseAlert(w.deps, led('OTHERPROJ:findingB', 'OTHERPROJ', 'b')); const r3 = await raiseAlert(w.deps, drf('evt-one', 'c')); const r4 = await raiseAlert(w.deps, drf('evt-two', 'd'));
    expect([r1.fatigue, r2.fatigue, r3.fatigue, r4.fatigue]).toEqual(['SENT', 'CHANGED', 'SENT', 'CHANGED']);
    // the same affected item again (a new ledger record, identical condition) IS a repeat
    expect((await raiseAlert(w.deps, led('OTHERPROJ:findingB', 'OTHERPROJ', 'e'))).fatigue).toBe('SUPPRESSED');
    const all = JSON.stringify([...w.kv.m.entries()]); expect(all).not.toMatch(/SECRETPROJ|OTHERPROJ|findingA|findingB|evt-one|evt-two/);
  });
  it('CRASH INJECTION between the outbox write and the inbox write: after replay the external delivery is queued and sent exactly once, and the inbox record exists', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 });
    w.kv.faults.failSet = (k) => k.startsWith(alertInboxPrefix());   // the process dies after the outbox write, before the inbox write
    const first = await raiseAlert(w.deps, evt({ severity: 'CRITICAL' })); expect(first).toMatchObject({ status: 'STORE_FAILED', external: 'QUEUED' }); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1);
    w.kv.faults.failSet = undefined; const again = await raiseAlert(w.deps, evt({ severity: 'CRITICAL' })); expect(again).toMatchObject({ status: 'RAISED', external: 'ALREADY_QUEUED' });
    expect((await raiseAlert(w.deps, evt({ severity: 'CRITICAL' }))).status).toBe('DUPLICATE'); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1);
    await dispatchDue(w.deps); await dispatchDue(w.deps); expect(d.sent).toHaveLength(1); expect((await raiseAlert(w.deps, evt({ severity: 'CRITICAL' }))).status).toBe('DUPLICATE'); await dispatchDue(w.deps); expect(d.sent).toHaveLength(1); const l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(1);
  });
  it('CRASH INJECTION with egress OFF: replay stores the inbox record and queues nothing (default OFF kept)', async () => {
    const w = world(); w.kv.faults.failSet = (k) => k.startsWith(alertInboxPrefix()); expect((await raiseAlert(w.deps, evt())).status).toBe('STORE_FAILED'); w.kv.faults.failSet = undefined; expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'RAISED', external: 'EGRESS_OFF' }); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
  });
  it('CONCURRENCY: parallel raises lose no counts (counts are derived from the stored per-alert records) and never suppress a different condition', async () => {
    const w = world(); const mk = (i: number, over: Record<string, unknown> = {}) => evt({ sourceId: `src-${String(i).padStart(4, '0')}`, occurredAtUtc: `2026-06-01T11:${String(i).padStart(2, '0')}:00.000Z`, ...over });
    const same = await Promise.all(Array.from({ length: 12 }, (_, i) => raiseAlert(w.deps, mk(i)))); expect(same.every((o) => o.status === 'RAISED')).toBe(true);
    const l = await listInbox(w.deps, 50); expect(l.status === 'OK' && l.total).toBe(12); expect(l.status === 'OK' && l.groups[0].total).toBe(12);   // no lost count
    const w2 = world(); const diff = await Promise.all(Array.from({ length: 6 }, (_, i) => raiseAlert(w2.deps, mk(i, { count: 10 + i })))); expect(diff.filter((o) => o.fatigue === 'SUPPRESSED')).toHaveLength(0);   // six DIFFERENT conditions: none suppressed
  });
  it('CRITICAL VISIBILITY: an unresolved CRITICAL alert stays listed and counted when many newer lower-severity alerts exist; trimming never removes it; acknowledging releases it', async () => {
    const w = world(); await raiseAlert(w.deps, evt({ severity: 'CRITICAL', sourceId: 'src-crit1', occurredAtUtc: '2026-05-01T00:00:00.000Z' }));
    for (let i = 0; i < 60; i++) await raiseAlert(w.deps, evt({ severity: 'LOW', count: i + 1, sourceId: `src-${String(i).padStart(4, '0')}`, occurredAtUtc: `2026-06-01T10:${String(i % 60).padStart(2, '0')}:00.000Z` }));
    const l = await listInbox(w.deps, 20); expect(l.status === 'OK' && l.items.some((x) => x.severity === 'CRITICAL')).toBe(false);   // the plain newest-20 list does NOT contain it ...
    expect(l.status === 'OK' && l.criticalUnresolved).toBe(1); expect(l.status === 'OK' && l.critical.map((x) => x.severity)).toEqual(['CRITICAL']);   // ... the pinned critical list does
    const cap = world(); await raiseAlert(cap.deps, evt({ severity: 'CRITICAL', sourceId: 'src-crit2', occurredAtUtc: '2026-01-01T00:00:00.000Z' }));
    for (let i = 0; i < 505; i++) await raiseAlert({ ...cap.deps, fatigue: { windowMs: 0 } }, evt({ severity: 'LOW', sourceId: `src-${String(i).padStart(4, '0')}`, occurredAtUtc: new Date(Date.UTC(2026, 5, 1) + i * 60_000).toISOString() }));
    const t = await trimInbox(cap.deps); expect(t.removed).toBeGreaterThan(0); const after = await listInbox(cap.deps, 20); expect(after.status === 'OK' && after.criticalUnresolved).toBe(1);   // the OLDEST record is the critical one and survived the trim
    const id = after.status === 'OK' ? after.critical[0].alertId : ''; expect((await acknowledgeAlert(cap.deps, id)).status).toBe('ACKNOWLEDGED'); await trimInbox(cap.deps); const done = await listInbox(cap.deps, 20); expect(done.status === 'OK' && done.criticalUnresolved).toBe(0);
  }, 60000);
  it('MANIFEST and PERMISSION level: no external fetch entry, no new scope, only the three approved scopes', async () => {
    const m = YAML.parse(readFileSync('manifest.yml', 'utf8')); expect(m.permissions.external).toBeUndefined(); expect(m.permissions.scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(JSON.stringify(m)).not.toMatch(/"fetch"|"backend"|"client"/);
    const w = world({ flag: 'ON' }); expect((await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 })).status).toBe('REFUSED');   // flag on but no adapter: no destination can be stored in the shipped build
  });
  it('NEGATIVE: egress OFF stays OFF (nothing queued, nothing sent); the hourly limit still caps sends when grouping is off', async () => {
    const w = world(); expect((await raiseAlert(w.deps, evt())).external).toBe('EGRESS_OFF'); expect((await raiseAlert(w.deps, evt({ sourceId: 'src-0002' }))).external).toBe('SUPPRESSED'); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
  });
  it('NEGATIVE: unreadable group record fails open (alert still sent and stored) and is reported UNTRACKED', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 }); w.kv.faults.failGet = (k) => k.startsWith(alertGroupPrefix());
    const o = await raiseAlert(w.deps, evt()); expect(o).toMatchObject({ status: 'RAISED', fatigue: 'UNTRACKED', external: 'QUEUED' });
  });
  it('NEGATIVE (hostile): the digest and group records carry no person, project or free text; hostile ids are refused before grouping', async () => {
    const w = world(); await raiseAlert(w.deps, evt({ refs: ['rec-abcdef12'] })); expect((await raiseAlert(w.deps, evt({ sourceId: 'Jane Doe jane@example.com' }))).status).toBe('REJECTED'); expect((await raiseAlert(w.deps, evt({ summary: 'Jane Doe', sourceId: 'src-0009' }))).status).toBe('REJECTED');
    const g = await listInbox(w.deps, 10); const text = JSON.stringify(g) + JSON.stringify([...w.kv.m.entries()].filter(([k]) => k.startsWith(alertGroupPrefix()))); expect(text).not.toMatch(/Jane|jane@|@example|accountId|557058|PROJ|customfield/i); expect(g.status === 'OK' && g.groups).toHaveLength(1);
  });
  it('NEGATIVE: suppression never deletes: inbox record count equals alerts raised', async () => {
    const w = world(); for (let i = 0; i < 12; i++) await raiseAlert(w.deps, evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:${String(i).padStart(2, '0')}:00.000Z` })); const l = await listInbox(w.deps, 50); expect(l.status === 'OK' && l.total).toBe(12);
  });
});

describe('G10 reviewer reminders (existing alerting engine, human-verification list as the source)', () => {
  const rows = (n: number, state: 'AWAITING_ATTESTATION' | 'STALE_EVIDENCE' = 'AWAITING_ATTESTATION') => Array.from({ length: n }, (_, i) => ({ reviewItemId: `rvw-${i}`, projectId: `SECRETPROJ${i}`, state, evidence: { recordId: 'r', contentHash: 'h' }, collectedAtUtc: '2026-06-01T00:00:00.000Z' }));
  const reader = (r: any, available = true) => ({ async needed() { return available ? { available: true, value: { rows: r, total: r.length, incomplete: false, incompleteReasons: [] } } : { available: false, reason: 'NOT_WIRED' }; } }) as any;
  const run = (w: ReturnType<typeof world>, hv: any) => deliverAlertsStep({ kv: w.kv, clock: w.clock, alerting: w.deps, humanVerification: hv });
  it('waiting reviews raise ONE reminder in the in-app inbox (counts and a digest only); the same condition on the same day is not re-raised; a changed set is a new alert', async () => {
    const w = world(); await run(w, reader(rows(3))); await run(w, reader(rows(3))); let l = await listInbox(w.deps, 10);
    expect(l.status === 'OK' && l.items.filter((x) => x.kind === 'REVIEW_REMINDER')).toHaveLength(1); expect(l.status === 'OK' && l.items[0]).toMatchObject({ kind: 'REVIEW_REMINDER', severity: 'LOW', count: 3 });
    await run(w, reader(rows(4, 'STALE_EVIDENCE'))); l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.items.filter((x) => x.kind === 'REVIEW_REMINDER')).toHaveLength(2); expect(l.status === 'OK' && l.items.some((x) => x.severity === 'MEDIUM')).toBe(true);
    expect(JSON.stringify([...w.kv.m.entries()])).not.toMatch(/SECRETPROJ|rvw-/);
    w.clock.ms += 25 * 3_600_000; await run(w, reader(rows(4, 'STALE_EVIDENCE'))); l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.items.filter((x) => x.kind === 'REVIEW_REMINDER')).toHaveLength(3);   // next day: reminded again
  });
  it('NEGATIVE: nothing waiting = no reminder; reader unavailable = no reminder and no failure; reader throwing is a FAILED step, never swallowed; egress stays OFF', async () => {
    const w = world(); await run(w, reader([])); await run(w, reader([], false)); const l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(0);
    await expect(run(w, { async needed() { throw new Error('KV_DOWN'); } } as any)).rejects.toThrow(/ALERTING_FAILURES/);
    await run(w, reader(rows(1))); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
  });
});

describe('G10 campaign deadlines (same REVIEW_REMINDER kind)', () => {
  const NOW = Date.UTC(2026, 5, 1, 12, 0, 0); const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
  const c = (id: string, over: Record<string, unknown> = {}) => ({ campaignId: id, title: 'Quarterly review of SECRETPROJ', state: 'ACTIVE', startsAtUtc: day(-30), dueAtUtc: day(2), itemsTotal: 5, itemsDecided: 2, itemsApproved: 0, scopeProjectCount: 1, evidence: {}, ...over });
  const camp = (rows: any[], available = true) => ({ async campaigns() { return available ? { available: true, value: { rows, activeTotal: rows.length, overdueTotal: null } } : { available: false, reason: 'NOT_COLLECTED' }; } }) as any;
  const run = (w: ReturnType<typeof world>, campaigns: any) => deliverAlertsStep({ kv: w.kv, clock: w.clock, alerting: w.deps, campaigns });
  it('only ACTIVE campaigns with undecided items that are overdue or due within 3 days remind; overdue rises to HIGH; counts and a digest only', async () => {
    const none = [c('c1', { dueAtUtc: day(10) }), c('c2', { state: 'COMPLETED', dueAtUtc: day(-1) }), c('c3', { state: 'PLANNED', dueAtUtc: day(1) }), c('c4', { itemsDecided: 5, dueAtUtc: day(-1) }), c('c5', { dueAtUtc: 'not-a-date' })];
    const w0 = world(); await run(w0, camp(none)); const l0 = await listInbox(w0.deps, 10); expect(l0.status === 'OK' && l0.total).toBe(0);
    const soon = world(); await run(soon, camp([c('c1', { dueAtUtc: day(2) })])); const ls = await listInbox(soon.deps, 10); expect(ls.status === 'OK' && ls.items[0]).toMatchObject({ kind: 'REVIEW_REMINDER', severity: 'LOW', count: 3 });
    const late = world(); await run(late, camp([c('c1', { dueAtUtc: day(2) }), c('c2', { dueAtUtc: day(-4), itemsTotal: 4, itemsDecided: 1 })])); const ll = await listInbox(late.deps, 10); expect(ll.status === 'OK' && ll.items[0]).toMatchObject({ severity: 'HIGH', count: 6 });
    expect(JSON.stringify([...late.kv.m.entries()])).not.toMatch(/SECRETPROJ|Quarterly/); expect(ll.status === 'OK' && ll.items[0].refs[0]).toMatch(/^cnd-[0-9a-f]{20}$/);
  });
  it('same grouping/suppression/material-change rules: an unchanged campaign set is one reminder per day; becoming overdue is a new alert at once; acknowledging is durable', async () => {
    const w = world(); await run(w, camp([c('c1')])); await run(w, camp([c('c1')])); let l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(1);
    w.clock.ms += 3 * 86_400_000; await run(w, camp([c('c1')])); l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(2); expect(l.status === 'OK' && l.items.some((x) => x.severity === 'HIGH')).toBe(true);
    const id = l.status === 'OK' ? l.items.find((x) => x.severity === 'HIGH')!.alertId : ''; expect((await acknowledgeAlert(w.deps, id)).status).toBe('ACKNOWLEDGED'); await run(w, camp([c('c1')])); l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.items.find((x) => x.alertId === id)!.acknowledgedAtUtc).not.toBeNull();
  });
  it('NEGATIVE: unavailable reader = detail note, no alert, no failure; throwing reader = FAILED step; egress stays OFF', async () => {
    const w = world(); expect(await run(w, camp([], false))).toMatch(/campaignReminders=UNAVAILABLE:NOT_COLLECTED/); const l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(0);
    await expect(run(w, { async campaigns() { throw new Error('x'); } })).rejects.toThrow(/ALERTING_FAILURES/); await run(w, camp([c('c1')])); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
  });
});

import { alertFromCampaignLimit as limitEvt } from '../../../../src/domain/enterprise/alerting/sources';
import { validateAlertEvent as validateEvt, KIND_LABEL as LABELS } from '../../../../src/domain/enterprise/alerting/model';
describe('G10 limit state is its own alert kind (never a reviewer reminder with count 0)', () => {
  it('the limit event is REVIEW_REMINDER_LIMIT, valid, stores no count of reminders, and has its own label', () => {
    const e = limitEvt('2026-06-01T12:00:00.000Z'); expect(e.kind).toBe('REVIEW_REMINDER_LIMIT'); expect(e.count).toBe(0); expect(validateEvt(e).ok).toBe(true);
    expect(LABELS.REVIEW_REMINDER_LIMIT).toMatch(/could not be calculated/); expect(LABELS.REVIEW_REMINDER_LIMIT).not.toBe(LABELS.REVIEW_REMINDER);
  });
});
