// Summarises redacted gitleaks JSON by rule/file/commit/fingerprint. Never prints secret values.
import fs from 'node:fs';
const [,, src, dst] = process.argv;
const f = JSON.parse(fs.readFileSync(src, 'utf8') || '[]');
const rows = f.map((x) => ({ rule: x.RuleID, file: x.File, line: x.StartLine, commit: String(x.Commit).slice(0, 12), fingerprint: x.Fingerprint }));
const byRule = {};
for (const r of rows) byRule[r.rule] = (byRule[r.rule] ?? 0) + 1;
let md = `# Secret history scan\n\nNon-allow-listed findings: ${rows.length}\n\n`;
md += Object.entries(byRule).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`).join('\n') + '\n\n| rule | file:line | commit | fingerprint |\n|---|---|---|---|\n';
md += rows.map((r) => `| ${r.rule} | ${r.file}:${r.line} | ${r.commit} | ${r.fingerprint} |`).join('\n') + '\n';
fs.writeFileSync(dst, md);
console.log(`findings: ${rows.length}`);
for (const r of rows.slice(0, 50)) console.log(`${r.rule} ${r.file}:${r.line} ${r.commit} ${r.fingerprint}`);
if (rows.length > 50) console.log(`... ${rows.length - 50} more in ${dst}`);
process.exit(rows.length ? 1 : 0);
