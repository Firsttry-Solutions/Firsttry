/**
 * R76d: derives the monthly projection tables of docs/enterprise/OPERATING_COST_MEASUREMENTS_R76.md from the committed LOCAL HARNESS artifacts
 * (operating_cost_pump.json, operating_cost_ledger.json, capacity_integrated.json) and the DOCUMENTED Forge prices. Usage: node tests/support/scale/operatingCostReport.mjs
 * Nothing is measured here: every number is arithmetic over harness counters and documented unit prices; pump compute duration is an explicit parameter (UNMEASURED hosted).
 */
import { readFileSync } from 'node:fs';
const R = (f) => JSON.parse(readFileSync(new URL(`./results/${f}`, import.meta.url), 'utf8'));
const pump = R('operating_cost_pump.json').classes; const ledger = R('operating_cost_ledger.json').cases; const cap = R('capacity_integrated.json').classes;
// DOCUMENTED-PLATFORM (forge-platform-pricing, "Last updated Nov 17, 2026", fetched 2026-12-08)
const P = { gbsUsd: 0.000025, readUsd: 0.055, writeUsd: 1.09, freeGbs: 200_000, freeReadGb: 0.1, freeWriteGb: 0.1, memGb: 0.5 };
const PUMPS = 24 * 30; const DAYS = 30; const WEEKS = 30 / 7; const GB = 1e9;
const f = (n, d = 2) => (n === 0 ? '0' : n < 0.01 ? n.toExponential(1) : n.toFixed(d));
const usd = (gbs, rd, wr) => gbs * P.gbsUsd + rd * P.readUsd + wr * P.writeUsd;
const rows = []; const detail = [];
for (const cls of ['small', 'medium', 'large']) {
  const c = pump[cls]; const idle = c.pumpIdleSteady; const ev = c.pumpsAfterSecondEvidence[0]; const brief = c.pumpWeeklyBriefingDue; const due = c.pumpDailyDueAfter25h;
  const col = c.collection2; const sch = cap[cls].scheduled;
  for (const cad of [['daily', DAYS], ['weekly', WEEKS]]) {
    const n = cad[1];
    // pumps per month: PUMPS total; n of them are "first pump after new evidence"; DAYS are daily-due; WEEKS are briefing pumps; the rest idle steady
    const nIdle = PUMPS - n - DAYS - WEEKS;
    const pumpRd = nIdle * idle.bytesRead + n * ev.bytesRead + DAYS * due.bytesRead + WEEKS * brief.bytesRead;
    const pumpWr = nIdle * idle.bytesWritten + n * ev.bytesWritten + DAYS * due.bytesWritten + WEEKS * brief.bytesWritten;
    const colRd = n * col.bytesRead; const colWr = n * col.bytesWritten;
    const rd = (pumpRd + colRd) / GB; const wr = (pumpWr + colWr) / GB;
    const colGbs = n * sch.invocations * (sch.maxInvocationMs / 1000) * P.memGb;   // UPPER bound (longest invocation for every invocation)
    const cost = [0.5, 2, 10].map((s) => usd(PUMPS * s * P.memGb + colGbs, rd, wr));
    const gbs = [0.5, 2, 10].map((s) => PUMPS * s * P.memGb + colGbs);
    rows.push(`| ${cls} | ${cad[0]} | ${f(rd, 4)} | ${f(wr, 4)} | ${gbs.map((g) => f(g, 0)).join(' / ')} | ${cost.map((x) => '$' + f(x)).join(' / ')} | ${gbs.map((g) => Math.floor(P.freeGbs / g)).join(' / ')} | ${f(P.freeWriteGb / wr, 0)} |`);
  }
}
console.log('### Monthly projection per installation (opted in, licensed, all switches ON; overage rates, i.e. as if no free allowance)\n');
console.log('| Size | Collection cadence | KVS read GB | KVS write GB | Compute GB-s at pump 0.5 / 2 / 10 s | USD per install per month at 0.5 / 2 / 10 s | Installs that fit the pooled 200,000 GB-s at 0.5 / 2 / 10 s | Installs that fit the pooled 0.1 GB writes |');
console.log('|---|---|---|---|---|---|---|---|'); console.log(rows.join('\n'));
// not opted in
const no = pump.small; const noRd = PUMPS * no.pumpNotOptedInSteady.bytesRead / GB;
console.log(`\nNot opted in (essential maintenance only, steady): ${no.pumpNotOptedInSteady.kvsReads} reads and ${no.pumpNotOptedInSteady.bytesRead} B per pump, 0 writes: ${f(noRd, 5)} GB reads/month; compute ${PUMPS * 0.5 * P.memGb} / ${PUMPS * 2 * P.memGb} / ${PUMPS * 10 * P.memGb} GB-s at 0.5 / 2 / 10 s; USD ${[0.5, 2, 10].map((s) => '$' + f(usd(PUMPS * s * P.memGb, noRd, 0), 3)).join(' / ')}.`);
// ledger-heavy
console.log('\n### Exception-ledger-heavy installation (E step, injected findings; daily evidence, one new observation per day)\n');
console.log('| Findings | Ledger entries | Pumps to apply a new observation | Bytes read per observation | Bytes written per observation | Weekly briefing pump bytes read | Added KVS read GB / write GB per month (daily) | Added USD per month |'); console.log('|---|---|---|---|---|---|---|---|');
for (const k of ['findings999', 'findings19998']) {
  const L = ledger[k]; const sum = (key) => L.secondRunPumps.reduce((s, p) => s + p[key], 0); const rd = (sum('bytesRead') * DAYS + L.weeklyBriefingPump.bytesRead * WEEKS) / GB; const wr = sum('bytesWritten') * DAYS / GB;
  console.log(`| ${k.replace('findings', '')} | ${L.ledgerEntries} | ${L.secondRunPumpsToConverge} | ${sum('bytesRead')} | ${sum('bytesWritten')} | ${L.weeklyBriefingPump.bytesRead} | ${f(rd, 3)} / ${f(wr, 3)} | $${f(rd * P.readUsd + wr * P.writeUsd)} |`);
}
