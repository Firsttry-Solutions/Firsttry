/**
 * public_docs_allowlist.test.ts
 *
 * CI gate for the GitHub Pages publication path. Only files named in
 * docs/public-docs-allowlist.json may be published, and the builder
 * (tools/pages/public_docs_bundle.mjs) must fail closed on every violation.
 *
 * Part 1 checks the real repository. Part 2 holds the negative controls: each one builds a small
 * throw-away repository, introduces exactly one violation, and expects the validator to refuse it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { pathToFileURL } from 'url';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const MODULE = path.join(REPO_ROOT, 'tools/pages/public_docs_bundle.mjs');
const WORKFLOW = path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml');

let mod: any;
const tmpDirs: string[] = [];

beforeAll(async () => {
  mod = await import(pathToFileURL(MODULE).href);
});
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function codes(errors: string[]): string[] {
  return errors.map((e) => e.split(':')[0]);
}

/** Build a throw-away repository: docs files, the real banned-claims list and a manifest. */
function makeRepo(files: Record<string, string>, publish: string[], manifestExtra: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-'));
  tmpDirs.push(root);
  fs.mkdirSync(path.join(root, 'tools/marketplace/readiness'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, 'tools/marketplace/readiness/BANNED_CLAIMS.txt'),
    path.join(root, 'tools/marketplace/readiness/BANNED_CLAIMS.txt'),
  );
  const all: Record<string, string> = { 'index.html': '<html><body>ok</body></html>', ...files };
  for (const [rel, content] of Object.entries(all)) {
    const abs = path.join(root, 'docs', rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  const manifest = {
    schema: 1,
    hold: false,
    contact: 'contact.us@opsiq.solutions',
    base_path: '/Firsttry/',
    allowed_external_hosts: ['atlassian.com', 'developer.atlassian.com'],
    publish,
    classification_rules: [],
    ...manifestExtra,
  };
  fs.writeFileSync(path.join(root, 'docs/public-docs-allowlist.json'), JSON.stringify(manifest, null, 2));
  return root;
}

function runValidate(root: string) {
  return mod.validate(root, { requireTracked: false });
}

describe('real repository: allowlisted publication bundle', () => {
  it('validates with every allowlisted file tracked by git', () => {
    const { errors, publish } = mod.validate(REPO_ROOT, { requireTracked: true });
    expect(errors).toEqual([]);
    expect(publish.length).toBeGreaterThan(5);
  });

  it('stages exactly the allowlist and nothing else from docs/', () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-')), 'stage');
    tmpDirs.push(path.dirname(out));
    const res = mod.build(REPO_ROOT, out, { requireTracked: true });
    expect(res.errors).toEqual([]);
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/public-docs-allowlist.json'), 'utf8'));
    expect([...res.copied].sort()).toEqual([...manifest.publish].sort());
    const tracked = execFileSync('git', ['ls-files', '-z', '--', 'docs'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\0').filter(Boolean).map((f) => f.replace(/^docs\//, ''));
    const notPublished = tracked.filter((f) => !manifest.publish.includes(f));
    expect(notPublished.length).toBeGreaterThan(200);
    for (const f of notPublished) expect(fs.existsSync(path.join(out, f)), `leaked: ${f}`).toBe(false);
  });

  it('never publishes the manifest, audit, evidence, internal, planning or secret material', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/public-docs-allowlist.json'), 'utf8'));
    const bad = /(^|\/)(audit_artifacts|audit_reports|evidence|PROOF|internal|ops|adr|artifacts|screenshots)\/|rg_secrets|public-docs-allowlist|^PHASE|ci_and_artifacts|\.(json|ya?ml|png|gif|txt|zip|log)$/;
    for (const f of manifest.publish) expect(bad.test(f), f).toBe(false);
    expect(manifest.publish).toContain('index.html');
    expect(manifest.contact).toBe('contact.us@opsiq.solutions');
  });

  it('classifies every tracked docs file and agrees with the allowlist', () => {
    const rows = mod.classify(REPO_ROOT, { requireTracked: true });
    const tracked = execFileSync('git', ['ls-files', '-z', '--', 'docs'], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    expect(rows.length).toBe(tracked.length);
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/public-docs-allowlist.json'), 'utf8'));
    const pub = rows.filter((r: any) => r.cls === 'PUBLISH').map((r: any) => r.file.replace(/^docs\//, '')).sort();
    expect(pub).toEqual([...manifest.publish].sort());
    for (const r of rows) expect(['PUBLISH', 'EXCLUDE-internal', 'NEEDS-OWNER']).toContain(r.cls);
  });

  it('the publication workflow uploads the staging directory only and never docs/', () => {
    const wf = fs.readFileSync(WORKFLOW, 'utf8');
    expect(wf).toMatch(/node tools\/pages\/public_docs_bundle\.mjs build --out/);
    const uploadPaths = [...wf.matchAll(/^\s*path:\s*(.+)$/gm)].map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''));
    expect(uploadPaths.length).toBe(1);
    expect(uploadPaths[0]).toContain('public-docs');
    expect(uploadPaths[0]).not.toMatch(/^(\.\/)?docs\/?$/);
    // build must precede the upload, and the upload must honour the hold output
    expect(wf.indexOf('public_docs_bundle.mjs build')).toBeLessThan(wf.indexOf('upload-pages-artifact'));
    expect(wf).toMatch(/hold != 'true'/);
    expect(wf).toMatch(/github\.ref == 'refs\/heads\/main'/);
  });

  it('other Pages workflows cannot publish the docs directory on push', () => {
    const dir = path.join(REPO_ROOT, '.github/workflows');
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.yml') && n !== 'deploy-pages.yml')) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      if (!/deploy-pages@|upload-pages-artifact@/.test(text)) continue;
      const trigger = text.split(/^jobs:/m)[0];
      expect(/^\s*push:/m.test(trigger), `${f} publishes to Pages on push`).toBe(false);
    }
  });
});

describe('negative controls: manifest entries', () => {
  it('fails when an allowlisted file is missing', () => {
    const root = makeRepo({}, ['index.html', 'privacy.html']);
    expect(codes(runValidate(root).errors)).toContain('MISSING_FILE');
  });

  it.each([
    ['parent traversal', '../README.md'],
    ['absolute path', '/etc/passwd'],
    ['glob', '*.md'],
    ['backslash', 'a\\b.md'],
    ['directory form', 'legal/'],
    ['not normalised', './index.html'],
  ])('rejects a bad entry: %s', (_label, entry) => {
    const root = makeRepo({}, ['index.html', entry]);
    expect(codes(runValidate(root).errors)).toContain('BAD_ENTRY');
  });

  it('rejects duplicates and a missing index.html', () => {
    const dup = makeRepo({}, ['index.html', 'index.html']);
    expect(codes(runValidate(dup).errors)).toContain('DUPLICATE_ENTRY');
    const noIndex = makeRepo({ 'a.md': 'x' }, ['a.md']);
    expect(codes(runValidate(noIndex).errors)).toContain('MISSING_INDEX');
  });

  it('rejects allowlisting the manifest, directories and symlinks', () => {
    const root = makeRepo({ 'real.md': 'hello' }, ['index.html', 'public-docs-allowlist.json', 'sub']);
    fs.mkdirSync(path.join(root, 'docs/sub'));
    const res = runValidate(root);
    expect(codes(res.errors)).toEqual(expect.arrayContaining(['SENSITIVE_PATH', 'NOT_A_FILE']));
    const root2 = makeRepo({ 'real.md': 'hello' }, ['index.html', 'link.md']);
    fs.symlinkSync(path.join(root2, 'docs/real.md'), path.join(root2, 'docs/link.md'));
    expect(codes(runValidate(root2).errors)).toContain('SYMLINK');
  });

  it.each([
    ['rg_secrets scan output', 'audit_artifacts/repo_audit/_raw/rg_secrets.txt'],
    ['rg_secrets in a markdown name', 'rg_secrets_notes.md'],
    ['audit artifact folder', 'audit_artifacts/summary.md'],
    ['audit report folder', 'audit_reports/report.md'],
    ['evidence folder', 'evidence/pack/readme.md'],
    ['proof folder', 'PROOF/run1.md'],
    ['internal notes folder', 'internal/notes.md'],
    ['internal CI notes', 'ops/06_ci_and_artifacts.md'],
    ['historical phase document', 'PHASE_9_V2_SPEC.md'],
    ['planning document', 'release-plan.md'],
    ['roadmap document', 'ROADMAP.md'],
    ['delivery report', 'ENTERPRISE_DELIVERY_COMPLETE.md'],
    ['pages pipeline note', 'pages-pipeline-inventory.md'],
  ])('rejects a sensitive path: %s', (_label, rel) => {
    const root = makeRepo({ [rel]: 'harmless text' }, ['index.html', rel]);
    expect(codes(runValidate(root).errors)).toContain('SENSITIVE_PATH');
  });

  it.each(['data.json', 'shot.png', 'out.log', 'bundle.zip', 'conf.yml', 'notes.txt', '.env'])('rejects extension or hidden file %s', (rel) => {
    const root = makeRepo({ [rel]: 'x' }, ['index.html', rel]);
    const c = codes(runValidate(root).errors);
    expect(c).toContain('EXTENSION_NOT_ALLOWED');
  });

  it('an untracked allowlisted file fails when git tracking is required', () => {
    const root = makeRepo({ 'page.md': 'hello' }, ['index.html', 'page.md']);
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', 'docs/index.html'], { cwd: root });
    const res = mod.validate(root, { requireTracked: true });
    expect(res.errors).toContain('UNTRACKED_FILE: page.md');
  });
});

describe('negative controls: content', () => {
  const secretCases: Array<[string, string]> = [
    ['private key block', ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')],
    ['GitHub token', 'token ' + 'ghp_' + 'A1b2'.repeat(10)],
    ['AWS access key id', 'key ' + 'AKIA' + 'ABCDEFGHIJKLMNOP'],
    ['JWT-like token', 'eyJ' + 'abcdefghijk' + '.' + 'eyJ' + 'abcdefghijk' + '.' + 'abcdefghijkl'],
    ['rg_secrets reference', 'see rg_secrets.txt'],
    ['internal CI note reference', 'details in docs/ops/06_ci_and_artifacts.md'],
    ['CI run reference', 'https://github.com/o/r/actions/runs/123456'],
  ];
  it.each(secretCases)('rejects sensitive content: %s', (_l, text) => {
    const root = makeRepo({ 'page.md': text }, ['index.html', 'page.md']);
    expect(codes(runValidate(root).errors)).toContain('SENSITIVE_CONTENT');
  });

  const claimCases: Array<[string, string, string]> = [
    ['zero egress', 'The app has zero egress.', 'CLAIM_ZERO-EGRESS'],
    ['zero-egress policy', 'Zero-egress policy enforced.', 'CLAIM_ZERO-EGRESS'],
    ['immutable', 'Evidence records are immutable.', 'CLAIM_IMMUTABLE'],
    ['append-only', 'The ledger is append-only.', 'CLAIM_IMMUTABLE'],
    ['SLA', 'We provide a 99.9% SLA.', 'CLAIM_SLA'],
    ['uptime', 'Uptime is monitored.', 'CLAIM_SLA'],
    ['24/7 support', 'Support is available 24/7.', 'CLAIM_SUPPORT-HOURS'],
    ['support hours', 'Our support hours are 9 to 5.', 'CLAIM_SUPPORT-HOURS'],
    ['numeric response time', 'We respond within 4 hours.', 'CLAIM_RESPONSE-COMMITMENT'],
    ['old contact address', 'Mail contact@firsttry.run for help.', 'CLAIM_CONTACT-OLD-DOMAIN'],
    ['pricing amount', 'The Premium plan costs $10 per month.', 'CLAIM_PRICING'],
    ['pricing tier', 'Choose the Standard tier.', 'CLAIM_PRICING'],
    ['AWS backup', 'Backups are kept in AWS S3.', 'CLAIM_AWS-BACKUP'],
    ['backup promise', 'Daily backups of your data are kept.', 'CLAIM_BACKUP'],
    ['certification claim', 'The app is SOC 2 Type II.', 'CLAIM_CERTIFICATION'],
    ['certified claim', 'Security controls are certified.', 'CLAIM_CERTIFICATION'],
    ['compliance claim', 'The app is GDPR compliant.', 'CLAIM_COMPLIANT'],
    ['governing law', 'These Terms are governed by the laws of Delaware.', 'CLAIM_GOVERNING-LAW'],
    ['legal entity', 'Legal Entity: Example Holdings', 'CLAIM_LEGAL-ENTITY'],
    ['unreleased capability', 'Scheduled snapshots run daily.', 'CLAIM_UNRELEASED'],
    ['roadmap', 'See our roadmap for upcoming features.', 'CLAIM_UNRELEASED'],
  ];
  it.each(claimCases)('rejects banned claim: %s', (_l, text, code) => {
    const root = makeRepo({ 'page.md': text }, ['index.html', 'page.md']);
    expect(codes(runValidate(root).errors)).toContain(code);
  });

  it('rejects phrases from the shared marketplace banned-claims list', () => {
    const root = makeRepo({ 'page.md': 'Your data is 100% secure and guaranteed.' }, ['index.html', 'page.md']);
    expect(codes(runValidate(root).errors)).toContain('BANNED_PHRASE');
  });

  it('rejects any e-mail address other than the approved contact', () => {
    const root = makeRepo({ 'page.md': 'Write to someone@example.org.' }, ['index.html', 'page.md']);
    expect(codes(runValidate(root).errors)).toContain('EMAIL_NOT_ALLOWED');
  });

  it('accepts truthful negated statements and the approved contact', () => {
    const text = [
      'The app is not certified and holds no SOC 2 report.',
      'No SLA is offered and we do not promise uptime.',
      'Backups that Atlassian keeps follow Atlassian retention.',
      'There are no scheduled snapshots.',
      'Mail contact.us@opsiq.solutions.',
    ].join('\n');
    const root = makeRepo({ 'page.md': text }, ['index.html', 'page.md']);
    expect(runValidate(root).errors).toEqual([]);
  });

  it('is applied to a mutated copy of every real published page (the real pages are clean, one injected claim is caught)', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/public-docs-allowlist.json'), 'utf8'));
    const files: Record<string, string> = {};
    for (const rel of manifest.publish) files[rel] = fs.readFileSync(path.join(REPO_ROOT, 'docs', rel), 'utf8');
    const clean = makeRepo(files, manifest.publish, { allowed_external_hosts: manifest.allowed_external_hosts });
    expect(runValidate(clean).errors).toEqual([]);
    for (const rel of manifest.publish.filter((r: string) => r.endsWith('.md') || r.endsWith('.html'))) {
      const mutated = { ...files, [rel]: files[rel] + '\nThe platform guarantees zero egress.\n' };
      const root = makeRepo(mutated, manifest.publish, { allowed_external_hosts: manifest.allowed_external_hosts });
      const c = codes(runValidate(root).errors);
      expect(c, rel).toContain('CLAIM_ZERO-EGRESS');
    }
  });
});

describe('negative controls: links', () => {
  it('rejects a link to a file that is not allowlisted (relative, markdown and html)', () => {
    const root = makeRepo(
      { 'page.md': 'See [ci notes](ops/06_ci.md) and [more](other.md).', 'ops/06_ci.md': 'x', 'other.md': 'y', 'h.html': '<a href="other.md">x</a>' },
      ['index.html', 'page.md', 'h.html'],
    );
    const errs = runValidate(root).errors.filter((e: string) => e.startsWith('LINK_OUTSIDE_BUNDLE'));
    expect(errs.length).toBe(3);
  });

  it('rejects site-absolute links outside the base path and parent escapes', () => {
    const root = makeRepo({ 'page.md': '[a](/other-site/x.html) [b](../../etc/passwd) [c](/Firsttry/nothere/)' }, ['index.html', 'page.md']);
    const errs = runValidate(root).errors.filter((e: string) => e.startsWith('LINK_OUTSIDE_BUNDLE'));
    expect(errs.length).toBe(3);
  });

  it('rejects external links to hosts that are not allowlisted, and unsafe schemes', () => {
    const root = makeRepo({ 'page.md': '[a](https://github.com/o/r/blob/main/docs/ops/x.md) [b](javascript:alert(1))' }, ['index.html', 'page.md']);
    expect(codes(runValidate(root).errors)).toEqual(expect.arrayContaining(['LINK_EXTERNAL_NOT_ALLOWED', 'LINK_SCHEME']));
  });

  it('accepts anchors, mailto, allowlisted external hosts, in-bundle files and directory indexes', () => {
    const root = makeRepo(
      {
        'page.md': '[a](#top) [b](mailto:contact.us@opsiq.solutions) [c](https://developer.atlassian.com/platform/forge/) [d](sub/p.html#x) [e](/Firsttry/sub/) [f](`not/a/link.md`)',
        'sub/index.html': '<a href="../page.md">up</a>',
        'sub/p.html': '<p>p</p>',
      },
      ['index.html', 'page.md', 'sub/index.html', 'sub/p.html'],
    );
    expect(runValidate(root).errors).toEqual([]);
  });

  it('rejects a meta-refresh target outside the bundle', () => {
    const root = makeRepo({ 'moved.html': '<meta http-equiv="refresh" content="0; url=../gone.html">' }, ['index.html', 'moved.html']);
    expect(codes(runValidate(root).errors)).toContain('LINK_OUTSIDE_BUNDLE');
  });
});

describe('negative controls: build and hold', () => {
  it('stages only allowlisted files even when other files exist, and copies byte-for-byte', () => {
    const root = makeRepo({ 'keep.md': 'keep me', 'secret-notes.md': 'not listed', 'ops/x.md': 'internal' }, ['index.html', 'keep.md']);
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-')), 'stage');
    tmpDirs.push(path.dirname(out));
    const res = mod.build(root, out, { requireTracked: false });
    expect(res.errors).toEqual([]);
    expect(res.copied).toEqual(['index.html', 'keep.md']);
    expect(fs.existsSync(path.join(out, 'secret-notes.md'))).toBe(false);
    expect(fs.existsSync(path.join(out, 'ops'))).toBe(false);
    expect(fs.readFileSync(path.join(out, 'keep.md'), 'utf8')).toBe('keep me');
  });

  it('creates nothing when validation fails', () => {
    const root = makeRepo({ 'bad.md': 'zero egress' }, ['index.html', 'bad.md']);
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-')), 'stage');
    tmpDirs.push(path.dirname(out));
    const res = mod.build(root, out, { requireTracked: false });
    expect(res.errors.length).toBeGreaterThan(0);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('refuses a non-empty staging directory', () => {
    const root = makeRepo({}, ['index.html']);
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-'));
    tmpDirs.push(out);
    fs.writeFileSync(path.join(out, 'stale.md'), 'stale');
    const res = mod.build(root, out, { requireTracked: false });
    expect(codes(res.errors)).toContain('STAGING_NOT_EMPTY');
  });

  it('hold=true validates but stages and deploys nothing', () => {
    const root = makeRepo({}, ['index.html'], { hold: true });
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-')), 'stage');
    tmpDirs.push(path.dirname(out));
    const res = mod.build(root, out, { requireTracked: false });
    expect(res.errors).toEqual([]);
    expect(res.hold).toBe(true);
    expect(fs.existsSync(out)).toBe(false);
  });

  it('hold=true still fails closed when the allowlist is invalid', () => {
    const root = makeRepo({}, ['index.html', 'missing.md'], { hold: true });
    const res = mod.build(root, path.join(os.tmpdir(), 'pubdocs-never'), { requireTracked: false });
    expect(codes(res.errors)).toContain('MISSING_FILE');
  });

  it('rejects a manifest without a boolean hold flag or with another contact', () => {
    const a = makeRepo({}, ['index.html'], { hold: 'no' });
    expect(runValidate(a).errors.join('\n')).toMatch(/hold must be a boolean/);
    const b = makeRepo({}, ['index.html'], { contact: 'contact@firsttry.run' });
    expect(runValidate(b).errors.join('\n')).toMatch(/approved address/);
  });

  it('CLI exits 1 on a violation and 0 on a clean build', () => {
    const bad = makeRepo({ 'x.md': 'immutable' }, ['index.html', 'x.md']);
    const good = makeRepo({}, ['index.html']);
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pubdocs-out-')), 'stage');
    tmpDirs.push(path.dirname(out));
    const run = (root: string, o: string) => {
      try {
        execFileSync('node', [MODULE, 'build', '--repo', root, '--allow-untracked', '--out', o], { stdio: 'pipe' });
        return 0;
      } catch (e: any) {
        return e.status;
      }
    };
    expect(run(bad, path.join(path.dirname(out), 'bad'))).toBe(1);
    expect(run(good, out)).toBe(0);
  });
});
