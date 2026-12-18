/**
 * Lane 1 / EvidenceRef: immutable reference to stored evidence and the purpose-based sufficiency decision.
 * Invariants under test (r61 corrective candidate): COMPLETE for every dependent dataset, not legacy, not truncated, project identity present,
 * SCHEDULED_APP evidence never sufficient for BASELINE or VERIFY unless every dependent dataset is COMPLETE in that context.
 */
import { describe, it, expect } from 'vitest';
import {
  validateEvidenceRef, createEvidenceRef, isEvidenceSufficient, isEvidencePairComparable, summarizeCoverage,
  EVIDENCE_PURPOSES, DEPENDENT_DATASETS, type EvidencePurpose,
} from '../../../src/domain/enterprise/evidenceRef';
import { buildCoverage, legacyCoverage } from '../../../src/resolvers/coverage';
import { mkRef, completeCoverage, coverageWith, DATASETS } from '../../__mocks__/enterprise-fixtures';

const codes = (r: { reasons: Array<{ code: string }> }) => r.reasons.map(x => x.code);

describe('EvidenceRef validator', () => {
  it('accepts a well-formed reference and returns a deeply frozen copy', () => {
    const v = createEvidenceRef(mkRef());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(Object.isFrozen(v.value)).toBe(true);
    expect(Object.isFrozen(v.value.coverage)).toBe(true);
    expect(Object.isFrozen(v.value.coverage.datasets)).toBe(true);
    expect(() => { (v.value as any).contentHash = 'b'.repeat(64); }).toThrow();
  });
  it('does not alias the caller input (later mutation of the input cannot change the reference)', () => {
    const input = mkRef();
    const v = createEvidenceRef(input);
    input.coverage.datasets.accounts = 'FAILED';
    input.contentHash = 'c'.repeat(64);
    expect(v.ok && v.value.coverage.datasets.accounts).toBe('COMPLETE');
    expect(v.ok && v.value.contentHash).toBe('a'.repeat(64));
  });
  it.each([
    ['unknown top-level field', { ...mkRef(), extra: 1 }],
    ['unknown coverage field', mkRef({ coverage: { ...completeCoverage(), extra: true } })],
    ['unknown dataset', mkRef({ coverage: { ...completeCoverage(), datasets: { ...completeCoverage().datasets, bogus: 'COMPLETE' } } })],
    ['missing dataset', mkRef({ coverage: { ...completeCoverage(), datasets: { accounts: 'COMPLETE' } } })],
    ['short hash', mkRef({ contentHash: 'abc' })],
    ['upper-case hash', mkRef({ contentHash: 'A'.repeat(64) })],
    ['bad context', mkRef({ collectionContext: 'SCHEDULED' })],
    ['bad hashKind', mkRef({ hashKind: 'MD5' })],
    ['bad snapshot id (path chars)', mkRef({ snapshotId: '../../etc' })],
    ['empty snapshot id', mkRef({ snapshotId: '' })],
    ['bad state', mkRef({ coverage: completeCoverage({ overall: 'OK' }) })],
    ['non-UTC timestamp', mkRef({ collectedAtUtc: '2026-12-01T10:00:00+01:00' })],
    ['impossible date', mkRef({ collectedAtUtc: '2026-02-31T10:00:00.000Z' })],
    ['historyTruncated not boolean', mkRef({ coverage: completeCoverage({ historyTruncated: 'no' }) })],
    ['null', null], ['array', []], ['string', 'x'], ['number', 3],
  ])('rejects %s', (_n, input) => {
    expect(validateEvidenceRef(input as any).ok).toBe(false);
  });
  it('rejects an overall state more favourable than its worst dataset (claimed COMPLETE with a PARTIAL dataset)', () => {
    const lie = mkRef({ coverage: { ...coverageWith('projects', 'PARTIAL'), overall: 'COMPLETE' } });
    const v = validateEvidenceRef(lie);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.errors.join(' ')).toContain('OVERALL_NOT_LEAST_FAVOURABLE');
  });
  it('rejects legacy evidence that claims COMPLETE for any dataset (legacy completeness is asserted, never verified)', () => {
    const v = validateEvidenceRef(mkRef({ coverage: completeCoverage({ legacy: true }) }));
    expect(v.ok).toBe(false);
    expect(!v.ok && v.errors.join(' ')).toContain('LEGACY_CLAIMS_COMPLETE');
  });
  it('rejects COMPLETE projects resting on an app-only listing', () => {
    const v = validateEvidenceRef(mkRef({ collectionContext: 'SCHEDULED_APP', coverage: completeCoverage({ projectsBasis: 'APP_LISTING_ONLY' }) }));
    expect(v.ok).toBe(false);
    expect(!v.ok && v.errors.join(' ')).toContain('PROJECTS_COMPLETE_ON_APP_LISTING_ONLY');
  });
  it('error output never echoes input values', () => {
    const v = validateEvidenceRef(mkRef({ snapshotId: 'jane.doe@example.com' }));
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v)).not.toContain('jane.doe');
  });
  it('rejects prototype-pollution style keys', () => {
    const polluted = JSON.parse('{"__proto__": {"x": 1}, "snapshotId": "1"}');
    expect(validateEvidenceRef(polluted).ok).toBe(false);
  });
});

