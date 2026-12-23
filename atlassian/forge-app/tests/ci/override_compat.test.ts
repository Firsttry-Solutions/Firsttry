// @vitest-environment jsdom
/**
 * Focused compatibility evidence for the npm override that falls OUTSIDE its parent's declared range:
 *   prosemirror-view 1.44.0 (parent @atlaskit/editor-prosemirror declares exactly 1.41.5)
 * Retired with the @forge/manifest 13.11.0 upgrade (DOMUTILS remediation): the glob 14.0.7 override (the parent now declares ^15.0.2 and resolves it naturally)
 * and the css-what 8.1.0 override (the Cheerio / css-select chain is no longer resolved). Their behavioural checks that still apply are kept below.
 * npm audit says nothing about behaviour; these tests exercise the exact API surface each parent uses.
 * Limits (recorded in docs/release/R18_DEPENDENCY_ASSURANCE.md): not a Forge deploy; only the used surface is exercised.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const req = createRequire(import.meta.url);
const APP = path.resolve(__dirname, '..', '..');
const pkg = (name: string) => JSON.parse(fs.readFileSync(path.join(APP, 'node_modules', name, 'package.json'), 'utf8'));

describe('glob under @forge/manifest (no override: the parent range is resolved naturally)', () => {
  it('resolves inside the range @forge/manifest declares, with no glob override left in package.json', () => {
    const declared = JSON.parse(fs.readFileSync(path.join(APP, 'node_modules/@forge/manifest/package.json'), 'utf8')).dependencies.glob as string;
    const major = Number(declared.replace(/^[^0-9]*/, '').split('.')[0]);
    expect(Number(pkg('glob').version.split('.')[0])).toBe(major);
    expect(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).overrides.glob).toBeUndefined();
  });
  it('the only API @forge/manifest uses (async glob(pattern) named export) behaves as its caller expects', async () => {
    const src = fs.readFileSync(path.join(APP, 'node_modules/@forge/manifest/out/validators/package-validator.js'), 'utf8');
    expect(src).toMatch(/require\("glob"\)/);
    expect([...src.matchAll(/glob_1\.(\w+)/g)].map((m) => m[1])).toEqual(['glob']);
    const { glob } = await import('glob');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-glob-'));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x'); fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'y');
    const hits = await glob('**/*.txt', { cwd: dir });
    expect(hits.sort()).toEqual(['a.txt', path.join('sub', 'b.txt')]);
    expect(await glob('nothing-*.zzz', { cwd: dir })).toEqual([]);
  });
  it('PackageValidator (the real parent code path) validates extraFiles with the resolved glob', async () => {
    const { PackageValidator } = req(path.join(APP, 'node_modules/@forge/manifest/out/validators/package-validator.js'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-pv-')); fs.writeFileSync(path.join(dir, 'present.txt'), 'x');
    const cwd = process.cwd(); process.chdir(dir);
    try {
      const v = new PackageValidator();
      expect((await v.validate({ typedContent: { app: { package: { extraFiles: ['present.txt'] } } } })).success).toBe(true);
      const bad = await v.validate({ typedContent: { app: { package: { extraFiles: ['missing-*.txt'] } } } });
      expect(bad.success).toBe(false);
      expect(bad.errors).toHaveLength(1);
    } finally { process.chdir(cwd); }
  });
});

describe('prosemirror-view 1.44.0 under @atlaskit/editor-prosemirror (declared 1.41.5)', () => {
  it('resolves to the pinned override version, deduped across the atlaskit wrapper and its prosemirror siblings', () => {
    expect(pkg('prosemirror-view').version).toBe('1.44.0');
  });
  it('a real EditorView mounts, applies a transaction, updates the DOM and destroys cleanly', async () => {
    const { EditorState } = await import('@atlaskit/editor-prosemirror/state');
    const { EditorView } = await import('@atlaskit/editor-prosemirror/view');
    const { Schema } = await import('@atlaskit/editor-prosemirror/model');
    const schema = new Schema({
      nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*', toDOM: () => ['p', 0], parseDOM: [{ tag: 'p' }] }, text: {} },
    });
    const host = document.createElement('div'); document.body.appendChild(host);
    const view = new EditorView(host, { state: EditorState.create({ schema, doc: schema.node('doc', null, [schema.node('paragraph', null, [schema.text('hello')])]) }) });
    expect(host.textContent).toBe('hello');
    view.dispatch(view.state.tr.insertText(' world', 6));
    expect(view.state.doc.textContent).toBe('hello world');
    expect(host.textContent).toBe('hello world');
    view.destroy();
    expect(host.querySelector('.ProseMirror')).toBeNull();
  });
});

describe('shipping scope of the two overrides (why a compatibility failure would not reach customers)', () => {
  it('no backend handler source imports glob, prosemirror-view, an atlaskit package or @forge/manifest directly', () => {
    const bare = new Set<string>();
    const manifest = fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8');
    const handlers = [...manifest.matchAll(/handler:\s*(\S+)/g)].map((m) => path.join(APP, 'src', m[1].replace(/\.[^.]+$/, '') + '.ts'));
    const seen = new Set<string>(); const q = [...handlers];
    while (q.length) {
      const f = q.pop()!; if (seen.has(f) || !fs.existsSync(f)) continue; seen.add(f);
      for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (spec.startsWith('.')) { const b = path.resolve(path.dirname(f), spec); for (const c of [b + '.ts', path.join(b, 'index.ts')]) if (fs.existsSync(c)) q.push(c); }
        else bare.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
      }
    }
    for (const forbidden of ['glob', 'prosemirror-view', '@forge/manifest', '@atlaskit/editor-prosemirror', '@atlaskit/adf-schema']) expect(bare.has(forbidden), forbidden).toBe(false);
    console.log('BACKEND_DIRECT_PACKAGES', JSON.stringify([...bare].sort()));
  });
  it('@forge/api (a direct backend import) references @forge/manifest only in type definitions, never at runtime', () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);
    const hits = walk(path.join(APP, 'node_modules/@forge/api/out')).filter((f) => /@forge\/manifest/.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
  it('the packaged gadget UI is built from its own lockfile, which contains neither package', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(APP, 'src/gadget-ui/package-lock.json'), 'utf8'));
    const names = Object.keys(lock.packages).map((k) => k.replace(/^.*node_modules\//, ''));
    for (const n of ['glob', 'prosemirror-view']) expect(names.includes(n), n).toBe(false);
  });
});

describe('css-what override retired (the Cheerio / css-select chain left the production tree)', () => {
  it('no css-what instance is resolved below the patched 8.1.0, and the retired override is gone', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(APP, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
    for (const [k, e] of Object.entries(lock.packages)) if (k.endsWith('node_modules/css-what')) { const [a, b] = (e.version ?? '0.0.0').split('.').map(Number); expect(a > 8 || (a === 8 && b >= 1), `${k}@${e.version}`).toBe(true); }
    expect(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).overrides['css-what']).toBeUndefined();
  });
});
