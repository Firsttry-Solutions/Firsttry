/**
 * Queue-consumer entry for the collection wake events. Invoked by the platform as `handler(event, context)`. The event is a WAKE-UP (job id, sequence, lineage): the durable job record
 * decides everything. A quota wait is persisted and the invocation returns normally; it is never expressed as a retry. No administrator authority exists here.
 */
import { buildCollectionRuntime, handleWakeDelivery, type CollectionPorts } from '../infra/enterprise/collectionRuntime';
import { createConsumerHandler, type InvocationErrorFactory } from '../infra/enterprise/queue';

export function createConsumerEntry(portsFor: (context: unknown) => CollectionPorts, invocationError?: InvocationErrorFactory) {
  return async (event: Parameters<ReturnType<typeof createConsumerHandler>>[0], context: unknown) => {
    const rt = buildCollectionRuntime(portsFor(context), { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' });
    return createConsumerHandler({ handle: (e) => handleWakeDelivery(rt, e), invocationError })(event, context);
  };
}

export const handler = createConsumerEntry((context) => (require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge')).forgeCollectionPorts(context), { retry: (o) => (require('../infra/enterprise/queueForge') as typeof import('../infra/enterprise/queueForge')).createForgeInvocationErrorFactory().retry(o) });   // lazy: the platform binding loads only when a retry is needed
