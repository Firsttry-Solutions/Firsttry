/** Storage of actor links (family ACTOR_LINK) over the KvStore: create-only per record id (replay-safe), read, erase one, erase all; TTL = the family TTL. No other attribute is stored. */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { actorLinkKey, KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { validateActorLink, type ActorLink } from '../../domain/enterprise/actorLink';

export interface ActorLinkStore {
  put(link: ActorLink): Promise<'CREATED' | 'EXISTS'>;
  get(recordId: string): Promise<ActorLink | null>;
  erase(recordId: string): Promise<void>;
  /** Erases every link (bounded pages); returns how many were removed. */
  eraseAll(): Promise<number>;
}
export function createActorLinkStore(kv: KvStore): ActorLinkStore {
  return {
    async put(link) {
      const l = validateActorLink(link); if (!l) throw new Error('ACTOR_LINK_INVALID');
      try { await kv.set(actorLinkKey(l.recordId), l, { ttl: ttlFor('ACTOR_LINK'), failIfExists: true }); return 'CREATED'; } catch (e) {
        const cur = await kv.get(actorLinkKey(l.recordId)); if (cur !== undefined) return 'EXISTS'; throw e;
      }
    },
    async get(recordId) { const v = await kv.get(actorLinkKey(recordId)); return v === undefined ? null : validateActorLink(v); },
    erase: (recordId) => kv.delete(actorLinkKey(recordId)),
    async eraseAll() {
      let n = 0, cursor: string | null = null;
      do { const pg = await kv.list(KEY_FAMILIES.ACTOR_LINK.prefix, cursor, 50); for (const k of pg.keys) { await kv.delete(k); n++; } cursor = pg.nextCursor; } while (cursor !== null);
      return n;
    },
  };
}
