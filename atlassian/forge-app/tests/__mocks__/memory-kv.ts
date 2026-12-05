/** In-memory key/value double for the sharded-evidence write-sequence tests. Not the Forge KVS: strings in, strings out, prefix listing, delete. */
export class MemoryKv {
  private m = new Map<string, string>();
  set(key: string, value: string): void { this.m.set(key, value); }
  get(key: string): string | null { return this.m.has(key) ? (this.m.get(key) as string) : null; }
  delete(key: string): void { this.m.delete(key); }
  keys(): string[] { return [...this.m.keys()].sort(); }
  listByPrefix(prefix: string): string[] { return this.keys().filter(k => k.startsWith(prefix)); }
  get size(): number { return this.m.size; }
}
