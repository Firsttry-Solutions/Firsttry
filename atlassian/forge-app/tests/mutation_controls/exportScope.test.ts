/** R76 mutation controls (survivors M133, M134): a delegated exporter without a project reader sees nothing; the pure verifier refuses an issue id in a pack that did not disclose issue ids even when the digest is consistent. */
import { describe, it, expect, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { reconcileHistory as reconcileRaw } from '../../src/domain/enterprise/remediationHistory';
import type { LinkLedger, TaskLink } from '../../src/domain/enterprise/remediationDiscovery';
import { canonicalJson as packCanon, sha256 } from '../../src/export/evidencePack';
import { buildPackV5 } from '../../src/domain/enterprise/reporting/packFormat5';
import { assembleHistoryInput, verifyHistorySection, type ExporterAuthority, type KeyedHash } from '../../src/domain/enterprise/reporting/remediationHistoryExport';
import { createRemediationHistoryReader } from '../../src/infra/enterprise/remediationHistoryReader';
import type { Capability } from '../../src/domain/enterprise/sharedContracts';
import { generateTenant } from '../support/scale/index.mts';
import { packInput, itemId, T_NOW } from '../support/reporting/fixtures.mts';
import { T0 } from '../__mocks__/decisions-fixtures';

const ITEMS: string[] = [];
vi.mock('../../src/infra/enterprise/decisionPorts', async (orig) => ({ ...(await orig<any>()), nextItemIds: async () => ({ ids: [...ITEMS], next: null }) }));

const tenant = generateTenant('small');
const keyed: KeyedHash = { hmacSha256Hex: (m) => createHmac('sha256', 'install-A-secret').update(m).digest('hex') };
const ISSUE = '88877701';
const link = (issueId: string): TaskLink => ({ issueId, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null } as TaskLink);
const ledger = (id: string): LinkLedger => ({ v: 1, reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10002', links: [link(ISSUE)], observations: [], events: [] });
async function seed() {
  const id = itemId(2); const s = new InMemoryGovernanceStore(); ITEMS.length = 0; ITEMS.push(id);
  await reconcileRaw(s, { subjectId: id, reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10002', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } }, ledger(id), T0 + 9000, { attest: { async bind(r: string) { return r.slice(4, 36); } } });
  return s;
}
const reader = (s: InMemoryGovernanceStore) => createRemediationHistoryReader({ governance: s, campaigns: {} as any, nowMs: () => Date.parse(T_NOW) });
const allow = (caps: Capability[], extra: Partial<ExporterAuthority> = {}): ExporterAuthority => ({ authorize: (c) => (caps.includes(c) ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }), ...extra });

describe('delegated exporter scope', () => {
  it('without a project reader a delegated (non-administrator) exporter receives no item and no event, even if every issue is readable', async () => {
    const s = await seed();
    const h = await assembleHistoryInput({ port: reader(s), authority: allow(['EXPORT_EVIDENCE'], { canReadIssue: async () => true }), keyed, runId: 'run_x', delegation: true });
    expect(h.items).toEqual([]);
  });
  it('control: the same exporter WITH a project reader that sees the project does receive the item', async () => {
    const s = await seed();
    const h = await assembleHistoryInput({ port: reader(s), authority: allow(['EXPORT_EVIDENCE'], { canReadIssue: async () => true, projects: { visible: async () => true } }), keyed, runId: 'run_x', delegation: true });
    expect(h.items.length).toBe(1);
  });
});

describe('verifier: undisclosed issue ids (digest kept consistent so only the authority rule can refuse)', () => {
  it('an issueId present while issueIdsDisclosed is false is refused', async () => {
    const s = await seed();
    const h = await assembleHistoryInput({ port: reader(s), authority: allow(['EXPORT_EVIDENCE', 'VIEW_EVIDENCE']), keyed, runId: 'run_x' });
    const pk = packInput(tenant); const r = buildPackV5({ ...pk.input, enterprise: { ...pk.input.enterprise, remediationHistory: h } }, pk.run.reader);
    if (!r.ok) throw new Error(r.errors.join());
    const sec = JSON.parse(r.value.files['enterprise.json'].toString()).remediationHistory;
    expect(sec.authority.issueIdsDisclosed).toBe(false);
    const forged = { ...sec, events: sec.events.map((e: any, i: number) => (i === 0 ? { ...e, issueId: ISSUE } : e)) };
    const { contentSha256: _d, ...rest } = forged; forged.contentSha256 = sha256(packCanon(rest));
    expect(verifyHistorySection(forged)).toContain('HISTORY_ISSUE_ID_NOT_AUTHORISED');
    expect(verifyHistorySection(sec)).toEqual([]);   // control: the genuine section verifies
  });
});
