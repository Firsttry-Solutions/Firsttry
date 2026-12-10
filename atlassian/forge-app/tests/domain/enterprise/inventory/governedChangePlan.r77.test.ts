import { describe, it, expect } from 'vitest';
import { planFromDiff, MAX_PLAN_ITEMS, PLAN_SCHEMA } from '../../../../src/domain/enterprise/inventory/governedChangePlan';
import type { InventoryDiff } from '../../../../src/domain/enterprise/inventory/inventory';
import { readFileSync } from 'node:fs';

const cmp = (removed: any[] = [], changed: any[] = [], added: any[] = []) => ({ status: 'COMPARED' as const, added, removed, changed });
const nc = { status: 'NOT_COMPARABLE' as const, reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' };
const diff = (o: Partial<InventoryDiff> = {}): InventoryDiff => ({ fromSeq: 1, toSeq: 2, accounts: { status: 'NOT_COMPARABLE', reason: 'x' }, groups: cmp(), fields: cmp([{ id: 'customfield_1', name: 'Budget' }], [{ id: 'customfield_2', changes: ['name'] }], [{ id: 'customfield_3', name: 'New' }]), trashedFields: cmp(), groupCatalogue: cmp(), issueTypes: cmp(), schemes: cmp(), diffHash: 'h'.repeat(64), statement: 's', ...o } as InventoryDiff);

describe('governed change plan (dry run only)', () => {
  it('plans a restore of a removed object: no execution, no write port, approval required and unrequested, explicit per-action confirmation, honest about what is not held', () => {
    const p = planFromDiff(diff(), [{ section: 'fields', id: 'customfield_1', intent: 'RESTORE' }]);
    expect(p).toMatchObject({ schema: PLAN_SCHEMA, mode: 'DRY_RUN', execution: 'NONE', writePort: 'ABSENT', status: 'PLANNED', approval: { required: true, independentOfRequester: true, state: 'NOT_REQUESTED' }, killSwitch: 'MUST_BE_ENABLED_BEFORE_ANY_EXECUTION' });
    expect(p.items[0]).toMatchObject({ basis: 'REMOVED_BETWEEN_INVENTORIES', confirmation: 'EXPLICIT_PER_ACTION_REQUIRED', name: 'Budget' }); expect(p.items[0].notHeldByInventory.length).toBeGreaterThan(0); expect(p.rollback).toMatch(/No rollback is provided/); expect(p.statement).toMatch(/Nothing was changed/);
  });
  it('is deterministic; any input change changes planHash; idempotency keys are stable per diff+object+intent', () => {
    const s = [{ section: 'fields', id: 'customfield_1', intent: 'RESTORE' }] as const; const a = planFromDiff(diff(), s), b = planFromDiff(diff(), s);
    expect(a).toEqual(b); expect(planFromDiff(diff({ diffHash: 'g'.repeat(64) }), s).planHash).not.toBe(a.planHash); expect(planFromDiff(diff({ diffHash: 'g'.repeat(64) }), s).items[0].idempotencyKey).not.toBe(a.items[0].idempotencyKey);
  });
  it('refuses without a diff, empty selection, duplicates, unknown objects, and intent that the diff does not support', () => {
    expect(planFromDiff(null, []).reason).toBe('NO_DIFF'); expect(planFromDiff(diff(), []).reason).toBe('SELECTION_EMPTY');
    expect(planFromDiff(diff(), [{ section: 'fields', id: 'customfield_1', intent: 'RESTORE' }, { section: 'fields', id: 'customfield_1', intent: 'RESTORE' }]).reason).toBe('SELECTION_DUPLICATE');
    expect(planFromDiff(diff(), [{ section: 'fields', id: 'nope', intent: 'RESTORE' }]).reason).toBe('SELECTION_NOT_IN_DIFF');
    expect(planFromDiff(diff(), [{ section: 'fields', id: 'customfield_2', intent: 'RESTORE' }]).reason).toBe('INTENT_NOT_SUPPORTED_BY_DIFF');
    expect(planFromDiff(diff(), [{ section: 'fields', id: 'customfield_1', intent: 'CLEAN_UP' }]).reason).toBe('INTENT_NOT_SUPPORTED_BY_DIFF');
  });
  it('a section that is not comparable refuses the plan: no change is inferred from missing data', () => { const p = planFromDiff(diff({ fields: nc as any }), [{ section: 'fields', id: 'customfield_1', intent: 'RESTORE' }]); expect(p).toMatchObject({ status: 'REFUSED', reason: 'DIFF_NOT_COMPARABLE_FOR_SECTION' }); expect(p.items).toEqual([]); });
  it('the blast-radius cap refuses, it never trims', () => {
    const many = Array.from({ length: MAX_PLAN_ITEMS + 1 }, (_, i) => ({ id: `f${i}`, name: 'n' })); const sel = many.map((m) => ({ section: 'fields' as const, id: m.id, intent: 'RESTORE' as const }));
    const p = planFromDiff(diff({ fields: cmp(many) }), sel); expect(p).toMatchObject({ status: 'REFUSED', reason: 'BLAST_RADIUS_EXCEEDED' }); expect(planFromDiff(diff({ fields: cmp(many) }), sel.slice(0, MAX_PLAN_ITEMS)).status).toBe('PLANNED');
  });
  it('revert and clean-up intents map to changed and added objects', () => {
    const p = planFromDiff(diff(), [{ section: 'fields', id: 'customfield_2', intent: 'REVERT' }, { section: 'fields', id: 'customfield_3', intent: 'CLEAN_UP' }]); expect(p.items.map((i) => i.basis)).toEqual(['CHANGED_BETWEEN_INVENTORIES', 'ADDED_BETWEEN_INVENTORIES']); expect(p.items[0].changedAttributes).toEqual(['name']);
  });
  it('the module cannot write: no import of infra, forge, fetch or any write verb', () => {
    const src = readFileSync(new URL('../../../../src/domain/enterprise/inventory/governedChangePlan.ts', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/@forge|infra\/|requestJira|fetch\(|\.put\(|\.post\(|\.delete\(|asUser|asApp/);
  });
});
