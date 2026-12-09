/**
 * R77: side-effect import placed at the top of every manifest function entry module (gadget-resolver, enterprise/scheduled, enterprise/consumer): wraps the real `@forge/kvs` client.
 * The legacy `@forge/api` storage client is not wrapped here: tests/migration/no_legacy_storage_in_shipped_graph.test.ts proves the shipped import graph does not use it.
 */
import { kvs } from '@forge/kvs';
import { installStorageWriteGuard } from './storageWriteGuard';

installStorageWriteGuard([kvs as never]);
