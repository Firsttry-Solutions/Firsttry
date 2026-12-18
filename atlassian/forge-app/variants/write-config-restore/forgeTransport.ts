/**
 * Forge transport for the C9 restore adapter (R77, VARIANT: NOT part of `src/`, not built, not imported by any resolver). Runs as the INVOKING, APPROVING administrator (`asUser`), never `asApp`.
 * It forwards exactly what `jiraConfigRestorePort.ts` already allow-listed; it adds no path of its own. Needs the scopes of `manifest.write-config-restore.variant.yml` (a separate, non-shipped manifest).
 */
import api from '@forge/api';
import type { JiraResponse, JiraTransport } from './jiraConfigRestorePort';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
export function forgeAsUserTransport(): JiraTransport {
  return {
    async request(method, path, body): Promise<JiraResponse> {
      const init = method === 'GET' ? { headers: { Accept: 'application/json' } } : { method: 'POST', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
      return (api as any).asUser().requestJira(assumeTrustedRoute(path), init) as Promise<JiraResponse>;
    },
  };
}
