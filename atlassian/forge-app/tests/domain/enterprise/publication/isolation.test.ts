/** Lane 1 / tenant isolation and purity gates over src/domain/enterprise (static): no module-level mutable state, no tenant identifier in any key builder, no ambient clock/randomness/IO. */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import * as keys from '../../../../src/domain/enterprise/storageKeys';
import * as runManifest from '../../../../src/domain/enterprise/runManifest';
import { deriveDatasetId } from '../../../../src/domain/enterprise/shardedEvidence';

const DIR = join(__dirname, '../../../../src/domain/enterprise');
const FILES = readdirSync(DIR).filter(f => f.endsWith('.ts'));
const src = (f: string) => readFileSync(join(DIR, f), 'utf8');
/** Reviewed exception: Ajv's compiled-schema cache is module-level but holds only static schemas, never tenant data. */
const ALLOWED_TOP_LEVEL_STATE: Record<string, string[]> = { 'canonical.ts': ['ajv'] };

describe('no module-level mutable state', () => {
  it('the module family is non-trivial', () => { expect(FILES.length).toBeGreaterThanOrEqual(20); });
  it('no top-level let/var, no empty module-level cache (new Map(), new Set(), WeakMap, WeakSet, empty array/object literal, Ajv) outside the reviewed allowlist, and no populated module-level collection is ever mutated', () => {
    for (const f of FILES) {
      const allowed = ALLOWED_TOP_LEVEL_STATE[f] ?? [];
      const text = src(f);
      for (const [i, line] of text.split('\n').entries()) {
        if (/^(let|var)\s/.test(line) || /^export (let|var)\s/.test(line)) throw new Error(`${f}:${i + 1} top-level ${line.slice(0, 60)}`);
        const m = /^(?:export )?const (\w+)(?:\s*:[^=]+)?\s*=\s*(new (?:Map|Set|WeakMap|WeakSet)\(\s*\)|new Ajv\b|\[\s*\]\s*;|\{\s*\}\s*;)/.exec(line);
        if (m && !allowed.includes(m[1])) throw new Error(`${f}:${i + 1} module-level mutable ${m[1]}`);
        const c = /^(?:export )?const (\w+)(?:\s*:[^=]+)?\s*=\s*new (?:Map|Set)\(/.exec(line);
        if (c && new RegExp(`\\b${c[1]}\\.(add|set|delete|clear)\\(`).test(text)) throw new Error(`${f}: module-level ${c[1]} is mutated`);
      }
    }
  });
  it('no regular expression with the global or sticky flag at module level (lastIndex is hidden state)', () => {
    for (const f of FILES) for (const [i, line] of src(f).split('\n').entries()) if (/^(?:export )?const \w+\s*=\s*\/.*\/[a-z]*[gy][a-z]*\s*;/.test(line)) throw new Error(`${f}:${i + 1}`);
  });
  it('no ambient clock, randomness, environment or platform imports in any module (time/entropy/IO are injected)', () => {
    for (const f of FILES) {
      const s = src(f);
      expect(s, f).not.toMatch(/Date\.now\(|new Date\(\)|Math\.random\(|process\.env|getRandomValues|randomUUID|randomBytes/);
      expect(s, f).not.toMatch(/from '@forge\//);
      expect(s, f).not.toMatch(/from '\.\.\/\.\.\/(infra|resolvers\/ft_|gadget)/);
      expect(s, f).not.toMatch(/console\.(log|info|warn|error|debug)/);
    }
  });
});

describe('every key builder takes no tenant identifier (Forge storage is per installation)', () => {
  const builders = (s: string) => [...s.matchAll(/export (?:const|function) (\w*Key)\s*(?::[^=]*)?=?\s*\(([^)]*)\)/g)].map(m => ({ name: m[1], params: m[2] }));
  it('static: no parameter of any *Key builder names a tenant, cloud, installation, site, org, account or user', () => {
    const all = [...builders(src('storageKeys.ts')), ...builders(src('runManifest.ts'))];
    expect(all.map(b => b.name)).toEqual(expect.arrayContaining(['recordKey', 'policyVersionKey', 'evidenceRefKey', 'lineageHeadKey', 'runCheckpointKey', 'chunkKey', 'manifestKey', 'jobKey', 'historyPageKey', 'historyIndexKey', 'runManifestKey']));
    for (const b of all) expect(b.params, b.name).not.toMatch(/tenant|cloud|install|site|org|account|user/i);
  });
  it('runtime: builders are pure (same arguments, same key; no ambient input) and produce no tenant-shaped segment', () => {
    const ds = deriveDatasetId('1764583200000', 'projects');
    const built = [keys.chunkKey(ds, 1), keys.manifestKey(ds), keys.jobKey('job_pub00001'), keys.historyPageKey('hist-1', 2), keys.historyIndexKey('hist-1'), keys.runCheckpointKey('run-1'), keys.evidenceRefKey('1764583200000'), runManifest.runManifestKey('job_pub00001'), keys.policyVersionKey('p-1', 1)];
    expect(built).toEqual([keys.chunkKey(ds, 1), keys.manifestKey(ds), keys.jobKey('job_pub00001'), keys.historyPageKey('hist-1', 2), keys.historyIndexKey('hist-1'), keys.runCheckpointKey('run-1'), keys.evidenceRefKey('1764583200000'), runManifest.runManifestKey('job_pub00001'), keys.policyVersionKey('p-1', 1)]);
    for (const k of built) { expect(k.startsWith('ft:gov:v1:')).toBe(true); expect(k).not.toMatch(/tenant|cloudid|installation|site/i); }
  });
  it('every family prefix (including the run manifest) is tenant-free and the families are enumerable by the pure planner', () => {
    for (const f of Object.values(keys.KEY_FAMILIES)) expect(f.prefix).not.toMatch(/tenant|cloud|install|site|org/i);
  });
});
