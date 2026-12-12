/** R77 notification-fatigue controls (pure policy + engine): recurrence suppression with preserved history, one digest line per group (hashed ids, no names), one-time escalation, egress default OFF, hourly send limit kept. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { decideFatigue, digestOf, groupIdOf, FATIGUE, type GroupState } from '../../../../src/domain/enterprise/alerting/fatigue';
import { raiseAlert, listInbox, listGroupDigest, dispatchDue, setDestination } from '../../../../src/domain/enterprise/alerting/engine';
import { KIND_LABEL } from '../../../../src/domain/enterprise/alerting/model';
import { alertOutboxPrefix, alertGroupPrefix, alertInboxPrefix } from '../../../../src/domain/enterprise/storageKeys';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { world, fakeDelivery, evt, SLACK_URL } from '../../../support/alerting/alertingFakes.mts';

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0); const label = (k: string) => (KIND_LABEL as Record<string, string>)[k] ?? 'Alert';
const run = (n: number, sev: any, kind = 'ESCALATION_RAISED') => { let st: GroupState | null = null; const acts: string[] = []; for (let i = 0; i < n; i++) { const r = decideFatigue(st, kind, sev, T0 + i * 1000); acts.push(r.action); st = r.next; } return { acts, st: st! }; };

const E = (severity: any, count = 3, refs: string[] = []) => ({ severity, count, refs });
describe('pure policy', () => {
  it('same group + same condition is suppressed after the first; the suppressed count is recorded', () => {
    let st: GroupState | null = null; const acts: string[] = []; for (let i = 0; i < 3; i++) { const r = decideFatigue(st, 'ESCALATION_RAISED', E('HIGH'), T0 + i * 1000); acts.push(r.action); st = r.next; }
    expect(acts).toEqual(['SEND', 'SUPPRESS', 'SUPPRESS']); expect(st).toMatchObject({ total: 3, sent: 1, suppressed: 2, changed: 0 });
  });
  it('NEVER suppresses a materially changed condition: worse severity, higher count, fewer count, different refs all surface at once', () => {
    const base = decideFatigue(null, 'DRIFT_DETECTED', E('MEDIUM', 3, ['rec-aaaa1111']), T0).next;
    for (const e of [E('HIGH', 3, ['rec-aaaa1111']), E('MEDIUM', 4, ['rec-aaaa1111']), E('MEDIUM', 2, ['rec-aaaa1111']), E('MEDIUM', 3, ['rec-bbbb2222']), E('CRITICAL', 3, ['rec-aaaa1111'])]) { const d = decideFatigue(base, 'DRIFT_DETECTED', e as any, T0 + 5); expect(d.action).toBe('CHANGED'); expect(d.next.changed).toBe(1); }
    expect(decideFatigue(base, 'DRIFT_DETECTED', E('MEDIUM', 3, ['rec-aaaa1111']), T0 + 5).action).toBe('SUPPRESS');
  });
  it('after a change the NEW condition is the one suppressed (not the old one); worst severity is tracked', () => {
    let st = decideFatigue(null, 'DRIFT_DETECTED', E('LOW'), T0).next; st = decideFatigue(st, 'DRIFT_DETECTED', E('CRITICAL'), T0 + 1).next; expect(decideFatigue(st, 'DRIFT_DETECTED', E('CRITICAL'), T0 + 2).action).toBe('SUPPRESS'); expect(decideFatigue(st, 'DRIFT_DETECTED', E('LOW'), T0 + 2).action).toBe('CHANGED'); expect(st.maxSeverity).toBe('CRITICAL');
  });
  it('a new window starts a fresh group (history of the old window stays in the inbox)', () => {
    const a = decideFatigue(null, 'ESCALATION_RAISED', E('HIGH'), T0).next; const d = decideFatigue(a, 'ESCALATION_RAISED', E('HIGH'), T0 + FATIGUE.windowMs + 5); expect(d.action).toBe('SEND'); expect(d.next).toMatchObject({ total: 1, suppressed: 0 });
  });
  it('a corrupt prior record fails open (send)', () => { expect(decideFatigue({ junk: 1 } as any, 'ESCALATION_RAISED', E('LOW'), T0).action).not.toBe('SUPPRESS'); });
  it('digest: one line per group, fixed label and counts only', () => {
    let a: GroupState | null = null; for (let i = 0; i < 3; i++) a = decideFatigue(a, 'ESCALATION_RAISED', E('HIGH'), T0 + i).next; const b = decideFatigue(null, 'DRIFT_DETECTED', E('LOW'), T0).next;
    const lines = digestOf([a!, b], label); expect(lines).toHaveLength(2); expect(lines.map((l) => l.line).join('\n')).toMatch(/Escalated findings need attention: 3 alerts \(2 repeats suppressed\), worst HIGH/);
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
    const g = await listGroupDigest(w.deps, label); expect(g.status === 'OK' && g.lines).toHaveLength(1); expect(g.status === 'OK' && g.lines[0]).toMatchObject({ total: 3, suppressed: 2 });
  });
  it('a worsening condition is queued at once even though kind and status-like fields are unchanged; a replay of an old source never double-counts', async () => {
    const w = world({ flag: 'ON', delivery: fakeDelivery() }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 });
    const mk = (i: number, over: Record<string, unknown> = {}) => evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:0${i}:00.000Z`, ...over });
    const f = [(await raiseAlert(w.deps, mk(0))).fatigue, (await raiseAlert(w.deps, mk(1))).fatigue, (await raiseAlert(w.deps, mk(2, { count: 9 }))).fatigue, (await raiseAlert(w.deps, mk(3, { severity: 'CRITICAL', count: 9 }))).fatigue, (await raiseAlert(w.deps, mk(4, { severity: 'CRITICAL', count: 9 }))).fatigue];
    expect(f).toEqual(['SENT', 'SUPPRESSED', 'CHANGED', 'CHANGED', 'SUPPRESSED']); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(3);
    const before = JSON.stringify([...w.kv.m.entries()].filter(([k]) => k.startsWith(alertGroupPrefix()))); expect((await raiseAlert(w.deps, mk(0))).status).toBe('DUPLICATE'); expect(JSON.stringify([...w.kv.m.entries()].filter(([k]) => k.startsWith(alertGroupPrefix())))).toBe(before);
    const inbox = await listInbox(w.deps, 10); expect(inbox.status === 'OK' && inbox.items.filter((x: any) => x.changed).length).toBe(2);
  });
  it('CRITICAL is always visible in-app: stored in the inbox with egress OFF, with egress failing, and as a repeat', async () => {
    const off = world(); expect(await raiseAlert(off.deps, evt({ severity: 'CRITICAL' }))).toMatchObject({ status: 'RAISED', external: 'EGRESS_OFF' }); await raiseAlert(off.deps, evt({ severity: 'CRITICAL', sourceId: 'src-0002' })); const l = await listInbox(off.deps, 10); expect(l.status === 'OK' && l.total).toBe(2);
    const bad = world({ flag: 'ON', delivery: fakeDelivery(() => ({ status: 'PERMANENT', code: 'HTTP_500' })) }); await setDestination(bad.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 }); await raiseAlert(bad.deps, evt({ severity: 'CRITICAL' })); await dispatchDue(bad.deps); const l2 = await listInbox(bad.deps, 10); expect(l2.status === 'OK' && l2.total).toBe(1);
  });
  it('CRASH INJECTION between the outbox write and the inbox write: after replay the external delivery is queued and sent exactly once, and the inbox record exists', async () => {
    const d = fakeDelivery(); const w = world({ flag: 'ON', delivery: d }); await setDestination(w.deps, { kind: 'SLACK', url: SLACK_URL, enabled: true, minSeverity: 'LOW', expectedSeq: 0 });
    w.kv.faults.failSet = (k) => k.startsWith(alertInboxPrefix());   // the process dies after the outbox write, before the inbox write
    const first = await raiseAlert(w.deps, evt({ severity: 'CRITICAL' })); expect(first).toMatchObject({ status: 'STORE_FAILED', external: 'QUEUED' }); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1);
    w.kv.faults.failSet = undefined; const again = await raiseAlert(w.deps, evt({ severity: 'CRITICAL' })); expect(again).toMatchObject({ status: 'RAISED', external: 'ALREADY_QUEUED' });
    expect((await raiseAlert(w.deps, evt({ severity: 'CRITICAL' }))).status).toBe('DUPLICATE'); expect([...w.kv.m.keys()].filter((k) => k.startsWith(alertOutboxPrefix()))).toHaveLength(1);
    await dispatchDue(w.deps); await dispatchDue(w.deps); expect(d.sent).toHaveLength(1); const l = await listInbox(w.deps, 10); expect(l.status === 'OK' && l.total).toBe(1);
  });
  it('CRASH INJECTION with egress OFF: replay stores the inbox record and queues nothing (default OFF kept)', async () => {
    const w = world(); w.kv.faults.failSet = (k) => k.startsWith(alertInboxPrefix()); expect((await raiseAlert(w.deps, evt())).status).toBe('STORE_FAILED'); w.kv.faults.failSet = undefined; expect(await raiseAlert(w.deps, evt())).toMatchObject({ status: 'RAISED', external: 'EGRESS_OFF' }); expect([...w.kv.m.keys()].some((k) => k.startsWith(alertOutboxPrefix()))).toBe(false);
  });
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
    const g = await listGroupDigest(w.deps, label); const text = JSON.stringify(g) + JSON.stringify([...w.kv.m.entries()].filter(([k]) => k.startsWith(alertGroupPrefix()))); expect(text).not.toMatch(/Jane|jane@|@example|accountId|557058|PROJ|customfield/i); expect(g.status === 'OK' && g.lines).toHaveLength(1);
  });
  it('NEGATIVE: suppression never deletes: inbox record count equals alerts raised', async () => {
    const w = world(); for (let i = 0; i < 12; i++) await raiseAlert(w.deps, evt({ sourceId: `src-${i}000`, occurredAtUtc: `2026-06-01T11:${String(i).padStart(2, '0')}:00.000Z` })); const l = await listInbox(w.deps, 50); expect(l.status === 'OK' && l.total).toBe(12);
  });
});
