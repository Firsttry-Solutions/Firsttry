/**
 * R76 AUDIT3: retention reality. MEASURES the per-event storage bytes and the KVS operations of append, mandatory append, trim and the idle maintenance with the real audit store over the harness store, then DERIVES the
 * effective retention per installation size from event rates labelled ASSUMPTION (the operation counts per workflow come from WORKLOAD_MEASUREMENT_R76; the volumes from the scale harness SIZE_CLASSES). The document tables
 * (docs/enterprise/AUDIT_RETENTION_ECONOMICS_R76.md) are generated from this test: `UPDATE_AUDIT_ECONOMICS=1 npx vitest run <this file>` rewrites them and the committed result file; otherwise they must be equal.
 * LOCAL_HARNESS evidence: not hosted, not customer data, no cost in currency is claimed (Forge storage pricing is not read here).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { AuditCapableGovernanceStore } from '../support/runtime/auditCapableStore.mts';
import { SIZE_CLASSES } from '../support/scale/index.mts';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import { withMandatoryAudit } from '../../src/infra/enterprise/auditCallSite';
import { AUDIT_COST_PER_EVENT, AUDIT_RETENTION_DEFAULTS, DAY_MS, trimAgeDays } from '../../src/domain/enterprise/auditRetention';

const DOC = 'docs/enterprise/AUDIT_RETENTION_ECONOMICS_R76.md'; const RESULT = 'tests/support/scale/results/audit_retention_economics.json';
const T = 'tenant-A'; const T0 = Date.UTC(2026, 0, 1);

class Meter extends AuditCapableGovernanceStore {
  c = { gets: 0, listQueries: 0, txnWrites: 0, deletes: 0 };
  async get(k: string) { this.c.gets++; return super.get(k); }
  async list(p: string, cur: string | null, n: number) { this.c.listQueries++; return super.list(p, cur, n); }
  async transact(w: Parameters<AuditCapableGovernanceStore['transact']>[0]) { const r = await super.transact(w); if (r.status === 'COMMITTED') this.c.txnWrites += w.length; return r; }
  async delete(k: string) { this.c.deletes++; return super.delete(k); }
  reset() { this.c = { gets: 0, listQueries: 0, txnWrites: 0, deletes: 0 }; }
  bytesOf(prefixes: string[]): number { let n = 0; for (const k of this.keys()) if (prefixes.some((p) => k.includes(p))) { const v = (this as unknown as { cells: Map<string, { value: string }> }).cells.get(k); n += Buffer.byteLength(k) + Buffer.byteLength(v ? v.value : ''); } return n; }
}
const input = (i: number, atMs: number, cls: 'MANDATORY' | 'BEST_EFFORT' = 'BEST_EFFORT') => ({ tenantId: T, class: cls, kind: 'DECISION_RECORDED', outcome: 'ALLOWED' as const, subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op:${String(i).padStart(40, '0')}`, occurredAtUtc: new Date(atMs).toISOString() });

async function measure() {
  const gs = new Meter(); let now = T0 + 400 * DAY_MS;
  const st = createAuditStore({ store: gs, kv: gs, binder: null, nowMs: () => now, retention: async () => ({ ttlDays: 365, cap: 1000 }) });
  await st.append(input(0, T0 + 400 * DAY_MS));   // first event creates the head
  gs.reset(); const N = 200; for (let i = 1; i <= N; i++) await st.append(input(i, T0 + 400 * DAY_MS + i));
  const append = { reads: gs.c.gets / N, writes: gs.c.txnWrites / N };
  const bytesPerEvent = (gs.bytesOf([':aud:e:', ':aud:o:'])) / (N + 1);
  gs.reset(); await withMandatoryAudit(st, (({ class: _a, outcome: _b, reasonCode: _c, ...r }) => r)(input(900, T0 + 400 * DAY_MS, 'MANDATORY')), async () => ({ outcome: 'ALLOWED' as const, value: 0 }));
  const mandatory = { reads: gs.c.gets, writes: gs.c.txnWrites, deletes: gs.c.deletes };
  // trim: grow to 1,000 + 100 over the cap, then one maintenance run
  for (let i = 1000; i < 1900; i++) await st.append(input(i, T0 + 400 * DAY_MS + i));
  const over = (await st.page({ tenantId: T, limit: 1 }) as any).coverage.total - 1000;
  gs.reset(); const r = await st.reconcile(T); const trim = { events: r.trimmed, reads: gs.c.gets, listQueries: gs.c.listQueries, writes: gs.c.txnWrites, deletes: gs.c.deletes };
  gs.reset(); await st.reconcile(T); const idle = { reads: gs.c.gets, listQueries: gs.c.listQueries, writes: gs.c.txnWrites, deletes: gs.c.deletes };
  void over; void now;
  return { bytesPerEvent: Math.round(bytesPerEvent), append, mandatory, trim, idle };
}

/** ASSUMPTION model of audited events per day per installation size. Operation counts per finding come from WORKLOAD_MEASUREMENT_R76 W6/W5 (decision, approval, remediation save, verification submit = 4 MANDATORY events per finding per
 *  quarterly review cycle; 0.5 exception events per finding); campaign set-up events (template, campaign, materialise, activate, complete = 5, plus one assignment per 25 items); a fixed daily floor for scheduled system events
 *  (re-evaluation, machine verification, retention sweep: at most one each per day) and administrator / delegation activity. Findings per size = the planted findings of tests/support/scale classes.  */
