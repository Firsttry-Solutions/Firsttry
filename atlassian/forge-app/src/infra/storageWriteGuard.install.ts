/** R77: side-effect import placed at the top of every manifest function entry module (gadget-resolver, enterprise/scheduled, enterprise/consumer): wraps the real `@forge/kvs` and `@forge/api` storage clients. */
import { kvs } from '@forge/kvs';
import * as forgeApi from '@forge/api';
import { installStorageWriteGuard } from './storageWriteGuard';

/** A host that does not provide `storage` (an incomplete module double) is skipped, never an import failure. */
const legacyStorage = (): unknown => { try { return (forgeApi as { storage?: unknown }).storage; } catch { return undefined; } };
installStorageWriteGuard([kvs as never, legacyStorage() as never]);
