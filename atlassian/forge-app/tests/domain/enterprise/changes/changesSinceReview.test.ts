import { describe, it, expect } from 'vitest';
import { ACK_REASON_CODES, ackStateOf, buildComparedView, createAckEntry, createBaselineEntry, isPermissionRelevant, noteForOutput, redactAckEntry, validateAckEntry, validateAckRequest, validateBaselineEntry, validateDesignateRequest, validatePageRequest } from '../../../../src/domain/enterprise/changes/changesSinceReview';
import { changesDisplay } from '../../../../src/domain/enterprise/changes/display';
import type { DriftEntity, DriftItem } from '../../../../src/domain/enterprise/drift/driftEngine';

const H = 'a'.repeat(64);
const item = (entity: DriftEntity, direction: DriftItem['direction'] = 'WIDENED', n = 0): DriftItem => ({ id: `drf_${entity}${n}`, change: 'CHANGED', entity, direction, projectId: '10001', permission: 'BROWSE_PROJECTS', subject: null, before: null, after: null, limitation: null });
const base = { basis: 'PREVIOUS_RUN' as const, baseline: null, from: { runId: 'r1', collectedAtUtc: '2026-12-01T00:00:00.000Z' }, to: { runId: 'r2', collectedAtUtc: '2026-12-02T00:00:00.000Z' }, ack: ackStateOf([], null, null, 0), page: { offset: 0, limit: 25, includeAcknowledged: false } };
const cmp = (items: DriftItem[], over: object = {}) => ({ status: 'COMPARED' as const, driftHash: H, items, omittedItems: 0, notices: [], ...over });

