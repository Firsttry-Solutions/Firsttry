/**
 * HOTFIX r77 (storage keys). The storage keys of the "Refresh now" collection (status/collectSnapshotCore.ts).
 *
 * Forge documents a key format for the Key-Value Store and the Custom Entity Store (the Forge "limits" page for the key-value and custom entity stores, quoted in docs/hotfix/STORAGE_WRITER_INVENTORY_R77.md):
 * keys must match /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/ and be at most 500 characters. A forward slash is not in that set. Production 3.0.0 wrote
 * `t/<hash>/snapshots/...`; those keys are not valid under the documented format. Current keys use `:` as the only separator, under one
 * prefix owned by the delete-all inventory (infra/legacyStorageFamilies.ts, family COLLECTION_SNAPSHOTS).
 *
 * The historical slash keys are NEVER written, listed by prefix or deleted blindly by current code. historicalSlashKeys() only names the five
 * fixed keys that 3.0.0 wrote per tenant hash, so the deletion can try a direct read of each (inside try/catch: the platform may refuse the key)
 * and report a typed non-PROVEN outcome when their absence cannot be established (resolvers/ft_deleteSnapshots_v1.ts).
 */
import { createHash } from 'node:crypto';

export const COLLECTION_KEY_PREFIX = 'ft:collect:v1:';
/** The historical (3.0.0) key space: forward slashes. Read-probe only. */
export const HISTORICAL_SLASH_ROOT = 't/';

/** First 16 hex characters of SHA-256 of the tenant key (the same token 3.0.0 used, so the historical keys can be derived). */
export const tenantHash16 = (tenantKey: string): string => createHash('sha256').update(tenantKey).digest('hex').substring(0, 16);

export const collectionPrefix = (hash16: string): string => `${COLLECTION_KEY_PREFIX}${hash16}`;
export const snapshotRecordKey = (prefix: string, snapshotId: string): string => `${prefix}:snapshots:byId:${snapshotId}`;
export const latestIdKey = (prefix: string): string => `${prefix}:snapshots:latestId`;
export const latestAtUtcKey = (prefix: string): string => `${prefix}:snapshots:latestAtUtc`;
export const lastSuccessUtcKey = (prefix: string): string => `${prefix}:snapshots:lastSuccessUtc`;
export const snapshotCountKey = (prefix: string): string => `${prefix}:snapshots:count`;
export const lastErrorKey = (prefix: string): string => `${prefix}:snapshots:lastError`;

/** The per-tenant fixed keys 3.0.0 wrote under the slash prefix (byId/<id> is derived from latestId by the reader). */
export const HISTORICAL_FIXED_SUFFIXES = ['count', 'latestId', 'latestAtUtc', 'lastSuccessUtc', 'lastError'] as const;
export const historicalFixedKeys = (hash16: string): string[] => HISTORICAL_FIXED_SUFFIXES.map((s) => `${HISTORICAL_SLASH_ROOT}${hash16}/snapshots/${s}`);
export const historicalByIdKey = (hash16: string, snapshotId: string): string => `${HISTORICAL_SLASH_ROOT}${hash16}/snapshots/byId/${snapshotId}`;
export const isHistoricalSlashKey = (key: string): boolean => key.startsWith(HISTORICAL_SLASH_ROOT);
/** snapshot_<7 base-36 characters> (collectSnapshotCore.generateSnapshotId). Anything else is never turned into a key. */
export const SNAPSHOT_ID_RE = /^snap_[0-9a-z]{7}$/;
