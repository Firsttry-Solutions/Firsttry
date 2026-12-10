import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { scopesFor, type WriteCapabilityId } from '../../../src/domain/enterprise/writes/jiraWriteAllowlist';

const APP = join(__dirname, '../../..'); const REPO = join(APP, '../..');
const B = await import(join(APP, 'tools/release/candidate_binding.mjs'));
const read = (p: string) => readFileSync(join(APP, p), 'utf8');
const scopesOf = (t: string): string[] => (t.match(/permissions:\n {2}scopes:\n((?: {4}- .+\n)+)/)?.[1].trim().split('\n').map((l) => l.trim().slice(2)) ?? []);
const MARK = /^# NON-PRODUCTION WRITE-SCOPE VARIANT \(R77\)\. NEVER DEPLOY\./m;
const PLACEHOLDER_ID = 'ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000';
/** Variants created before the placeholder rule: they carry the production app id (pinned here; a NEW variant must use the placeholder). */
const LEGACY = ['write-create-task', 'write-restore-field', 'write-restore-field-rollback', 'write-trash-field'];
const VARIANTS: Record<string, WriteCapabilityId> = { 'write-create-task': 'C1', 'write-restore-field': 'C2', 'write-trash-field': 'C3', 'write-permission-scheme': 'C5', 'write-project-role-actors': 'C6', 'write-workflow-screen': 'C7', 'write-filter-dashboard': 'C8', 'write-config-restore': 'C9' };
const variantFiles = (): string[] => readdirSync(join(APP, 'variants')).filter((d) => statSync(join(APP, 'variants', d)).isDirectory()).flatMap((d) => readdirSync(join(APP, 'variants', d)).filter((f) => f.endsWith('.yml')).map((f) => `variants/${d}/${f}`));
const walk = (dir: string, out: string[] = []): string[] => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist') continue; const p = join(dir, e.name); if (e.isDirectory()) walk(p, out); else out.push(p); } return out; };

describe('R77 write-scope variant manifests: isolated, non-production, never a release input', () => {
  it('the shipped manifests are untouched: manifest.yml matches its integrity baseline and keeps three scopes; manifest.nonprod-licence.yml is exactly the licensing derivation', () => {
    const main = read('manifest.yml');
    expect(createHash('sha256').update(main).digest('hex')).toBe(read('docs/evidence/baselines/manifest.yml.sha256').split(/\s+/)[0]);
    expect(scopesOf(main)).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']); expect(main).not.toMatch(/write:|delete:|manage:/);
    expect(read('manifest.nonprod-licence.yml')).toBe(B.deriveLicensingManifest(main));
  });
  it('the only manifest*.yml in the app root are the two shipped ones; the release tool lists exactly those two', () => {
    expect(readdirSync(APP).filter((f) => /^manifest.*\.yml$/.test(f)).sort()).toEqual(['manifest.nonprod-licence.yml', 'manifest.yml']);
    expect(read('tools/release/prefreeze_check.mjs')).toMatch(/const MANIFESTS = \['manifest\.yml', 'manifest\.nonprod-licence\.yml'\];/);
  });
  it('no deploy, guard, release, build, CI or package tooling references a variant (path, extension or directory)', () => {
    const roots = [join(APP, 'tools'), join(APP, 'scripts'), join(REPO, 'scripts'), join(REPO, '.github'), join(APP, 'src'), join(APP, 'Dockerfile'), join(APP, 'package.json'), join(REPO, 'package.json'), join(APP, 'vitest.config.mjs')].filter(existsSync);
    const hits: string[] = [];
    for (const r of roots) for (const f of statSync(r).isDirectory() ? walk(r) : [r]) { if (!/\.(m?js|cjs|ts|sh|ya?ml|json|py)$|Dockerfile$/.test(f)) continue; const t = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|\*|#).*$/gm, ''); if (/variants\/write-|\.variant\.yml|manifest\.write-/.test(t)) hits.push(relative(REPO, f)); }
    expect(hits).toEqual([]);
    // the release tools never glob manifests: no readdir-then-filter on a manifest*.yml pattern
    for (const f of walk(join(APP, 'tools/release')).filter((x) => /\.m?js$/.test(x))) expect(readFileSync(f, 'utf8').split('\n').filter((l) => /readdirSync|glob/.test(l) && /manifest/i.test(l)), f).toEqual([]);
  });
  it('every variant is under variants/<name>/, named *.variant.yml, carries the non-production marker, is registered in the assessment JSON, and its tree is the mainline plus scopes only', () => {
    const files = variantFiles(); const main = read('manifest.yml'); const j = JSON.parse(read('docs/enterprise/write_scope_assessment_r77.json'));
    const registered = Object.values<any>(j.capabilities).map((c) => c.variant).filter(Boolean);
    const norm = (t: string) => t.replace(/^# NON-PRODUCTION.*\n/gm, '').replace(/ {4}- (?:read|write|delete):[a-z.-]+:jira\n/g, (m) => (/read:jira-/.test(m) ? m : '')).replace(/id: ari:cloud:ecosystem::app\/[0-9a-f-]+/, 'id: APP');
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const f of files) {
      expect(f, f).toMatch(/^variants\/write-[a-z-]+\/manifest\.write-[a-z-]+\.variant\.yml$/); const t = read(f);
      expect(t, f).toMatch(MARK); expect(t, f).not.toMatch(/licensing:|manage:|write:jira-work|external:|fetch:/);
      expect(norm(t), f).toBe(norm(main)); expect(parse(t).modules).toEqual(parse(main).modules);
      if (!LEGACY.some((l) => f.includes(`/${l}/`))) expect(t, f).toContain(`id: ${PLACEHOLDER_ID}`);
      if (!/rollback/.test(f)) expect(registered, f).toContain(f);
    }
    for (const f of registered) expect(files).toContain(f);
  });
  it('write and delete scopes of each variant equal the allowlist registry of its capability; reads are a superset of the registry reads (new variants: equal)', () => {
    for (const [dir, cap] of Object.entries(VARIANTS)) {
      const f = `variants/${dir}/manifest.${dir}.variant.yml`; const s = scopesOf(read(f)).filter((x) => !/^(read:jira-|storage:)/.test(x)); const want = scopesFor(cap);
      expect(s.filter((x) => x.startsWith('write:')).sort(), f).toEqual([...want.write]); expect(s.filter((x) => x.startsWith('delete:')).sort(), f).toEqual([...want.delete]);
      const reads = s.filter((x) => x.startsWith('read:')); for (const r of want.read) if (!['C1', 'C2', 'C3'].includes(cap)) expect(reads, `${f} ${r}`).toContain(r);
      if (!['C1', 'C2', 'C3'].includes(cap)) expect([...reads].sort(), f).toEqual([...want.read]);
    }
  });
  it('no variant combines the C3 delete scope with a C4/C7-publish style scope; C4 has no variant; no variant requests write:permission-scheme, write:workflow, delete:group or write:group', () => {
    expect(existsSync(join(APP, 'variants/write-group-admin'))).toBe(false);
    for (const f of variantFiles()) expect(read(f), f).not.toMatch(/write:permission-scheme:jira|write:workflow:jira|delete:group:jira|write:group:jira|delete:filter:jira|delete:dashboard:jira|delete:screen:jira|delete:workflow-scheme:jira/);
  });
});