describe('summarizeCoverage links the real coverage module to the reference', () => {
  const okAccounts = { state: 'COMPLETE', reason: null, basis: 'b', summary: 's' } as any;
  it('maps a computed COMPLETE coverage', () => {
    const cov = buildCoverage({
      accounts: okAccounts,
      projects: { ...okAccounts, basis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID' },
      grants: { status: 'OK', schemesRead: 2, projectsEvaluated: 3, projectsFailed: 0, failedByCode: {} },
    });
    const s = summarizeCoverage(cov, { historyTruncated: false, projectIdentityPresent: true });
    expect(s.overall).toBe('COMPLETE');
    expect(s.legacy).toBe(false);
    expect(createEvidenceRef(mkRef({ coverage: s })).ok).toBe(true);
  });
  it('maps legacy coverage to a legacy summary that is never sufficient', () => {
    const s = summarizeCoverage(legacyCoverage(), { historyTruncated: false, projectIdentityPresent: false });
    expect(s.legacy).toBe(true);
    expect(s.overall).toBe('UNKNOWN');
    const r = isEvidenceSufficient(mkRef({ coverage: s }), 'BASELINE_FOR_DECISION');
    expect(r.sufficient).toBe(false);
    expect(codes(r)).toContain('LEGACY_EVIDENCE');
  });
});

describe('isEvidenceSufficient: positive control', () => {
  it.each(EVIDENCE_PURPOSES as readonly EvidencePurpose[])('ADMIN_INITIATED fully COMPLETE evidence is sufficient for %s', (p) => {
    expect(isEvidenceSufficient(mkRef(), p)).toEqual({ sufficient: true, reasons: [] });
  });
  it('SCHEDULED_APP evidence is sufficient only when every dependent dataset is COMPLETE in that context', () => {
    const ref = mkRef({ collectionContext: 'SCHEDULED_APP' });
    for (const p of EVIDENCE_PURPOSES) expect(isEvidenceSufficient(ref, p).sufficient).toBe(true);
  });
});

describe('isEvidenceSufficient: hostile negatives', () => {
  const purposes = EVIDENCE_PURPOSES as readonly EvidencePurpose[];
  for (const p of purposes) {
    describe(p, () => {
      for (const ds of DATASETS) {
        for (const st of ['PARTIAL', 'UNKNOWN', 'FAILED']) {
          it(`${ds}=${st} is insufficient`, () => {
            const r = isEvidenceSufficient(mkRef({ coverage: coverageWith(ds, st) }), p);
            expect(r.sufficient).toBe(false);
            expect(r.reasons).toContainEqual({ code: 'DATASET_NOT_COMPLETE', dataset: ds });
          });
        }
      }
      it('legacy evidence is insufficient', () => {
        const legacy = { ...coverageWith('accounts', 'UNKNOWN'), legacy: true, projectIdentityPresent: false };
        for (const d of DATASETS) legacy.datasets[d] = 'UNKNOWN';
        legacy.overall = 'UNKNOWN';
        const r = isEvidenceSufficient(mkRef({ coverage: legacy }), p);
        expect(r.sufficient).toBe(false);
        expect(codes(r)).toContain('LEGACY_EVIDENCE');
      });
      it('truncated history is insufficient', () => {
        const r = isEvidenceSufficient(mkRef({ coverage: completeCoverage({ historyTruncated: true }) }), p);
        expect(r.sufficient).toBe(false);
        expect(codes(r)).toContain('HISTORY_TRUNCATED');
      });
      it('missing project identity is insufficient', () => {
        const r = isEvidenceSufficient(mkRef({ coverage: completeCoverage({ projectIdentityPresent: false }) }), p);
        expect(r.sufficient).toBe(false);
        expect(codes(r)).toContain('PROJECT_IDENTITY_MISSING');
      });
      it('malformed reference and null fail closed', () => {
        expect(isEvidenceSufficient(null, p)).toEqual({ sufficient: false, reasons: [{ code: 'INVALID_EVIDENCE_REF', dataset: null }] });
        expect(isEvidenceSufficient({ contentHash: 'x' }, p).sufficient).toBe(false);
      });
      it('collects every reason, not only the first', () => {
        const r = isEvidenceSufficient(mkRef({ coverage: { ...coverageWith('projects', 'PARTIAL'), historyTruncated: true, projectIdentityPresent: false } }), p);
        expect(codes(r)).toEqual(expect.arrayContaining(['DATASET_NOT_COMPLETE', 'HISTORY_TRUNCATED', 'PROJECT_IDENTITY_MISSING']));
      });
    });
  }
  it('unknown purpose is refused', () => {
    expect(isEvidenceSufficient(mkRef(), 'SIGN_OFF' as any)).toEqual({ sufficient: false, reasons: [{ code: 'UNKNOWN_PURPOSE', dataset: null }] });
  });
  it.each(['BASELINE_FOR_DECISION', 'VERIFY_REMEDIATION'] as const)('SCHEDULED_APP with a non-COMPLETE dataset is explicitly insufficient for %s', (p) => {
    const ref = mkRef({ collectionContext: 'SCHEDULED_APP', coverage: coverageWith('projects', 'UNKNOWN', { projectsBasis: 'APP_LISTING_ONLY' }) });
    const r = isEvidenceSufficient(ref, p);
    expect(r.sufficient).toBe(false);
    expect(codes(r)).toEqual(expect.arrayContaining(['SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE', 'DATASET_NOT_COMPLETE']));
  });
  it('the same partial evidence collected ADMIN_INITIATED lacks the scheduled-specific reason but is still insufficient', () => {
    const r = isEvidenceSufficient(mkRef({ coverage: coverageWith('projects', 'UNKNOWN') }), 'BASELINE_FOR_DECISION');
    expect(r.sufficient).toBe(false);
    expect(codes(r)).not.toContain('SCHEDULED_APP_INCOMPLETE_FOR_PURPOSE');
  });
  it('every purpose depends on every coverage dataset (nothing is silently excluded)', () => {
    for (const p of EVIDENCE_PURPOSES) expect([...DEPENDENT_DATASETS[p]].sort()).toEqual([...DATASETS].sort());
  });
});

describe('isEvidencePairComparable (drift: like with like)', () => {
  const a = mkRef({ snapshotId: '1', collectedAtUtc: '2026-12-01T10:00:00.000Z' });
  const b = mkRef({ snapshotId: '2', collectedAtUtc: '2026-12-02T10:00:00.000Z', contentHash: 'b'.repeat(64) });
  it('two sufficient references of the same context and schema in order are comparable', () => {
    expect(isEvidencePairComparable(a, b)).toEqual({ comparable: true, reasons: [] });
  });
  it('SCHEDULED_APP against ADMIN_INITIATED is a coverage difference, never drift', () => {
    const r = isEvidencePairComparable(a, { ...b, collectionContext: 'SCHEDULED_APP' });
    expect(r.comparable).toBe(false);
    expect(codes(r)).toContain('CONTEXT_MISMATCH');
  });
  it('schema version mismatch, wrong order, same snapshot and insufficient side are refused', () => {
    expect(codes(isEvidencePairComparable(a, { ...b, evidenceSchemaVersion: 'ecl.snapshot@2' }))).toContain('SCHEMA_VERSION_MISMATCH');
    expect(codes(isEvidencePairComparable(b, a))).toContain('NOT_CHRONOLOGICAL');
    expect(codes(isEvidencePairComparable(a, a))).toEqual(expect.arrayContaining(['SAME_SNAPSHOT']));
    expect(codes(isEvidencePairComparable(a, { ...b, coverage: coverageWith('accounts', 'PARTIAL') }))).toContain('NEWER_INSUFFICIENT');
    expect(codes(isEvidencePairComparable({ ...a, coverage: completeCoverage({ legacy: true }) }, b))).toContain('OLDER_INSUFFICIENT');
    expect(isEvidencePairComparable(null, b).comparable).toBe(false);
  });
});
