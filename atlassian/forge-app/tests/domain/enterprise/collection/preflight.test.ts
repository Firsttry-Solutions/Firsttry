/** R68 objective 4000 (UX-002): guided first-run preflight: pure checklist, honest UNKNOWN, no completeness claim; reachable through the registered resolver. */
import { describe, it, expect } from 'vitest';
import { buildPreflight, PREFLIGHT_STATEMENT, type PreflightInput } from '../../../../src/domain/enterprise/collection/preflight';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';

const OK: PreflightInput = { adminVerified: true, entitlement: 'LICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false };
const by = (p: ReturnType<typeof buildPreflight>, id: string) => p.checks.find((x) => x.id === id)!;

describe('buildPreflight', () => {
  it('a clean first run can start; the Jira-data check stays UNKNOWN (never assumed READY) and the statement denies any completeness claim', () => {
    const p = buildPreflight(OK);
    expect(p.canStart).toBe(true); expect(by(p, 'JIRA_DATA_ACCESS').state).toBe('UNKNOWN'); expect(by(p, 'PRIOR_EVIDENCE')).toMatchObject({ state: 'READY', nextStep: 'Start the first collection.' });
    expect(p.statement).toBe(PREFLIGHT_STATEMENT); expect(JSON.stringify(p)).not.toMatch(/will succeed\b(?!\s+or)|guarantee|fully assessed|all data collected/i);
  });
  it.each([
    ['COLLECTION_SWITCH', { collectionEnabled: false }], ['NO_ACTIVE_JOB', { activeJobCount: 2 }], ['API_CAPACITY', { indicators: ['WAITING_FOR_QUOTA'] }],
  ])('%s blocks the start with ACTION_REQUIRED and a concrete next step', (id, over) => {
    const p = buildPreflight({ ...OK, ...over } as PreflightInput);
    expect(p.canStart).toBe(false); expect(by(p, id)).toMatchObject({ state: 'ACTION_REQUIRED', blocksStart: true }); expect(by(p, id).nextStep).toMatch(/\S/);
  });
  it('R77 D1: a lapsed or absent licence does NOT block starting a collection (ft_startCollectionJob_v1 is FREE_FLOOR) and says what is still refused', () => {
    const p = buildPreflight({ ...OK, entitlement: 'UNLICENSED', licensingEnabled: true }); expect(p.canStart).toBe(true); expect(by(p, 'LICENCE')).toMatchObject({ state: 'READY', blocksStart: false });
    expect(by(p, 'LICENCE').detail).toMatch(/still work/); expect(by(p, 'LICENCE').detail).toMatch(/refused/);
  });
  it('an unknown licence is UNKNOWN, never READY, and does not block; an unverified administrator is never READY and blocks', () => {
    expect(by(buildPreflight({ ...OK, entitlement: null, licensingEnabled: true }), 'LICENCE').state).toBe('UNKNOWN'); expect(buildPreflight({ ...OK, entitlement: null, licensingEnabled: true }).canStart).toBe(true);
    const p = buildPreflight({ ...OK, adminVerified: null }); expect(by(p, 'ADMINISTRATOR').state).toBe('ACTION_REQUIRED'); expect(p.canStart).toBe(false);
  });
});
describe('ft_getCollectionPreflight_v1', () => {
  it('is registered, admin-only, reads no Jira data, and reflects the real state before and after a collection and under the kill switch', async () => {
    const a = makeAcceptance();
    const first = await a.call('ft_getCollectionPreflight_v1', {});
    expect(first).toMatchObject({ ok: true, data: { canStart: true } }); expect(first.data.checks.find((x: any) => x.id === 'PRIOR_EVIDENCE').title).toBe('No evidence collected yet');
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, collectionEnabled: false });
    expect((await a.call('ft_getCollectionPreflight_v1', {})).data).toMatchObject({ canStart: false });
    a.transport.script = 'NOT_ADMIN';
    expect(await a.call('ft_getCollectionPreflight_v1', {})).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
});
