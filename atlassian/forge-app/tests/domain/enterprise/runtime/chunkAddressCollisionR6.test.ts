/**
 * the content address of a chunk is 32 bits and 00000000 marks legacy chunks. A body whose address is the marker, or whose address is held by a DIFFERENT body, gets
 * another address (a `salt` field) and is stored whole; nothing stored is ever overwritten, a retry lands on the same key, and the stored bodies still read back through the normal reader.
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../../src/domain/enterprise/canonical', async (orig) => {
  const m: any = await orig();
  return { ...m, sha256Hex: (t: string) => {
    const h: string = m.sha256Hex(t);
    if (typeof t === 'string' && t.includes('FORCE_MARKER') && !t.includes('"salt"')) return '00000000' + h.slice(8);
    if (typeof t === 'string' && t.includes('FORCE_COLLIDE') && !t.includes('"salt"')) return 'abcdef01' + h.slice(8);
    return h;
  } };
});
import { CollectionExecutor } from '../../../../src/infra/enterprise/collectionExecutor';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';

function exec() {
  const store = new Map<string, unknown>();
  const kv: any = {
    get: async (k: string) => store.get(k), list: async () => ({ keys: [], nextCursor: null }), delete: async (k: string) => { store.delete(k); },
    set: async (k: string, v: unknown, o?: { failIfExists?: boolean }) => { if (o?.failIfExists && store.has(k)) { const e: any = new Error('key already exists'); e.code = 'KEY_ALREADY_EXISTS'; throw e; } store.set(k, JSON.parse(JSON.stringify(v))); },
  };
  const e: any = new CollectionExecutor({ kv, store: {} as never, clock: { nowMs: () => 0 }, chain: {} as never, jira: {} as never } as never);
  return { e, store };
}
const text = (e: any, items: unknown[]) => e.chunkText('ds_' + 'a'.repeat(32), 0, items);

describe('collision-safe chunk addressing', () => {
  it('a body whose address would be the legacy marker is stored under another address (never 00000000)', async () => {
    const { e, store } = exec(); const t = text(e, ['FORCE_MARKER']);
    const sha8 = await e.writeChunk('ds_' + 'a'.repeat(32), 0, t);
    expect(sha8).not.toBe('00000000');
    const stored = store.get(chunkKeyAddr('ds_' + 'a'.repeat(32), 0, sha8)) as any;
    expect(stored.items).toEqual(['FORCE_MARKER']); expect(stored.salt).toBeGreaterThan(0);
  });
  it('two different bodies with the same address and index: both stored, each under its own key, the first one untouched; a retry of either lands on its own key', async () => {
    const { e, store } = exec(); const ds = 'ds_' + 'a'.repeat(32);
    const t1 = text(e, ['FORCE_COLLIDE one']), t2 = text(e, ['FORCE_COLLIDE two']);
    const a = await e.writeChunk(ds, 0, t1); const b = await e.writeChunk(ds, 0, t2);
    expect(a).toBe('abcdef01'); expect(b).not.toBe(a);
    expect(canonicalJson(store.get(chunkKeyAddr(ds, 0, a)) as never)).toBe(t1);   // never overwritten
    expect((store.get(chunkKeyAddr(ds, 0, b)) as any).items).toEqual(['FORCE_COLLIDE two']);
    expect(await e.writeChunk(ds, 0, t1)).toBe(a); expect(await e.writeChunk(ds, 0, t2)).toBe(b);   // retries are idempotent
    expect(store.size).toBe(2);
  });
  it('when every candidate address is taken it fails closed (integrity error), it never overwrites', async () => {
    const { e, store } = exec(); const ds = 'ds_' + 'a'.repeat(32);
    const t = text(e, ['FORCE_COLLIDE x']);
    const seen = new Set<string>();
    // occupy the address of every salt with a different body
    for (let s = 0; s < 16; s++) { const body = s === 0 ? t : canonicalJson({ ...JSON.parse(t), salt: s } as never); const k = chunkKeyAddr(ds, 0, s === 0 ? 'abcdef01' : (await (async () => { const { sha256Hex } = await import('../../../../src/domain/enterprise/canonical'); return sha256Hex(body).slice(0, 8); })())); seen.add(k); store.set(k, { other: s }); }
    await expect(e.writeChunk(ds, 0, t)).rejects.toThrow(/no free content address/);
    for (const k of seen) expect((store.get(k) as any).other).toBeDefined();
  });
});
