/**
 * Scheduled-trigger entry (hourly pump). Invoked by the platform as `handler(event, context)`. It does nothing unless an administrator opted in (default OFF) and the
 * installation is licensed; it makes no Jira call and has no administrator authority. See infra/enterprise/scheduleRuntime.ts for the order of steps.
 */
import { buildCollectionRuntime } from '../infra/enterprise/collectionRuntime';
import { runScheduledPump } from '../infra/enterprise/scheduleRuntime';
import type { CollectionPorts } from '../infra/enterprise/collectionRuntime';

export function createScheduledHandler(portsFor: (context: unknown) => CollectionPorts) {
  return async (_event: unknown, context: unknown) => {
    const rt = buildCollectionRuntime(portsFor(context), { budgetKind: 'PUMP', contextKind: 'SCHEDULED_APP' });
    return runScheduledPump(rt.scheduleDeps());
  };
}

export const handler = createScheduledHandler((context) => (require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge')).forgeCollectionPorts(context));
