// Probe request validation and phase aggregation (pure; used by the probe workflow).
export function validateProbeRequest(text) {
  let r; try { r = JSON.parse(text); } catch { return { ok: false, error: 'request is not JSON' }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'request must be an object' };
  const keys = Object.keys(r).sort().join(',');
  if (keys !== 'phase,probe_id') return { ok: false, error: 'request must have exactly probe_id and phase' };
  if (!['initial', 'persistence'].includes(r.phase)) return { ok: false, error: 'phase must be initial or persistence' };
  if (typeof r.probe_id !== 'string' || !/^probe-[A-Za-z0-9._-]{12,60}$/.test(r.probe_id)) return { ok: false, error: 'synthetic probe id required' };
  return { ok: true, value: r };
}
// results: array of strings, one per runner ("CLAIMED" or "ALREADY_CLAIMED" or any other reason)
export function aggregate(phase, results) {
  const winners = results.filter((x) => x === 'CLAIMED').length, dups = results.filter((x) => x === 'ALREADY_CLAIMED').length;
  const expected = phase === 'initial' ? { winners: 1, dups: 9 } : phase === 'persistence' ? { winners: 0, dups: 10 } : null;
  if (!expected) return { ok: false, line: 'unknown phase' };
  const ok = results.length === 10 && winners === expected.winners && dups === expected.dups;
  return { ok, line: `phase=${phase} runners=${results.length} winners=${winners} confirmed_duplicates=${dups} expected_winners=${expected.winners} expected_duplicates=${expected.dups}` };
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const [cmd, a, b] = process.argv.slice(2);
  const fs = await import('node:fs');
  if (cmd === 'validate') { const v = validateProbeRequest(fs.readFileSync(a, 'utf8')); if (!v.ok) { console.error('PROBE REQUEST REFUSED: ' + v.error); process.exit(1); } console.log(JSON.stringify(v.value)); }
  if (cmd === 'aggregate') { // a = phase, b = results dir containing */claim-N.json
    const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (/claim-\d+\.json$/.test(e.name)) files.push(p); } }; walk(b);
    const res = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).result); const v = aggregate(a, res); console.log(v.line); process.exit(v.ok ? 0 : 1);
  }
}
