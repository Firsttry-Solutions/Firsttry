// Validates a CycloneDX JSON SBOM parses and has components; prints component count (written to $2 if given).
import fs from 'node:fs';
const [,, p, out] = process.argv;
const s = JSON.parse(fs.readFileSync(p, 'utf8'));
if (s.bomFormat !== 'CycloneDX' || !s.specVersion || !Array.isArray(s.components) || s.components.length === 0) { console.error('SBOM invalid'); process.exit(1); }
const bad = s.components.filter((c) => !c.name || !c.version || !c.purl);
if (bad.length) { console.error(`SBOM: ${bad.length} components lack name/version/purl`); process.exit(1); }
const r = { file: p, specVersion: s.specVersion, components: s.components.length };
if (out) fs.writeFileSync(out, JSON.stringify(r) + '\n');
console.log(JSON.stringify(r));
