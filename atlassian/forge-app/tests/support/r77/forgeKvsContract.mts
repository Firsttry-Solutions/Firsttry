/**
 * Forge KVS contract as the test fakes of the snapshot lineage must enforce it (documented limits, developer.atlassian.com/platform/forge/runtime-reference/storage-api and limits-kvs-ce, fetched 2026-12-11):
 * key at most 500 characters, pattern /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/ (so NO slash and no non-ASCII), value at most 240 KiB serialised. Evidence class LOCAL_PROVEN: a fake that refuses what the documented contract refuses is
 * NOT a hosted Forge guarantee (hosted behaviour UNVERIFIED). Same rule as tests/support/scale/fakeKvs.mts (the scale harness fake), shared here so the small per-suite fakes cannot silently accept a key or value the platform would refuse.
 */
export const FORGE_KEY_MAX_CHARS = 500;
export const FORGE_VALUE_MAX_BYTES = 240 * 1024;
export const FORGE_KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s#-]+$/;
export class ForgeContractError extends Error { constructor(readonly code: 'INVALID_KEY' | 'VALUE_TOO_LARGE' | 'INVALID_VALUE', message: string) { super(message); this.name = 'ForgeContractError'; } }
export function assertForgeKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key.length === 0 || key.length > FORGE_KEY_MAX_CHARS || !FORGE_KEY_RE.test(key)) throw new ForgeContractError('INVALID_KEY', `Invalid key (length ${typeof key === 'string' ? key.length : 'n/a'})`);
}
export function assertForgeValue(value: unknown): number {
  const json = JSON.stringify(value);
  if (json === undefined) throw new ForgeContractError('INVALID_VALUE', 'value is not serialisable');
  const bytes = Buffer.byteLength(json, 'utf8');
  if (bytes > FORGE_VALUE_MAX_BYTES) throw new ForgeContractError('VALUE_TOO_LARGE', `value of ${bytes} bytes exceeds ${FORGE_VALUE_MAX_BYTES}`);
  return bytes;
}
/** list() prefixes obey the key alphabet too (a prefix with a slash can never match a key the platform let in). */
export function assertForgePrefix(prefix: unknown): asserts prefix is string {
  if (typeof prefix !== 'string' || prefix.length > FORGE_KEY_MAX_CHARS || (prefix.length > 0 && !/^[a-zA-Z0-9:._\s#-]+$/.test(prefix))) throw new ForgeContractError('INVALID_KEY', 'Invalid prefix');
}
