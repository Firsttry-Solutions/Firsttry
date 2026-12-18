// Shared, pure lockfile reading for the procurement artifacts (SBOM, licence inventory). Offline, deterministic: only the bytes of a package-lock.json (lockfileVersion 2/3) are read.
import { createHash } from 'node:crypto';

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');
export const nameOf = (path) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
export const purlOf = (name, version) => `pkg:npm/${name.startsWith('@') ? `%40${name.slice(1)}` : name}@${version}`;
/** integrity `sha512-<base64>` (or sha1/sha256/sha384) -> { alg, hex }; anything else -> null (reported, never guessed). */
export function hashOf(integrity) {
  const m = /^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(integrity ?? ''); if (!m) return null;
  return { alg: { sha1: 'SHA-1', sha256: 'SHA-256', sha384: 'SHA-384', sha512: 'SHA-512' }[m[1]], hex: Buffer.from(m[2], 'base64').toString('hex') };
}
export function parseLock(text) {
  const lock = JSON.parse(text); if (!lock.packages || ![2, 3].includes(lock.lockfileVersion)) throw new Error('LOCKFILE_UNSUPPORTED');
  const entries = Object.entries(lock.packages).filter(([k]) => k !== '').map(([path, v]) => ({ path, name: v.name ?? nameOf(path), version: v.version ?? null, dev: v.dev === true, devOptional: v.devOptional === true, optional: v.optional === true, peer: v.peer === true,
    license: typeof v.license === 'string' ? v.license : null, integrity: v.integrity ?? null, resolved: v.resolved ?? null, dependencies: v.dependencies ?? {}, optionalDependencies: v.optionalDependencies ?? {}, peerDependencies: v.peerDependencies ?? {} }));
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { name: lock.name ?? null, version: lock.version ?? null, lockfileVersion: lock.lockfileVersion, root: lock.packages[''] ?? {}, entries };
}
/** npm's own definition of the runtime set is `dev !== true`; it is cross-checked against the dependency closure of the root dependencies (incl. optional and peer edges). */
export function runtimeEntries(parsed) { return parsed.entries.filter((e) => !e.dev); }
export function closureOfRoot(parsed) {
  const byPath = new Map(parsed.entries.map((e) => [e.path, e]));
  const find = (from, name) => { let base = from; for (;;) { const k = `${base ? `${base}/` : ''}node_modules/${name}`; if (byPath.has(k)) return k; if (!base) return null; const i = base.lastIndexOf('/node_modules/'); base = i < 0 ? '' : base.slice(0, i); } };
  const seen = new Set(); const stack = [{ path: '', deps: { ...(parsed.root.dependencies ?? {}), ...(parsed.root.optionalDependencies ?? {}), ...(parsed.root.peerDependencies ?? {}) } }];
  while (stack.length) { const f = stack.pop(); for (const n of Object.keys(f.deps)) { const r = find(f.path, n); if (r && !seen.has(r)) { seen.add(r); const e = byPath.get(r); stack.push({ path: r, deps: { ...e.dependencies, ...e.optionalDependencies, ...e.peerDependencies } }); } } }
  return seen;
}
export const resolveDep = (entries, fromPath, name) => { const set = new Set(entries.map((e) => e.path)); let base = fromPath; for (;;) { const k = `${base ? `${base}/` : ''}node_modules/${name}`; if (set.has(k)) return k; if (!base) return null; const i = base.lastIndexOf('/node_modules/'); base = i < 0 ? '' : base.slice(0, i); } };