const MODEL = Object.freeze({ cycleDays: 90, mandatoryPerFinding: 4, exceptionEventsPerFinding: 0.5, campaignSetupEvents: 5, itemsPerAssignEvent: 25, systemEventsPerDay: 3, adminAndDelegationPerDay: 1, reviewWindowDays: 14 });
const findingsOf = (k: keyof typeof SIZE_CLASSES): number => { const p = SIZE_CLASSES[k].planted; return p.publicProjects + p.anyLoggedIn + p.directUser + 3 * (p.combined ?? 0); };
const eventsPerDay = (f: number): number => (f * (MODEL.mandatoryPerFinding + MODEL.exceptionEventsPerFinding) + MODEL.campaignSetupEvents + f / MODEL.itemsPerAssignEvent) / MODEL.cycleDays + MODEL.systemEventsPerDay + MODEL.adminAndDelegationPerDay;
const peakPerDay = (f: number): number => (f * (MODEL.mandatoryPerFinding + MODEL.exceptionEventsPerFinding)) / MODEL.reviewWindowDays;
const r1 = (n: number): number => Math.round(n * 10) / 10;
const effective = (rate: number, ttl: number, cap: number): { days: number; limit: 'CAP' | 'TTL' } => { const capDays = cap / rate; const t = trimAgeDays(ttl); return capDays < t ? { days: r1(capDays), limit: 'CAP' } : { days: t, limit: 'TTL' }; };

function derive(m: Awaited<ReturnType<typeof measure>>) {
  const sizes = (['small', 'medium', 'large', 'xl'] as const).map((k) => {
    const f = findingsOf(k); const rate = eventsPerDay(f); const peak = peakPerDay(f);
    const def = effective(rate, AUDIT_RETENTION_DEFAULTS.ttlDays, AUDIT_RETENTION_DEFAULTS.cap), max = effective(rate, 365, 20000), min = effective(rate, 30, 1000);
    const retained = Math.min(AUDIT_RETENTION_DEFAULTS.cap, Math.ceil(rate * def.days));
    const writesPerDay = r1(rate * (m.append.writes + 0.5 * (m.mandatory.writes - m.append.writes)));   // 0.5: about half of the events are MANDATORY (intent write + clear)
    return { size: k, findings: f, eventsPerDay: r1(rate), peakWeekEventsPerDay: r1(peak), capReachedInDaysAtPeak: r1(AUDIT_RETENTION_DEFAULTS.cap / peak), defaultEffectiveDays: def.days, defaultLimit: def.limit, maxSettingsEffectiveDays: max.days, minSettingsEffectiveDays: min.days,
      retainedEventsDefault: retained, storedKBDefault: Math.round((retained * m.bytesPerEvent) / 1024), kvsWritesPerDay: writesPerDay, kvsReadsPerDay: r1(rate * (m.append.reads + 1)), trimDeletesPerDay: def.limit === 'CAP' ? r1(rate * 3) : 0,
      shorterThan365: def.days < 365 };
  });
  return sizes;
}

