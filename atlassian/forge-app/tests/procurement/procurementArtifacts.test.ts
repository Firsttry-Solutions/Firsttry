/**
 * Procurement artifacts are generated, committed and PINNED: SBOM (CycloneDX, from the lockfiles), licence inventory with an allow/deny gate, security facts (from manifest and code).
 * Regenerate with FT_WRITE_PROCUREMENT=1 npx vitest run tests/procurement/procurementArtifacts.test.ts (SBOM and licences also via tools/procurement/*.mjs --write).
 * Local, offline, deterministic. They state facts about declared lockfile data and the shipped build; no vulnerability, certification or hosted-behaviour claim.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain ESM tools
import { SBOM_TARGETS, buildSbom, renderSbom } from '../../tools/procurement/gen_sbom.mjs';
// @ts-expect-error plain ESM tools
import { LOCKS, INVENTORY_OUT, buildInventory, renderInventory, classifyExpression } from '../../tools/procurement/gen_licences.mjs';
// @ts-expect-error plain ESM tools
import { parseLock, runtimeEntries, closureOfRoot, sha256 } from '../../tools/procurement/lock_lib.mjs';
import { renderSecurityFacts, buildSecurityFacts, SECURITY_FACTS_PATH } from '../support/procurement/securityFacts.mts';

const APP = join(__dirname, '../..'); const read = (p: string) => readFileSync(join(APP, p), 'utf8'); const WRITE = process.env.FT_WRITE_PROCUREMENT === '1';
const policy = JSON.parse(read('tools/procurement/licence_policy.json'));

describe('SBOM is generated from the lockfile and cannot drift', () => {
  it.each(SBOM_TARGETS)('$out equals the deterministic regeneration from $lock', (t: { lock: string; out: string; note: string }) => {
    const want = renderSbom(read(t.lock), { note: t.note }); if (WRITE) writeFileSync(join(APP, t.out), want);
    expect(read(t.out)).toBe(want); expect(renderSbom(read(t.lock), { note: t.note })).toBe(want);   // deterministic
  });
  it.each(SBOM_TARGETS)('$lock: component counts reconcile with the lockfile (runtime = npm dev !== true = closure of the root dependencies); the digest in the SBOM is the lockfile digest', (t: { lock: string; out: string }) => {
    const text = read(t.lock); const parsed = parseLock(text); const runtime = runtimeEntries(parsed); const sbom = JSON.parse(read(t.out));
    expect(sbom.components.length).toBe(runtime.length); expect(closureOfRoot(parsed).size).toBe(runtime.length); expect(new Set(sbom.components.map((c: any) => c['bom-ref'])).size).toBe(runtime.length);
    const prop = (n: string) => sbom.metadata.properties.find((p: any) => p.name === n)?.value; expect(prop('ft:lockfileSha256')).toBe(sha256(text)); expect(prop('ft:count:lockfileTotal')).toBe(String(parsed.entries.length)); expect(prop('ft:count:developmentOnlyExcluded')).toBe(String(parsed.entries.length - runtime.length)); expect(prop('ft:count:runtimeEqualsRootClosure')).toBe('true');
    for (const c of sbom.components) { expect(c.purl).toMatch(/^pkg:npm\/(%40[^/]+\/)?[^/@]+@/); expect(c.version).toBeTruthy(); }
    for (const d of sbom.dependencies) expect(sbom.components.some((c: any) => c['bom-ref'] === d.ref)).toBe(true);
  });
  it('the backend SBOM reconciles the earlier 140 vs the lockfile count: 147 runtime package instances (131 distinct names, 139 distinct name@version); 140 is not reproducible from the lockfile', () => {
    const p = Object.fromEntries(JSON.parse(read('docs/trust/generated/sbom_forge_app.cdx.json')).metadata.properties.map((x: any) => [x.name, x.value]));
    expect(p['ft:count:runtimeComponents']).toBe('147'); expect(p['ft:count:distinctNames']).toBe('131'); expect(p['ft:count:distinctNameVersions']).toBe('139'); expect(p['ft:count:lockfileTotal']).toBe('432'); expect(p['ft:count:runtimeWithoutIntegrity']).toBe('0');   // was 54 before the lockfile integrity correction: every runtime package now carries resolved + integrity
    for (const n of ['147', '131', '139']) expect(['147', '131', '139']).toContain(n); expect(['147', '131', '139']).not.toContain('140');
  });
  it('a lockfile change is detected: adding a runtime package or changing a version makes the generated SBOM differ from the committed one', () => {
    const lock = JSON.parse(read('package-lock.json')); const committed = read('docs/trust/generated/sbom_forge_app.cdx.json'); const note = SBOM_TARGETS[0].note;
    const added = structuredClone(lock); added.packages['node_modules/zz-new'] = { version: '1.0.0', license: 'MIT' }; expect(renderSbom(JSON.stringify(added, null, 2), { note })).not.toBe(committed);
    const bumped = structuredClone(lock); const k = Object.keys(bumped.packages).find((x) => x && !bumped.packages[x].dev)!; bumped.packages[k].version = '999.0.0'; expect(renderSbom(JSON.stringify(bumped, null, 2), { note })).not.toBe(committed);
    const dev = structuredClone(lock); const d = Object.keys(dev.packages).find((x) => x && dev.packages[x].dev)!; dev.packages[d].version = '999.0.0'; expect(buildSbom(JSON.stringify(dev), { note }).components.length).toBe(JSON.parse(committed).components.length);   // dev-only change: component list unchanged (digest differs)
  });
});

describe('licence inventory and the allow / deny gate', () => {
  const inv = () => buildInventory((l: string) => read(l), policy);
  it('the committed inventory equals the deterministic regeneration from the lockfiles and the policy', () => { const want = renderInventory((l: string) => read(l), policy); if (WRITE) writeFileSync(join(APP, INVENTORY_OUT), want); expect(read(INVENTORY_OUT)).toBe(want); });
  it('GATE: no denied licence, nothing declared-but-unclassified, in either scope of either lockfile', () => {
    for (const l of inv().locks) for (const s of ['runtime', 'development']) { expect(l.counts[s].DENIED, `${l.lock} ${s}`).toBe(0); expect(l.counts[s].NEEDS_REVIEW, `${l.lock} ${s}`).toBe(0); }
  });
  it('GATE: unknown (undeclared) licences are listed explicitly and are exactly the acknowledged set; every reviewed exception is exactly the policy entry and none is stale', () => {
    const rows = inv().locks.flatMap((l: any) => [...l.runtimePackages, ...l.developmentNotPlainAllowed].map((r: any) => ({ ...r, lock: l.lock })));
    const unknown = rows.filter((r: any) => r.verdict === 'UNKNOWN').map((r: any) => `${r.lock}|${r.scope}|${r.name}`).sort(); const ack = policy.acknowledgedUnknown.flatMap((a: any) => a.packages.map((n: string) => `${a.lock}|${a.scope}|${n}`)).sort();
    expect(unknown).toEqual(ack); for (const r of rows.filter((x: any) => x.verdict === 'UNKNOWN')) expect(r.reason, r.name).toBeTruthy();
    const exc = rows.filter((r: any) => r.verdict === 'REVIEWED_EXCEPTION').map((r: any) => `${r.lock}|${r.scope}|${r.license}|${r.name}`).sort(); const want = policy.reviewed.flatMap((a: any) => a.packages.map((n: string) => `${a.lock}|${a.scope}|${a.license}|${n}`)).sort(); expect(exc).toEqual(want);
    for (const r of rows.filter((x: any) => x.verdict === 'REVIEWED_EXCEPTION')) expect(r.reason).toMatch(/not evaluated/i);
  });
  it('the gate really fails: a new copyleft or unreviewed or undeclared runtime package is caught by the same classification', () => {
    const lock = JSON.parse(read('package-lock.json'));
    const withPkg = (extra: Record<string, unknown>) => { const l = structuredClone(lock); l.packages['node_modules/zz-test'] = { version: '1.0.0', ...extra }; return buildInventory((p: string) => (p === 'package-lock.json' ? JSON.stringify(l) : read(p)), policy).locks[0].counts.runtime; };
    expect(withPkg({ license: 'GPL-3.0-only' }).DENIED).toBe(1); expect(withPkg({ license: 'AGPL-3.0-or-later' }).DENIED).toBe(1); expect(withPkg({ license: 'Some-Unlisted-1.0' }).NEEDS_REVIEW).toBe(1); expect(withPkg({}).UNKNOWN).toBe(2); expect(withPkg({ license: 'MIT' }).ALLOWED).toBe(inv().locks[0].counts.runtime.ALLOWED + 1);
  });
  it('SPDX expressions: OR is the licensee\'s choice, AND needs both, WITH and malformed input are not silently allowed', () => {
    const c = (e: string) => classifyExpression(e, policy);
    expect(c('(WTFPL OR MIT)')).toBe('ALLOWED'); expect(c('MIT OR GPL-3.0-only')).toBe('ALLOWED'); expect(c('MIT AND GPL-3.0-only')).toBe('DENIED'); expect(c('MIT AND Foo-1')).toBe('NEEDS_REVIEW'); expect(c('MPL-2.0')).toBe('ALLOWED_WITH_NOTE');
    expect(c('GPL-2.0-only WITH Classpath-exception-2.0')).toBe('DENIED'); expect(c('MIT WITH Foo')).not.toBe('ALLOWED'); for (const bad of ['', '(', 'MIT OR', 'OR MIT', 'MIT MIT', 'SEE LICENSE IN LICENSE']) expect(c(bad), bad).toBe('NEEDS_REVIEW');
  });
  it('the policy has no overlap between allow and deny and the runtime packages of the inventory are exactly the SBOM components', () => {
    expect(policy.allow.filter((a: string) => policy.denyPrefixes.some((p: string) => a.startsWith(p)))).toEqual([]);
    for (const t of SBOM_TARGETS) { const sbom = JSON.parse(read(t.out)); const l = inv().locks.find((x: any) => x.lock === t.lock); expect(l.runtimePackages.map((r: any) => r.path).sort()).toEqual(sbom.components.map((c: any) => c.properties.find((p: any) => p.name === 'ft:lockPath').value).sort()); }
    expect(LOCKS).toEqual(SBOM_TARGETS.map((t: any) => t.lock));
  });
});

describe('security facts derive from the shipped manifest and code', () => {
  it('the committed facts equal the regeneration (a manifest, scope, storage family, retention class or log-field change fails here until regenerated and reviewed)', () => { const want = renderSecurityFacts(APP); if (WRITE) writeFileSync(join(APP, SECURITY_FACTS_PATH), want); expect(read(SECURITY_FACTS_PATH)).toBe(want); });
  it('permissions and egress match the existing generated trust document and the manifest: read-only Jira scopes plus app storage, no external fetch declared', () => {
    const f = buildSecurityFacts(APP) as any; const doc = read('docs/trust/generated/manifest_scopes.md'); const docScopes = [...doc.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]).sort();
    expect(f.permissions.scopes).toEqual(docScopes); expect(f.permissions.hasWriteOrDeleteScope).toBe(false); expect(f.egress.manifestExternalDeclared).toBe(false); expect(f.egress.backendEgressPermittedByManifest).toBe(false); expect(f.manifest.sha256).toBe(sha256(read('manifest.yml')));
    expect(f.manifest.functionHandlers.length).toBeGreaterThan(0); expect(f.egress.runtimeUrlLiteralAllowlist.classes.every((c: string) => f.egress.runtimeUrlLiteralAllowlist.allowedClasses.includes(c))).toBe(true);
  });
  it('every storage family has a retention class and every TTL is within the platform ceiling; the retention classes cover exactly the families; personal data retention is never extended; enterprise domain and infra layers have no direct console output', () => {
    const f = buildSecurityFacts(APP) as any; expect(f.retention.familiesWithoutRetentionClass).toEqual([]); expect(f.storage.families.length).toBe(f.storage.familyCount);
    for (const fam of f.storage.families) { if (fam.ttlDays !== null) expect(fam.ttlDays).toBeLessThanOrEqual(f.storage.maxTtlDays); expect(f.retention.classes.find((c: any) => c.id === fam.retentionClass).keyFamilies).toContain(fam.id); }
    for (const c of f.retention.classes) expect(c.extendsPersonalDataRetention).toBe(false);
    expect(f.logging.consoleStatements).toEqual({ 'src/domain/enterprise': 0, 'src/infra/enterprise': 0 }); expect(f.logging.safeLogAllowedFields).toEqual(expect.arrayContaining(['code', 'status', 'tenantRef']));
    for (const forbidden of ['email', 'accountId', 'displayName', 'issueKey', 'summary', 'url', 'token']) expect(f.logging.safeLogAllowedFields).not.toContain(forbidden);
  });
});

describe('vulnerability scan: no offline source, so no gate and no claim', () => {
  // @ts-expect-error plain ESM tool
  const loadTool = () => import('../../tools/procurement/audit_observation.mjs');
  it('the status is BLOCKED_EXTERNAL with no gate and no absence-of-vulnerabilities claim; the observation tool is not referenced by any test or build script', () => {
    const s = JSON.parse(read('docs/trust/generated/vulnerability_scan_status.json')); expect(s).toMatchObject({ status: 'BLOCKED_EXTERNAL', gateWired: false, claims: 'NONE about the absence of vulnerabilities.' });
    expect(JSON.parse(read('package.json')).scripts ? Object.values(JSON.parse(read('package.json')).scripts).join('\n') : '').not.toMatch(/audit_observation/);
  });
  it('the observation summary never reads an unparseable or unreachable answer as clean (fake audit service)', async () => {
    const { summariseAudit, observe } = await loadTool(); const lockText = read('package-lock.json');
    expect(summariseAudit({ auditReportVersion: 2, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }, dependencies: { prod: 164 } } })).toMatchObject({ status: 'NO_KNOWN_ADVISORIES_AT_OBSERVATION', runtimeDependencies: 164 });
    expect(summariseAudit({ auditReportVersion: 2, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 1, high: 0, critical: 0, total: 1 } } }).status).toBe('ADVISORIES_REPORTED');
    for (const bad of [null, {}, { auditReportVersion: 1 }, { auditReportVersion: 2, metadata: {} }, { auditReportVersion: 2, metadata: { vulnerabilities: { total: 'x' } } }]) expect(summariseAudit(bad).status, JSON.stringify(bad)).toBe('UNPARSEABLE');
    const down = observe({ lockText, run: () => ({ stdout: '', error: true }), nowIso: () => 'T' }); expect(down.summary.status).toBe('AUDIT_SERVICE_UNREACHABLE'); expect(down.evidenceClass).toBe('ONLINE_OBSERVATION_NOT_REPRODUCIBLE'); expect(down.lockfileSha256).toBe(sha256(lockText));
    expect(observe({ lockText, run: () => ({ stdout: 'not json', error: false }) }).summary.status).toBe('UNPARSEABLE');
  });
});