describe('permission relevance and the view', () => {
  it('lists scheme, role, group reach and counts changes; counts but does not list name/key/style/account totals', () => {
    for (const e of ['SCHEME_ASSIGNMENT', 'ROLE_GRANT', 'GROUP_GRANT', 'ROLE_USER_ACTORS', 'DIRECT_USER_GRANTS', 'ANYONE_GRANT', 'ADMIN_GROUP', 'PROJECT'] as DriftEntity[]) expect(isPermissionRelevant(e), e).toBe(true);
    for (const e of ['PROJECT_NAME', 'PROJECT_KEY_LABEL', 'PROJECT_STYLE', 'ACCOUNT_TOTAL', 'GLOBAL_ADMIN_COUNT'] as DriftEntity[]) expect(isPermissionRelevant(e), e).toBe(false);
    const v = buildComparedView({ ...base, cmp: cmp([item('ROLE_GRANT'), item('GROUP_GRANT', 'NARROWED'), item('ROLE_USER_ACTORS', 'UNDETERMINED'), item('PROJECT_NAME', 'NEUTRAL'), item('ACCOUNT_TOTAL', 'NEUTRAL')]) });
    expect(v.items.map((x) => x.entity)).toEqual(['ROLE_GRANT', 'GROUP_GRANT', 'ROLE_USER_ACTORS']); expect(v.summary).toMatchObject({ permissionRelevant: 3, widened: 1, narrowed: 1, otherChangesNotListed: 2, truncated: false });
    expect(v.items.every((x) => x.attribution === 'UNKNOWN_NO_AUDIT_SOURCE')).toBe(true); expect(v.attribution.status).toBe('UNKNOWN_NO_AUDIT_SOURCE');
  });
  it('empty list is labelled "no change between T1 and T2" only for a clean comparison; notices or omitted items make it explicitly not an all-clear', () => {
    expect(buildComparedView({ ...base, cmp: cmp([]) }).emptyStatement).toBe('No change between 2026-12-01T00:00:00.000Z and 2026-12-02T00:00:00.000Z.');
    expect(buildComparedView({ ...base, cmp: cmp([item('PROJECT_NAME', 'NEUTRAL')]) }).emptyStatement).toMatch(/^No change between/);
    const n = buildComparedView({ ...base, cmp: cmp([], { notices: [{ category: 'LOST_VISIBILITY', code: 'X', projectId: '1', dataset: null }] }) }); expect(n.emptyStatement).toMatch(/not an all-clear/); expect(n.noticesTotal).toBe(1);
    expect(buildComparedView({ ...base, cmp: cmp([], { omittedItems: 3 }) }).emptyStatement).toMatch(/3 omitted/);
    const nc = buildComparedView({ ...base, cmp: { ...cmp([]), status: 'NOT_COMPARABLE' } }); expect(nc.emptyStatement).toBeNull(); expect(nc.status).toBe('NOT_COMPARABLE');
    expect(JSON.stringify(changesDisplay(nc))).toMatch(/No change is inferred/);
  });
  it('truncation by the engine is disclosed; paging is bounded and exhaustive with no overlap', () => {
    const items = Array.from({ length: 120 }, (_, i) => item('GROUP_GRANT', 'WIDENED', i));
    const t = buildComparedView({ ...base, cmp: cmp(items, { omittedItems: 7 }) }); expect(t.summary).toMatchObject({ truncated: true, engineOmittedItems: 7 }); expect(t.items).toHaveLength(25); expect(JSON.stringify(changesDisplay(t))).toMatch(/Engine omitted 7/);
    const seen: string[] = []; for (let off: number | null = 0; off !== null;) { const p = buildComparedView({ ...base, cmp: cmp(items), page: { offset: off, limit: 50, includeAcknowledged: false } }); seen.push(...p.items.map((x) => x.id)); off = p.nextOffset; }
    expect(seen).toEqual(items.map((x) => x.id));
    expect(buildComparedView({ ...base, cmp: cmp(items), page: { offset: 5000, limit: 50, includeAcknowledged: false } }).items).toEqual([]);
  });
  it('acknowledged set is hidden unless asked; a different hash or other baseline does not match (reappears)', () => {
    const b = createBaselineEntry({ seq: 1, runId: 'r1', runContentHash: H, collectedAtUtc: '2026-12-01T00:00:00.000Z', designatedAtUtc: '2026-12-01T01:00:00.000Z' }, null);
    const a = createAckEntry({ seq: 1, baselineSeq: 1, baselineRunId: 'r1', toRunId: 'r2', driftHash: H, itemCount: 2, reasonCode: 'EXPECTED_CHANGE', note: null, acknowledgedAtUtc: '2026-12-02T00:00:00.000Z' }, null);
    expect(ackStateOf([a], 1, H, 1).state).toBe('ACKNOWLEDGED'); expect(ackStateOf([a], 1, 'b'.repeat(64), 1).state).toBe('EARLIER_SET_ACKNOWLEDGED_SET_CHANGED'); expect(ackStateOf([a], 2, H, 1).state).toBe('NONE'); expect(ackStateOf([], 1, H, 0).state).toBe('NONE');
    const mk = (includeAcknowledged: boolean) => buildComparedView({ ...base, basis: 'BASELINE', baseline: b, ack: ackStateOf([a], 1, H, 1), cmp: cmp([item('GROUP_GRANT')]), page: { offset: 0, limit: 25, includeAcknowledged } });
    expect(mk(false).items).toEqual([]); expect(mk(false).itemsHiddenAsAcknowledged).toBe(true); expect(mk(true).items).toHaveLength(1);
    expect(buildComparedView({ ...base, basis: 'BASELINE', baseline: b, ack: ackStateOf([a], 1, 'c'.repeat(64), 1), cmp: cmp([item('GROUP_GRANT')]) }).items).toHaveLength(1);
  });
});

