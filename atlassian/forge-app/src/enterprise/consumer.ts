/**
 * Queue-consumer entry for the collection wake events. Invoked by the platform as `handler(event, context)`. The event is a WAKE-UP (job id, sequence, lineage): the durable job record
 * decides everything. A quota wait is persisted and the invocation returns normally; it is never expressed as a retry. No administrator authority exists here.
 */
import '../infra/storageWriteGuard.install';   // R77: persistent-write guard
import { buildCollectionRuntime, handleWakeDelivery, type CollectionPorts } from '../infra/enterprise/collectionRuntime';
import { createConsumerHandler, type InvocationErrorFactory } from '../infra/enterprise/queue';

export function createConsumerEntry(portsFor: (context: unknown) => CollectionPorts | Promise<CollectionPorts>, invocationError?: InvocationErrorFactory) {
  return async (event: Parameters<ReturnType<typeof createConsumerHandler>>[0], context: unknown) => {
    const rt = buildCollectionRuntime(await portsFor(context), { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' });
    return createConsumerHandler({ handle: (e) => handleWakeDelivery(rt, e), invocationError })(event, context);
  };
}

/** R76f: the consumer attaches the licence evidence exactly like the pump (same composition, same build switch). Its context may carry no licence (UNVERIFIED): the durable original authorisation decides (collectionRuntime.handleWakeDelivery). */
export const composeConsumerPorts = async (context: unknown): Promise<CollectionPorts> => {
  await (require('../infra/enterprise/evidenceRetentionForge') as typeof import('../infra/enterprise/evidenceRetentionForge')).primeEvidenceRetention();   // R77: enforced raw-evidence retention for this invocation
  const { forgeCollectionPorts } = require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge');
  const { withLicenceFallback } = require('../infra/enterprise/licenceComposition') as typeof import('../infra/enterprise/licenceComposition');
  const { LICENCE_FALLBACK_BUILD } = require('../infra/enterprise/licenceBuildConfig') as typeof import('../infra/enterprise/licenceBuildConfig');
  return withLicenceFallback(forgeCollectionPorts(context), context, LICENCE_FALLBACK_BUILD, () => ({ requestAtlassian: (require('../infra/enterprise/licenceForge') as typeof import('../infra/enterprise/licenceForge')).forgeRequestAtlassian }));
};
export const handler = createConsumerEntry(composeConsumerPorts, { retry: (o) => (require('../infra/enterprise/queueForge') as typeof import('../infra/enterprise/queueForge')).createForgeInvocationErrorFactory().retry(o) });   // lazy: the platform binding loads only when a retry is needed
