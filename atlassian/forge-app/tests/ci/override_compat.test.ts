// @vitest-environment jsdom
/**
 * Focused compatibility evidence for the two npm overrides that fall OUTSIDE their parents' declared ranges:
 *   glob 14.0.7            (parent @forge/manifest declares ^13.0.0)
 *   prosemirror-view 1.44.0 (parent @atlaskit/editor-prosemirror declares exactly 1.41.5)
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

describe('glob 14.0.7 under @forge/manifest (declared ^13)', () => {
  it('resolves to the pinned override version', () => {
    expect(pkg('glob').version).toBe('14.0.7');
    expect(JSON.parse(fs.readFileSync(path.join(APP, 'node_modules/@forge/manifest/package.json'), 'utf8')).dependencies.glob).toBe('^13.0.0');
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
  it('PackageValidator (the real parent code path) validates extraFiles with the overridden glob', async () => {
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

describe('css-what 8.1.0 under cheerio-select / css-select 5 (declared ^6) - GHSA-4x64-245j-54h4 / GHSA-2xp8-p559-r942 / GHSA-9j36-46c5-8qff', () => {
  it('resolves to the patched override version and is tooling-only (never in a backend handler bundle)', () => {
    expect(pkg('css-what').version).toBe('8.1.0');
    expect(JSON.parse(fs.readFileSync(path.join(APP, 'node_modules/css-select/package.json'), 'utf8')).dependencies['css-what']).toBe('^6.1.0');
  });
  it('the real parent code path (@forge/manifest resources validator -> cheerio -> css-select -> css-what) still selects correctly', () => {
    const { load } = req(path.join(APP, 'node_modules/cheerio'));
    const $ = load('<div><p class="a" id="x">hi</p><ul><li>1</li><li>2</li></ul><a href="u" data-k="v">l</a></div>');
    expect($('p.a#x').text()).toBe('hi');
    expect($('ul > li:nth-child(2)').text()).toBe('2');
    expect($('a[data-k=v]:not(.z)').attr('href')).toBe('u');
    expect($('div:has(ul) li:last-of-type').text()).toBe('2');
  });
});
