/**
 * Governance workflows of the administrator gadget (R76f): campaigns, item decisions / approvals / exceptions, the exception register and independent verification. Wiring only: one shared bus
 * connects "Review this item" / "Manage" to the item workspace and tells the other sections to reload after a write. Every call goes through the injected invoke (the gadget's safeInvoke) and is
 * re-authorised by the server; no permission, state-transition or validity logic lives in these files.
 */
import { el, type GovBus, type GovInvoke } from './common';
import { mountCampaigns } from './campaignsView';
import { mountItemWorkspace } from './decisionsView';
import { mountExceptionRegister } from './exceptionsView';
import { mountVerification } from './verificationView';

export function mountGovernanceWorkflows(host: HTMLElement, invoke: GovInvoke): void {
  const mk = (id: string): HTMLElement => { const d = el('div', { id }); host.appendChild(d); return d; };
  const cHost = mk('ft-gov-campaigns-mount'), wHost = mk('ft-gov-workspace-mount'), xHost = mk('ft-gov-exceptions-mount'), vHost = mk('ft-gov-verification-mount');
  let ws: { open(id: string): void } | null = null; let reg: { reload(): void } | null = null; let ver: { reload(): void } | null = null;
  const bus: GovBus = {
    select: (s) => { if (ws) { ws.open(String(s.item && s.item.itemId)); wHost.scrollIntoView?.(); } },
    changed: () => { if (reg) reg.reload(); if (ver) ver.reload(); },
  };
  mountCampaigns(cHost, invoke, bus);
  ws = mountItemWorkspace(wHost, invoke, bus);
  reg = mountExceptionRegister(xHost, invoke, (id) => { if (ws) ws.open(id); });
  ver = mountVerification(vHost, invoke);
}