describe('stored entries and request validation (hostile)', () => {
  const b = createBaselineEntry({ seq: 1, runId: 'run-1', runContentHash: H, collectedAtUtc: '2026-12-01T00:00:00.000Z', designatedAtUtc: '2026-12-01T01:00:00.000Z' }, null);
  const b2 = createBaselineEntry({ seq: 2, runId: 'run-2', runContentHash: H, collectedAtUtc: '2026-12-02T00:00:00.000Z', designatedAtUtc: '2026-12-02T01:00:00.000Z' }, b);
  it('baseline entries validate only when untouched, with no extra field (so no person identifier can ride along)', () => {
    expect(validateBaselineEntry(b)).not.toBeNull(); expect(validateBaselineEntry(b2)).not.toBeNull();
    for (const bad of [{ ...b, runId: 'x' }, { ...b, accountId: 'SYN_1' }, { ...b2, previous: null }, { ...b, previous: { seq: 0, contentHash: H } }, { ...b, seq: 0 }, { ...b, collectedAtUtc: 'yesterday' }, null, 'x', 5]) expect(validateBaselineEntry(bad as never), JSON.stringify(bad)?.slice(0, 40)).toBeNull();
  });
  it('acknowledgement entries validate only when untouched (the note is outside the hash but bounded); a note with an identifier shape is readable but WITHHELD from output', () => {
    const a = createAckEntry({ seq: 1, baselineSeq: 1, baselineRunId: 'r1', toRunId: 'r2', driftHash: H, itemCount: 1, reasonCode: 'ACCEPTED_RISK', note: 'ok', acknowledgedAtUtc: '2026-12-02T00:00:00.000Z' }, null);
    expect(validateAckEntry(a)).not.toBeNull();
    for (const bad of [{ ...a, reasonCode: 'EXPECTED_CHANGE' }, { ...a, actor: 'SYN_1' }, { ...a, itemCount: 0 }, { ...a, note: 'x'.repeat(201) }, { ...a, note: 'bad\u0007' }, { ...a, note: 'still here', noteRedactedAtUtc: '2026-12-03T00:00:00.000Z' }]) expect(validateAckEntry(bad as never)).toBeNull();
    const flagged = createAckEntry({ seq: 1, baselineSeq: 1, baselineRunId: 'r1', toRunId: 'r2', driftHash: H, itemCount: 1, reasonCode: 'ACCEPTED_RISK', note: 'mail jane@example.com', acknowledgedAtUtc: '2026-12-02T00:00:00.000Z' }, null);
    expect(validateAckEntry(flagged)).not.toBeNull(); expect(noteForOutput(flagged)).toEqual({ note: null, noteState: 'WITHHELD_FLAGGED' }); expect(noteForOutput(a)).toEqual({ note: 'ok', noteState: 'SHOWN' });
    const red = redactAckEntry(flagged, '2026-12-03T00:00:00.000Z'); expect(red.contentHash).toBe(flagged.contentHash); expect(validateAckEntry(red)).not.toBeNull(); expect(noteForOutput(red)).toEqual({ note: null, noteState: 'REDACTED' }); expect(JSON.stringify(red)).not.toContain('jane');
  });
  it('requests: exact keys, integer bounds, fixed codes that never echo the input', () => {
    expect(validatePageRequest({})).toEqual({ ok: true, value: { offset: 0, limit: 25, includeAcknowledged: false } });
    for (const p of [{ limit: 0 }, { limit: 51 }, { offset: 5001 }, { offset: 1.5 }, { includeAcknowledged: 1 }, { cursor: 'x' }, { limit: NaN }, { limit: '5' }]) expect(validatePageRequest(p as never).ok, JSON.stringify(p)).toBe(false);
    expect(validateDesignateRequest({ runId: 'run-1', expectedSeq: 0 }).ok).toBe(true);
    for (const p of [{}, { runId: 'run 1', expectedSeq: 0 }, { runId: 'r'.repeat(129), expectedSeq: 0 }, { runId: 'a', expectedSeq: -1 }, { runId: 'a', expectedSeq: 0, x: 1 }]) expect(validateDesignateRequest(p as never).ok).toBe(false);
    const ok = { baselineSeq: 1, driftHash: H, reasonCode: 'EXPECTED_CHANGE', expectedSeq: 0 };
    for (const r of ACK_REASON_CODES) expect(validateAckRequest({ ...ok, reasonCode: r }).ok).toBe(true);
    for (const n of ['a@b.co', '@handle', 'x'.repeat(201), '', '  ', 'bad\u0007', 42, {}]) { const r = validateAckRequest({ ...ok, note: n } as never); expect(r.ok, String(n)).toBe(false); if (r.ok === false) expect(JSON.stringify(r.reasons)).not.toContain('@'); }
    expect(validateAckRequest({ ...ok, note: '  reviewed  ' })).toMatchObject({ ok: true, value: { note: 'reviewed' } });
    expect(validateAckRequest({ ...ok, note: null })).toMatchObject({ ok: true, value: { note: null } });
  });
});