describe('retention reality (measured per-event cost, assumed event rates, computed effective retention)', () => {
  it('measures the per-event cost with the real store and the constants of the domain model are not below it', async () => {
    const m = await measure();
    expect(m.append).toEqual({ reads: 2, writes: 3 });                                           // marker get + head get; event + marker + head
    expect(m.mandatory).toMatchObject({ writes: 4, deletes: 1 });                                 // intent + event + marker + head; the intent is cleared
    expect(m.trim.events).toBeGreaterThan(0); expect(m.trim.deletes).toBe(3 * m.trim.events);     // event, marker, link per dropped event
    expect(m.idle).toEqual({ reads: 1, listQueries: 1, writes: 0, deletes: 0 });                  // idle maintenance: one pending-intent listing + one head read, nothing written
    expect(AUDIT_COST_PER_EVENT.bytesStored).toBeGreaterThanOrEqual(m.bytesPerEvent); expect(AUDIT_COST_PER_EVENT.bytesStored).toBeLessThanOrEqual(Math.ceil(m.bytesPerEvent * 1.1));
    expect(AUDIT_COST_PER_EVENT.writesPerEvent).toBe(m.append.writes); expect(AUDIT_COST_PER_EVENT.readsPerEvent).toBe(m.append.reads); expect(AUDIT_COST_PER_EVENT.trimDeletesPerEvent).toBe(3);
  });
  it('effective retention is COMPUTED per size: the default 365 days holds only where the rate allows; large and xl installations are cap-limited and the table says so (never advertised as 365)', async () => {
    const m = await measure(); const rows = derive(m);
    const byKey = Object.fromEntries(rows.map((r) => [r.size, r]));
    expect(byKey.small.defaultEffectiveDays).toBe(364); expect(byKey.medium.defaultEffectiveDays).toBe(364);
    expect(byKey.large.defaultLimit).toBe('CAP'); expect(byKey.large.defaultEffectiveDays).toBeLessThan(364); expect(byKey.xl.defaultLimit).toBe('CAP'); expect(byKey.xl.defaultEffectiveDays).toBeLessThan(byKey.large.defaultEffectiveDays);
    expect(byKey.xl.maxSettingsEffectiveDays).toBeGreaterThan(byKey.xl.defaultEffectiveDays);   // the bounded cap increase buys retention
    const out = { evidenceClass: 'LOCAL_HARNESS', note: 'event rates are ASSUMPTION (see MODEL); per-event costs are measured with the real audit store over the harness store; not hosted, not customer data', model: MODEL, measured: m, sizes: rows };
    const table = renderTables(m, rows);
    if (process.env.UPDATE_AUDIT_ECONOMICS === '1') {
      writeFileSync(RESULT, JSON.stringify(out, null, 1) + '\n');
      const doc = readFileSync(DOC, 'utf8'); const b = '<!-- ECON_TABLES_BEGIN -->', e = '<!-- ECON_TABLES_END -->'; writeFileSync(DOC, `${doc.slice(0, doc.indexOf(b) + b.length)}\n${table}\n${doc.slice(doc.indexOf(e))}`); return;
    }
    expect(JSON.parse(readFileSync(RESULT, 'utf8'))).toEqual(JSON.parse(JSON.stringify(out)));
    const doc = readFileSync(DOC, 'utf8'); const b = '<!-- ECON_TABLES_BEGIN -->', e = '<!-- ECON_TABLES_END -->';
    expect(doc.slice(doc.indexOf(b) + b.length, doc.indexOf(e)).trim()).toBe(table.trim());
  });
  it('the formula is the one the product uses: the view for the same rate and settings equals the table', async () => {
    const { retentionView } = await import('../../src/domain/enterprise/auditRetention');
    for (const r of derive(await measure())) {
      const count = Math.round(r.eventsPerDay * 20); const v = retentionView({ settings: AUDIT_RETENTION_DEFAULTS, head: { count, seq: count, firstAtUtc: new Date(T0 - 20 * DAY_MS).toISOString() }, stats: { droppedByCap: 0, droppedByAge: 0, lastTrimAtUtc: null }, nowMs: T0 });
      expect(Math.abs((v.eventsPerDay as number) - r.eventsPerDay)).toBeLessThan(0.6); expect(v.bindingLimit).toBe(r.defaultLimit === 'CAP' ? 'CAP' : 'TTL');
      expect(Math.abs(v.effectiveRetentionDays - r.defaultEffectiveDays)).toBeLessThan(Math.max(1, r.defaultEffectiveDays * 0.06));
    }
  });
});

function renderTables(m: Awaited<ReturnType<typeof measure>>, rows: ReturnType<typeof derive>): string {
  const t1 = ['| Measured per event (real store, harness) | Value |', '|---|---|',
    `| Stored bytes per retained event (event + idempotency marker cells, key + value) | ${m.bytesPerEvent} |`, `| KVS reads per append | ${m.append.reads} |`, `| KVS cell writes per append | ${m.append.writes} (event, marker, head) |`,
    `| MANDATORY append (intent first) | ${m.mandatory.writes} writes, ${m.mandatory.deletes} delete |`, `| Trim: cell deletes per dropped event | ${m.trim.events > 0 ? m.trim.deletes / m.trim.events : 0} (event, marker, link) |`,
    `| Trim: reads per run of ${m.trim.events} dropped events | ${m.trim.reads} (one read per dropped event, one head, one counter cell, one successor) |`, `| Idle maintenance (nothing to reconcile or trim), per hourly run | ${m.idle.reads} read + ${m.idle.listQueries} listing query, ${m.idle.writes} writes |`].join('\n');
  const t2 = ['| Size | Findings (harness class) | Events per day (avg) | Events per day (review-window peak) | Days to the 5,000 cap at peak | Effective retention, DEFAULT (365 d / 5,000) | Binding limit | Max settings (365 d / 20,000) | Min settings (30 d / 1,000) | Retained events | Stored KB | KVS writes per day | KVS reads per day | Trim deletes per day |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.size} | ${r.findings} | ${r.eventsPerDay} | ${r.peakWeekEventsPerDay} | ${r.capReachedInDaysAtPeak} | **${r.defaultEffectiveDays} d**${r.shorterThan365 ? ' (shorter than 365)' : ''} | ${r.defaultLimit} | ${r.maxSettingsEffectiveDays} d | ${r.minSettingsEffectiveDays} d | ${r.retainedEventsDefault} | ${r.storedKBDefault} | ${r.kvsWritesPerDay} | ${r.kvsReadsPerDay} | ${r.trimDeletesPerDay} |`)].join('\n');
  return `${t1}\n\n${t2}`;
}
