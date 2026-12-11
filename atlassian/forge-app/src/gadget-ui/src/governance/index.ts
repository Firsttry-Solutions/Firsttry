/**
 * Governance administration surface owned by GOVB (R76 final closure): role management, remediation plans, evaluation policy and the governance records reads. One mount point so the gadget adds ONE call.
 * Every panel is render + wiring only; the server re-authorises every call. A failure of one panel never blocks another (each owns its own host).
 */
import { mountRolesPanel } from './rolesPanel';
import { mountRemediationPlanPanel } from './remediationPlanPanel';
import { mountPolicyPanel } from './policyPanel';
import { mountEvidencePanel } from './evidencePanel';
import { mountInventoryPanel } from './inventoryPanel';
import { mountChangesPanel } from '../changesPanel';
import { mountConfigComparisonPanel } from './configComparisonPanel';
import { mountAttestationPanel } from './attestationPanel';
import { mountSnapshotPanel } from './snapshotPanel';
import { mountCampaignDetailPanel } from './campaignDetailPanel';
import { mountAccessCoveragePanel } from './accessCoveragePanel';
import { mountAlertsPanel } from './alertsPanel';
import { mountFirstResultPanel } from './firstResultPanel';
import type { GovInvoke } from './adminCommon';

export type { GovInvoke } from './adminCommon';
export function mountGovernanceAdmin(host: HTMLElement, invoke: GovInvoke, doc: Document = document): void {
  const mk = (id: string): HTMLElement => { const d = doc.createElement('div'); d.id = id; host.appendChild(d); return d; };
  const mounts: Array<[string, (h: HTMLElement, i: GovInvoke, d: Document) => unknown]> = [
    ['ft-alerts-mount', mountAlertsPanel], ['ft-changes-mount', (h, i) => mountChangesPanel(h, i)], ['ft-config-comparison-mount', (h, i) => mountConfigComparisonPanel(h, i)], ['ft-attestation-mount', (h, i) => mountAttestationPanel(h, i)], ['ft-snapshots-mount', (h, i) => mountSnapshotPanel(h, i)], ['ft-campaign-detail-mount', (h, i) => mountCampaignDetailPanel(h, i)], ['ft-access-coverage-mount', (h, i) => mountAccessCoveragePanel(h, i)], ['ft-roles-mount', mountRolesPanel], ['ft-remediation-plans-mount', mountRemediationPlanPanel], ['ft-eval-policy-mount', mountPolicyPanel], ['ft-governance-records-mount', mountEvidencePanel], ['ft-inventory-compare-mount', (h, i) => mountInventoryPanel(h, i)],
    ['ft-first-result-mount', (h, i) => mountFirstResultPanel(h, i)],
    ['ft-changes-mount', (h, i) => mountChangesPanel(h, i)], ['ft-config-comparison-mount', (h, i) => mountConfigComparisonPanel(h, i)], ['ft-attestation-mount', (h, i) => mountAttestationPanel(h, i)], ['ft-snapshots-mount', (h, i) => mountSnapshotPanel(h, i)], ['ft-campaign-detail-mount', (h, i) => mountCampaignDetailPanel(h, i)], ['ft-access-coverage-mount', (h, i) => mountAccessCoveragePanel(h, i)], ['ft-roles-mount', mountRolesPanel], ['ft-remediation-plans-mount', mountRemediationPlanPanel], ['ft-eval-policy-mount', mountPolicyPanel], ['ft-governance-records-mount', mountEvidencePanel], ['ft-inventory-compare-mount', (h, i) => mountInventoryPanel(h, i)],
  ];
  for (const [id, fn] of mounts) { try { fn(mk(id), invoke, doc); } catch { const h = doc.getElementById(id); if (h) { const p = doc.createElement('p'); p.setAttribute('role', 'alert'); p.setAttribute('data-ft-state', 'ERROR'); p.textContent = 'Error: this section could not be shown. Reload the page.'; h.replaceChildren(p); } } }
}
