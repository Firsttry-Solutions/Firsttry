// Immediate pre-execution isolation gate for the exact DEV app and staging environment. Fails closed.
// usage: node inventory_gate.mjs <install-list.json> <exit-code> <expected-count>
import { readFileSync } from 'node:fs';
export function evaluate(json, rc, expected = 0) {
  if (String(rc) !== '0') return { ok: false, why: `installation listing exit code ${rc}` };
  let r; try { r = JSON.parse(json); } catch { return { ok: false, why: 'installation listing is not JSON' }; }
  const list = Array.isArray(r) ? r : r && typeof r === 'object' && Array.isArray(r.installations) ? r.installations : null;
  if (!list) return { ok: false, why: 'unrecognised installation response structure' };
  if (list.length !== expected) return { ok: false, why: `installation count ${list.length} is not the expected ${expected}` };
  return { ok: true, count: list.length };
}
if (import.meta.url === 'file://' + process.argv[1]) {
  let json = ''; try { json = readFileSync(process.argv[2], 'utf8'); } catch { /* handled as not JSON */ }
  const v = evaluate(json, process.argv[3], Number(process.argv[4] ?? 0));
  console.log(v.ok ? `isolation_gate=PASS installation_count=${v.count}` : `isolation_gate=FAIL reason=${v.why}`); process.exit(v.ok ? 0 : 1);
}
