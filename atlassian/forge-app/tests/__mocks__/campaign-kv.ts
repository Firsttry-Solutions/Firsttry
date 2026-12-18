/** Campaign storage double over the shared MemoryKv: create-only write, compare-and-set, prefix listing, and fault hooks. Not the Forge KVS. */
import { MemoryKv } from './memory-kv';
import type { CampaignKv } from '../../src/domain/enterprise/campaigns/service';

export class CampaignKvDouble implements CampaignKv {
  readonly kv = new MemoryKv();
  /** Called before every CAS; may throw to simulate a crash between the create-only write and the head move. */
  beforeCas: ((key: string, expected: string | null) => void | Promise<void>) | null = null;
  /** Called before every create-only write. */
  beforeCreate: ((key: string) => void | Promise<void>) | null = null;
  readonly log: string[] = [];
  async get(key: string): Promise<string | null> { return this.kv.get(key); }
  async createIfAbsent(key: string, value: string): Promise<boolean> {
    if (this.beforeCreate) await this.beforeCreate(key);
    if (this.kv.get(key) !== null) return false;
    this.kv.set(key, value); this.log.push(`C ${key}`); return true;
  }
  async compareAndSet(key: string, expected: string | null, next: string): Promise<boolean> {
    if (this.beforeCas) await this.beforeCas(key, expected);
    if (this.kv.get(key) !== expected) return false;
    this.kv.set(key, next); this.log.push(`S ${key}`); return true;
  }
  async listKeys(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; next: string | null }> {
    const all = this.kv.listByPrefix(prefix).filter(k => cursor === null || k > cursor);
    const keys = all.slice(0, limit);
    return { keys, next: all.length > limit ? keys[keys.length - 1] : null };
  }
  /** Test-only raw tamper: overwrite a stored value bypassing every protocol. */
  tamper(key: string, value: string): void { this.kv.set(key, value); }
}
