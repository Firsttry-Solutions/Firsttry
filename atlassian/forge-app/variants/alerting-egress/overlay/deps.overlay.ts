/**
 * VARIANT OVERLAY (alerting-egress). Staged by tools/variants/build_variant.mjs as src/infra/enterprise/deps.ts; the shipped module is kept beside it as deps.base.ts and re-exported unchanged.
 * It supplies ONLY the egress delivery adapter to the alerting dependencies. Nothing here exists in the shipped source or bundle. Delivery still needs the flag ENTERPRISE_ALERT_EGRESS=ON
 * (a staging Forge variable), a destination saved by an administrator, and the manifest `permissions.external` of this variant.
 */
import { createForgeEnterpriseDeps as createBase, type ForgePorts } from './deps.base';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';
import { forgeWebhookPort } from '../../../variants/alerting-egress/forgeWebhookPort';

export * from './deps.base';
export function createForgeEnterpriseDeps(forge: ForgePorts): EnterpriseDeps {
  const base = createBase(forge);
  return base.alerting ? { ...base, alerting: { ...base.alerting, delivery: forgeWebhookPort() } } : base;
}
