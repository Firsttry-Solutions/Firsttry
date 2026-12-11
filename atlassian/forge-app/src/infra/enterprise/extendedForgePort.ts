/**
 * Forge adapter of the extended read port (R77): READ-ONLY GETs as the INVOKING ADMINISTRATOR (`api.asUser()`), like collectionForgeAdmin.ts. Imported lazily by
 * resolvers/enterprise/modules/extendedDatasets.ts after the central authorisation decision; NEVER reachable from the scheduled handler or the queue consumer. Only the endpoints of the
 * extended plan are allowed (an allowlist of paths); no body, no method other than GET, so no write is expressible. The scopes it needs exist only in the variant manifest.
 */
import api from '@forge/api';
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import { EXTENDED_DATASET_PLAN } from '../../domain/enterprise/inventory/extendedDatasets';
import { SNAPSHOT_SOURCE_PATH_PATTERNS } from './snapshotJiraSource';
import { LIVE_FIELDS_PATH_PATTERNS } from './liveFieldsSource';

const { assumeTrustedRoute } = require('@forge/api') as { assumeTrustedRoute: (r: string) => unknown };
const ALLOWED = EXTENDED_DATASET_PLAN.map((p) => p.endpoint.split('?')[0].replace('{x}', '[A-Za-z0-9_.:-]{1,100}')).concat(['/rest/api/3/auditing/record'], SNAPSHOT_SOURCE_PATH_PATTERNS, LIVE_FIELDS_PATH_PATTERNS);   // + the snapshot source's bounded reads (permission schemes, project search, project roles): GET only
const ALLOWED_RE = ALLOWED.map((a) => new RegExp(`^${a.replace(/[.]/g, '\\.')}(\\?[A-Za-z0-9=&_.%:+-]{0,300})?$`));
export const pathAllowed = (path: string): boolean => typeof path === 'string' && path.length < 400 && ALLOWED_RE.some((re) => re.test(path));

export function forgeExtendedReadPort(): { get(path: string): Promise<HttpResponseLike> } {
  return {
    get: async (path: string) => {
      if (!pathAllowed(path)) throw new Error('EXTENDED_PATH_NOT_ALLOWED');
      return (api as any).asUser().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } });
    },
  };
}
