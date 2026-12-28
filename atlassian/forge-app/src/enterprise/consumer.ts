/**
 * Queue-consumer entry for the collection wake events. Invoked by the platform as `handler(event, context)`. The event is a WAKE-UP (job id, sequence, lineage): the durable job record
 * decides everything. A quota wait is persisted and the invocation returns normally; it is never expressed as a retry. No administrator authority exists here.
 */
import '../infra/storageWriteGuard.install';   // R77: persistent-write guard
import { buildCollectionRuntime, handleWakeDelivery, type CollectionPorts } from '../infra/enterprise/collectionRuntime';
import { COLLECTION_POLICY } from '../domain/enterprise/collection/policy';
import { createConsumerHandler, deliveryRefused, type InvocationErrorFactory } from '../infra/enterprise/queue';

export function createConsumerEntry(portsFor: (context: unknown) => CollectionPorts | Promise<CollectionPorts>, invocationError?: InvocationErrorFactory) {
  return async (event: Parameters<ReturnType<typeof createConsumerHandler>>[0], context: unknown) => {
    const rt = buildCollectionRuntime(await portsFor(context), { budgetKind: 'QUEUE_CONSUMER', contextKind: 'SCHEDULED_APP' });
    return createConsumerHandler({ handle: (e) => handleWakeDelivery(rt, e), invocationError, deliveryLimit: COLLECTION_POLICY.maxJobAttempts, report: (line) => console.warn(line) })(event, context);
  };
}

/** R76f: the consumer attaches the licence evidence exactly like the pump (same composition, same build switch). Its context may carry no licence (UNVERIFIED): the durable original authorisation decides (collectionRuntime.handleWakeDelivery). */
export const composeConsumerPorts = async (context: unknown): Promise<CollectionPorts> => {
  const { forgeCollectionPorts } = require('../infra/enterprise/collectionForge') as typeof import('../infra/enterprise/collectionForge');
  const { withLicenceFallback } = require('../infra/enterprise/licenceComposition') as typeof import('../infra/enterprise/licenceComposition');
  const { LICENCE_FALLBACK_BUILD } = require('../infra/enterprise/licenceBuildConfig') as typeof import('../infra/enterprise/licenceBuildConfig');
  return withLicenceFallback(forgeCollectionPorts(context), context, LICENCE_FALLBACK_BUILD, () => { const lf = require('../infra/enterprise/licenceForge') as typeof import('../infra/enterprise/licenceForge'); return { requestAtlassian: lf.forgeRequestAtlassian, appContext: lf.forgeAppContextView }; });   // lazy: only a licensing-enabled build reaches it
};
const consumerEntry = createConsumerEntry(composeConsumerPorts, { retry: (o) => (require('../infra/enterprise/queueForge') as typeof import('../infra/enterprise/queueForge')).createForgeInvocationErrorFactory().retry(o) });   // lazy: the platform binding loads only when a retry is needed
/** R77: the customer's raw-evidence retention is enforced for this whole invocation (default 90 when unset or unreadable). */
/** The delivery limit is checked FIRST, from the event alone: before the retention setting, any port or any storage read (a hanging store must not be able to keep a message alive). */
export const handler: typeof consumerEntry = ((...args: Parameters<typeof consumerEntry>) => {
  if (deliveryRefused(args[0] as never, COLLECTION_POLICY.maxJobAttempts, (line) => console.warn(line))) return Promise.resolve(undefined);
  return (require('../infra/enterprise/evidenceRetentionForge') as typeof import('../infra/enterprise/evidenceRetentionForge')).withEnforcedEvidenceRetention(() => Promise.resolve(consumerEntry(...args)));
}) as typeof consumerEntry;
