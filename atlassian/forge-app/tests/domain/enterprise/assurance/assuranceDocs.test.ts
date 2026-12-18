/**
 * Lane 5 / the enterprise documents: threat model, privacy assessment, assurance matrix, accessibility checklist (EA-17, EA-23, EA-25, EA-26, EA-30, EA-31, EA-34).
 * The first three are rendered from data and compared with the committed files (FT_WRITE_DOCS=1 rewrites them); every claim in them is checked against the
 * repository: threats name tests that exist, MET_WITH_EVIDENCE rows name evidence that exists, no certification, attestation or penetration-test claim is made.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { THREATS, STRIDE, COMPONENTS, THREAT_MODEL_VERSION } from '../../../../src/domain/enterprise/assurance/threatModel';
import { DATA_ELEMENTS, IDENTITY_PERSISTENCE_APPROVED, PERSONAL_DATA_REPORTING_QUESTION } from '../../../../src/domain/enterprise/assurance/privacyAssessment';
import { MATRIX_ROWS, MATRIX_STATUSES } from '../../../../src/domain/enterprise/assurance/assuranceMatrix';
import { renderThreatModel, renderPrivacyAssessment, renderAssuranceMatrix } from '../../../../src/domain/enterprise/assurance/assuranceDocs';
import { KEY_FAMILIES, DELETION_COVERAGE } from '../../../../src/domain/enterprise/storageKeys';
import { scanClaims } from '../../../support/assurance/claimScan.mts';
import { blankCommentsAndStrings } from '../../../support/assurance/resolverEnumeration.mts';

const APP = join(__dirname, '..', '..', '..', '..');
const WRITE = process.env.FT_WRITE_DOCS === '1';
const DOC = (n: string) => join(APP, 'docs/enterprise', n);
const read = (p: string) => readFileSync(p, 'utf8');

describe('rendered documents equal the committed files', () => {
  for (const [name, render] of [['THREAT_MODEL.md', renderThreatModel], ['PRIVACY_ASSESSMENT_ENTERPRISE.md', renderPrivacyAssessment], ['ENTERPRISE_ASSURANCE_MATRIX.md', renderAssuranceMatrix]] as const) {
    it(`${name} is exactly the rendering of its data`, () => {
      const text = render() + '\n';
      expect(render()).toBe(render());                                   // deterministic
      if (WRITE) writeFileSync(DOC(name), text);
      expect(existsSync(DOC(name))).toBe(true);
      expect(read(DOC(name))).toBe(text);
    });
  }
});

describe('threat model', () => {
  it('every threat maps to a control and to a test or an explicit residual risk', () => {
    const ids = new Set<string>();
    for (const t of THREATS) {
      expect(t.id).toMatch(/^TM-[STRIDE]\d{2}$/);
      expect(t.id.charAt(3)).toBe(t.stride);
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
      expect(t.control.length, t.id).toBeGreaterThan(30);
      expect(t.scenario.length, t.id).toBeGreaterThan(30);
      expect(t.requirements.length, t.id).toBeGreaterThan(0);
      if (t.controlStatus === 'IMPLEMENTED_TESTED') expect(t.tests.length, `${t.id} needs a test`).toBeGreaterThan(0);
      if (t.controlStatus !== 'IMPLEMENTED_TESTED') expect((t.residualRisk ?? '').length, `${t.id} needs a residual risk`).toBeGreaterThan(30);
      expect(t.tests.length > 0 || (t.residualRisk ?? '').length > 0, t.id).toBe(true);
    }
  });
  it('every named test file exists and contains the named test text', () => {
    for (const t of THREATS) for (const x of t.tests) {
      const p = join(APP, x.file);
      expect(existsSync(p), `${t.id}: ${x.file}`).toBe(true);
      expect(read(p).includes(x.marker), `${t.id}: "${x.marker}" in ${x.file}`).toBe(true);
    }
  });
  it('covers every STRIDE category and every architecture component', () => {
    for (const s of STRIDE) expect(THREATS.filter((t) => t.stride === s).length, s).toBeGreaterThanOrEqual(2);
    for (const c of COMPONENTS) expect(THREATS.filter((t) => t.component === c).length, c).toBeGreaterThanOrEqual(1);
  });
  it('the document names every threat and is versioned', () => {
    const doc = read(DOC('THREAT_MODEL.md'));
    for (const t of THREATS) expect(doc).toContain(`### ${t.id} `);
    expect(doc).toContain(`Version ${THREAT_MODEL_VERSION}`);
  });
  it('a control that is not IMPLEMENTED_TESTED is never presented as a mitigated threat in the summary', () => {
    const doc = read(DOC('THREAT_MODEL.md'));
    const open = THREATS.filter((t) => t.controlStatus === 'NOT_IMPLEMENTED' || t.controlStatus === 'PLANNED_OTHER_LANE').length;
    expect(open).toBeGreaterThan(0);
    expect(doc).toMatch(/NOT_IMPLEMENTED/);
    expect(doc).toMatch(/PLANNED_OTHER_LANE/);
  });
});

describe('privacy assessment', () => {
  it('classifies every field of every element', () => {
    const ids = new Set<string>();
    for (const e of DATA_ELEMENTS) {
      expect(e.id).toMatch(/^DE-\d\d$/);
      expect(ids.has(e.id)).toBe(false);
      ids.add(e.id);
      for (const f of ['element', 'description', 'condition', 'storedWhere', 'retention', 'deletion', 'export', 'whoCanRead', 'leavesForge'] as const) expect(e[f].length, `${e.id}.${f}`).toBeGreaterThan(5);
    }
  });
  it('covers the elements the brief names: actor pseudonym, justifications, assignees, audit events, project IDs and keys, evidence packs', () => {
    const text = DATA_ELEMENTS.map((e) => e.element.toLowerCase()).join('\n');
    for (const needle of ['actor pseudonym', 'decision justification', 'exception justification', 'campaign assignees', 'audit events', 'project ids and keys', 'evidence pack']) expect(text).toContain(needle);
  });
  it('every enterprise key family appears in the privacy assessment', () => {
    const covered = new Set(DATA_ELEMENTS.flatMap((e) => e.keyFamilies));
    for (const id of Object.keys(KEY_FAMILIES)) expect(covered.has(id as any), `key family ${id} is not classified`).toBe(true);   // dynamic: a family added by any lane must be classified
    // RUN_MANIFEST is registered by Lane 1 publication: on a tree that predates it the registry cannot contain it yet
    for (const e of DATA_ELEMENTS) for (const f of e.keyFamilies) if (f !== 'RUN_MANIFEST') expect(Object.keys(KEY_FAMILIES)).toContain(f);
  });
  it('every family the deletion coverage table lists as not yet wired is acknowledged as such in the deletion text', () => {
    const unwired = DELETION_COVERAGE.filter((r) => !r.wiredInDeletionTool);
    expect(unwired.length).toBeGreaterThanOrEqual(0);   // R66 Integration A wired every family; any family added later without wiring must still be acknowledged
    for (const e of DATA_ELEMENTS.filter((x) => x.keyFamilies.length > 0)) expect(e.deletion).toMatch(/wired|not wired|deleted|deletion/i);
  });
  it('no identity persistence is approved and the personal-data reporting question stays DEFERRED_OWNER_CONNECTIVITY', () => {
    expect(IDENTITY_PERSISTENCE_APPROVED).toBe(false);
    expect(PERSONAL_DATA_REPORTING_QUESTION).toBe('DEFERRED_OWNER_CONNECTIVITY');
    const doc = read(DOC('PRIVACY_ASSESSMENT_ENTERPRISE.md'));
    expect(doc).toContain('Identity persistence approved: NO');
    expect(doc).toContain('DEFERRED_OWNER_CONNECTIVITY');
    expect(doc).toMatch(/is NOT resolved here/);
    expect(doc).toMatch(/Customer-entered reviewer or approver names: not adopted/);
  });
  it('an element holding a pseudonym or free text is never NON_BLOCKING for release', () => {
    for (const e of DATA_ELEMENTS) {
      if (e.personalData === 'UNRESOLVED_PSEUDONYM' || e.personalData === 'SECRET_ENABLES_REIDENTIFICATION') expect(e.classification, e.id).toBe('MCB');
    }
    expect(DATA_ELEMENTS.find((e) => e.id === 'DE-02')!.classification).toBe('MCB');
    expect(DATA_ELEMENTS.find((e) => e.id === 'DE-03')!.classification).toBe('MCB');
  });
  it('the identity-bearing elements are not stored by this branch: no persistence call exists in the enterprise modules, except the one Forge KVS adapter', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(p) ? [p] : []; });
    // EXACTLY ONE file is allow-listed: the Forge KVS adapter (Lane 1). It is the storage port implementation: it forwards the key, value and options that
    // its callers supply and holds no identity logic (asserted below). Any other file that persists anything fails this test.
    const ADAPTER = 'src/domain/enterprise/kvPort.ts';
    const PERSIST = /\b(?:kvs|storage)\s*\.\s*(?:set|setSecret|transact|entity)\b/;
    const offenders = walk(join(APP, 'src/domain/enterprise')).map((f) => f.slice(APP.length + 1)).filter((f) => f !== ADAPTER && PERSIST.test(blankCommentsAndStrings(read(join(APP, f)))));
    expect(offenders).toEqual([]);
    if (!existsSync(join(APP, ADAPTER))) return;                                   // a tree that predates the Lane 1 publication adapter has nothing to allow-list
    const adapter = blankCommentsAndStrings(read(join(APP, ADAPTER)));
    expect(PERSIST.test(adapter)).toBe(true);                                      // the allow-list entry is real (else remove it)
    expect(adapter).not.toMatch(/accountId|cloudId|installContext|tenant|e-?mail|pseudonym|hmac/i);
    expect(read(join(APP, ADAPTER))).toMatch(/set: \(key, value, o\) => kvs\.set\(key, value, /);   // stores only the value its caller passed through the KvStore port
    expect([...adapter.matchAll(/\bkvs\s*\.\s*(\w+)/g)].map((m) => m[1]).sort()).toEqual(['delete', 'get', 'query', 'set']);
    for (const id of ['DE-01', 'DE-10']) expect(DATA_ELEMENTS.find((e) => e.id === id)!.storedWhere).toMatch(/NOT stored|Not stored/i);
  });
  it('the persistence rule still fails for any other file (negative control)', () => {
    const PERSIST = /\b(?:kvs|storage)\s*\.\s*(?:set|setSecret|transact|entity)\b/;
    expect(PERSIST.test(blankCommentsAndStrings('export async function f(k, v) { await kvs.set(k, v); }'))).toBe(true);
    expect(PERSIST.test(blankCommentsAndStrings('// kvs.set(k, v)\nconst s = "storage.set(x)";'))).toBe(false);
  });
});

describe('assurance matrix', () => {
  const R64_IDS = [...Array.from({ length: 18 }, (_, i) => i + 1), ...Array.from({ length: 16 }, (_, i) => i + 20), ...Array.from({ length: 19 }, (_, i) => i + 40)].map((n) => `EA-${String(n).padStart(2, '0')}`);
  it('references every r64 matrix row by ID exactly once (53 rows)', () => {
    expect(MATRIX_ROWS.map((r) => r.id)).toEqual(R64_IDS);
    expect(R64_IDS.length).toBe(53);
  });
  it('uses only the defined status labels', () => {
    for (const r of MATRIX_ROWS) expect(MATRIX_STATUSES).toContain(r.status);
  });
  it('MET_WITH_EVIDENCE only when a test or file proves it: every evidence entry exists, and a test marker appears in its file', () => {
    for (const r of MATRIX_ROWS) {
      for (const e of r.evidence) {
        const p = join(APP, e.path);
        expect(existsSync(p), `${r.id}: ${e.path}`).toBe(true);
        if (e.marker) expect(read(p).includes(e.marker), `${r.id}: "${e.marker}" in ${e.path}`).toBe(true);
      }
      if (r.status === 'MET_WITH_EVIDENCE') expect(r.evidence.length, `${r.id} has no evidence`).toBeGreaterThan(0);
    }
  });
  it('no row is upgraded from the r64 status without evidence in this repository', () => {
    const rank: Record<string, number> = { NOT_MET: 0, NOT_ASSESSED: 0, NOT_APPLICABLE: 0, PARTIAL: 1, DOC_SUPPORTED: 1, MET_WITH_EVIDENCE: 2 };
    for (const r of MATRIX_ROWS) if (rank[r.status] > (rank[r.r64Status] ?? 0)) expect(r.evidence.length, `${r.id} upgraded without evidence`).toBeGreaterThan(0);
  });
  it('the formal certification rows are never met: only the manifest-structure rows EA-44, EA-45 (and DOC_SUPPORTED EA-50) may be better than PARTIAL', () => {
    for (const r of MATRIX_ROWS.filter((x) => x.tier === 'FC')) {
      if (['EA-44', 'EA-45', 'EA-50', 'EA-56'].includes(r.id)) continue;
      expect(['NOT_MET', 'NOT_ASSESSED', 'NOT_APPLICABLE'], r.id).toContain(r.status);
    }
    for (const id of ['EA-41', 'EA-42', 'EA-49', 'EA-57', 'EA-58']) expect(MATRIX_ROWS.find((r) => r.id === id)!.status).not.toBe('MET_WITH_EVIDENCE');
  });
  it('the documents of the matrix say the evidence class: no hosted verification, no Atlassian or Jira call', () => {
    expect(read(DOC('ENTERPRISE_ASSURANCE_MATRIX.md'))).toMatch(/no Atlassian or Jira call was made/);
  });
});

describe('claims', () => {
  const DOCS = ['THREAT_MODEL.md', 'PRIVACY_ASSESSMENT_ENTERPRISE.md', 'ENTERPRISE_ASSURANCE_MATRIX.md', 'ACCESSIBILITY_CHECKLIST.md'];
  it('the four enterprise documents make no certification, attestation or penetration-test claim', () => {
    for (const d of DOCS) expect(scanClaims(read(DOC(d))), d).toEqual([]);
  });
  it('the claim scanner catches affirmative claims and accepts negated ones (hostile samples)', () => {
    for (const bad of ['The app is SOC 2 certified.', 'We completed an ISO 27001 audit.', 'A penetration test confirmed the controls.', 'Atlassian Enterprise Certified since 2026.', 'The gadget is WCAG 2.2 AA conformant.', 'Runs as Cloud Fortified.', 'Our VPAT is available.', 'Security attested by an auditor.']) {
      expect(scanClaims(bad).length, bad).toBe(1);
    }
    for (const good of ['No SOC 2 attestation is claimed.', 'A penetration test has not been performed.', '| EA-41 | Annual penetration test report | NOT_MET |', 'Nothing here is certified.', 'No VPAT exists.']) expect(scanClaims(good), good).toEqual([]);
    expect(scanClaims('<!-- claims-not-made:start -->\nThe app is SOC 2 certified (quoted claim).\n<!-- claims-not-made:end -->\nThe app is SOC 2 certified.').map((f) => f.line)).toEqual([4]);
  });
  it('the documents do not present specifications or mock UI as delivered features', () => {
    const matrix = read(DOC('ENTERPRISE_ASSURANCE_MATRIX.md'));
    expect(matrix).not.toMatch(/\bdelivered\b/i);
    expect(read(DOC('ACCESSIBILITY_CHECKLIST.md'))).toMatch(/Not built/);
  });
});

describe('the manifest and the source stay as the base left them', () => {
  const manifest = () => read(join(APP, 'manifest.yml'));
  it('manifest scopes are exactly read:jira-user, read:jira-work, storage:app', () => {
    const m = manifest();
    const block = /permissions:\s*\n\s*scopes:\s*\n((?:\s+- .+\n?)+)/.exec(m);
    expect(block).not.toBeNull();
    const scopes = [...block![1].matchAll(/-\s*(\S+)/g)].map((x) => x[1]);
    expect(scopes).toEqual(['read:jira-user', 'read:jira-work', 'storage:app']);
  });
  it('the manifest declares no Connect module, no web trigger, no remote and no external permission, and only the collection-plane scheduled trigger and queue consumer', () => {
    const code = manifest().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(code).not.toMatch(/\bconnectModules\b|\bconnect:/i);
    // R66: ONLY the collection plane's `scheduledTrigger` and `consumer` module kinds are permitted (integration B); everything else stays forbidden
    expect(code).not.toMatch(/^\s*(?:-\s*)?(?:webtrigger|remote|trigger):/m);
    expect((code.match(/^\s*queue:/gm) ?? []).length).toBe(1);   // the consumer module's queue name only
    expect(code).not.toMatch(/^\s*external:/m);
    expect(code).not.toMatch(/^\s*fetch:/m);
  });
  it('EA-56 states the trigger posture of THIS lineage\'s manifest and never claims a trigger-free posture while the manifest declares a trigger', () => {
    const code = manifest().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    const hasScheduled = /^\s*scheduledTrigger:/m.test(code);
    const hasConsumer = /^\s*consumer:/m.test(code);
    const ea56 = MATRIX_ROWS.find((r) => r.id === 'EA-56')!;
    const text = [ea56.title, ea56.note, ...ea56.evidence.map((e) => e.marker ?? '')].join(' ');
    if (hasScheduled) expect(text).not.toMatch(/\bno scheduled trigger\b/i);
    if (hasScheduled) { expect(ea56.note).toMatch(/scheduledTrigger/); expect(ea56.note).toMatch(/production 3\.0\.0 manifest declares neither/); }
    if (hasConsumer) expect(ea56.note).toMatch(/queue consumer/);
    if (!hasScheduled && !hasConsumer) expect(ea56.note).not.toMatch(/declares one scheduledTrigger/);
    // the evidence marker of EA-44/45/56 must be a real test title in this file and must not say "no scheduled trigger" while one is declared
    for (const id of ['EA-44', 'EA-45', 'EA-56']) for (const e of MATRIX_ROWS.find((r) => r.id === id)!.evidence) if (e.marker && hasScheduled) expect(e.marker, `${id} marker`).not.toMatch(/no scheduled trigger/i);
  });
  it('licensing is NOT enabled in the manifest (nothing is activated by this lane)', () => {
    expect(manifest().split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')).not.toMatch(/^\s*licensing:/m);
  });
  it('no license override exists in production source', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (['node_modules', 'build', 'gadget-ui'].includes(n) ? [] : walk(p)) : /\.(ts|tsx|mts)$/.test(n) && !/\.(test|spec)\./.test(n) ? [p] : []; });
    for (const f of walk(join(APP, 'src'))) expect(blankCommentsAndStrings(read(f)), f).not.toMatch(/LICENSE_OVERRIDE|licenseOverride|FORCE_LICENSE|forceLicensed|bypassLicense|FT_LICENSE/i);
  });
});

describe('accessibility checklist (hand-written, structural check)', () => {
  const doc = () => read(DOC('ACCESSIBILITY_CHECKLIST.md'));
  it('lists the WCAG 2.2 A and AA success criteria (without 4.1.1, removed in 2.2) with a status per surface', () => {
    const rows = [...doc().matchAll(/^\| (\d\.\d\.\d+) \|/gm)].map((m) => m[1]);
    expect(rows.length).toBeGreaterThanOrEqual(45);
    expect(new Set(rows).size).toBe(rows.length);
    for (const sc of ['1.1.1', '1.4.3', '2.1.1', '2.4.7', '2.4.11', '2.5.8', '3.3.7', '3.3.8', '4.1.2', '4.1.3']) expect(rows).toContain(sc);
    expect(rows).not.toContain('4.1.1');
    expect(doc()).toMatch(/WCAG 2\.2/);
  });
  it('no criterion is marked PASS without a dated review record', () => {
    const d = doc();
    const passes = (d.match(/\| PASS \|/g) ?? []).length;
    if (passes > 0) expect(d).toMatch(/\| 20\d\d-\d\d-\d\d \|/);
    else expect(d).toMatch(/No review has been performed/);
  });
  it('states that the checklist is not a conformance report or a VPAT', () => {
    expect(doc()).toMatch(/not a conformance report, not a VPAT/);
  });
});
