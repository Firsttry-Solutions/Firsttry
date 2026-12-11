/** LMR-03: the Forge secret-storage binding of the alert destination (`kvs.setSecret` / `getSecret` / `deleteSecret`). Injected `kvs` (no Forge import here). The value is never logged or returned by this adapter. */
import type { AlertSecretPort } from '../../domain/enterprise/alerting/engine';
export function forgeAlertSecretPort(kvs: { getSecret(k: string): Promise<unknown>; setSecret(k: string, v: unknown): Promise<unknown>; deleteSecret(k: string): Promise<void> }): AlertSecretPort {
  return { get: (k) => kvs.getSecret(k), set: async (k, v) => { await kvs.setSecret(k, v); }, delete: (k) => kvs.deleteSecret(k) };
}
