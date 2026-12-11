/**
 * Forge transport for the access REMOVAL adapter (R77, VARIANT: NOT part of `src/`). Runs as the INVOKING, APPROVING administrator (`asUser`), never `asApp`. Forwards exactly what jiraAccessRemovalPort.ts allow-listed
 * (GET and DELETE of the two documented shapes); it adds no path of its own and sends no body. Needs the scopes of manifest.write-access-removal.variant.yml (a separate, non-shipped manifest).
 */
import api from '@forge/api';
import type { JiraResponse } from '../write-config-restore/jiraConfigRestorePort';
import type { RemovalTransport } from './jiraAccessRemovalPort';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
export function forgeRemovalTransport(): RemovalTransport {
  return { async request(method, path): Promise<JiraResponse> { return (api as any).asUser().requestJira(assumeTrustedRoute(path), { method, headers: { Accept: 'application/json' } }) as Promise<JiraResponse>; } };
}
