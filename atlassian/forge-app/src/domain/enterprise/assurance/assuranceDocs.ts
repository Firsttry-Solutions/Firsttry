/**
 * Lane 5 / renderers for the three data-driven enterprise documents. Pure functions: data in, Markdown out, deterministic (no clock, no environment).
 * A test renders each document and compares it with the committed file, so a document can never claim more (or less) than its data.
 *   docs/enterprise/THREAT_MODEL.md                    <- threatModel.ts
 *   docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md   <- privacyAssessment.ts
 *   docs/enterprise/ENTERPRISE_ASSURANCE_MATRIX.md     <- assuranceMatrix.ts
 * docs/enterprise/ACCESSIBILITY_CHECKLIST.md is a hand-written living checklist (no data source) and is checked structurally by the same test.
 */
import {
  COMPONENTS, COMPONENT_DESCRIPTIONS, STRIDE, STRIDE_NAMES, THREATS, THREAT_MODEL_BASIS, THREAT_MODEL_DATE, THREAT_MODEL_VERSION,
} from './threatModel';
import { DATA_ELEMENTS, IDENTITY_PERSISTENCE_APPROVED, PERSONAL_DATA_REPORTING_QUESTION, PRIVACY_ASSESSMENT_DATE, PRIVACY_ASSESSMENT_VERSION } from './privacyAssessment';
import { ASSURANCE_MATRIX_DATE, ASSURANCE_MATRIX_VERSION, MATRIX_ROWS, MATRIX_STATUSES } from './assuranceMatrix';

export const CLAIMS_NOT_MADE_START = '<!-- claims-not-made:start -->';
export const CLAIMS_NOT_MADE_END = '<!-- claims-not-made:end -->';

const esc = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const countBy = <T>(items: readonly T[], key: (t: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const i of items) out[key(i)] = (out[key(i)] ?? 0) + 1;
  return out;
};
const summary = (counts: Record<string, number>, order: readonly string[]): string => order.filter((k) => counts[k]).map((k) => `${k} ${counts[k]}`).join(', ');

const CLAIMS_NOT_MADE = [
  CLAIMS_NOT_MADE_START,
  '## Claims this document does not make',
  '',
  '- No certification or attestation of any kind is claimed: no SOC 2, no ISO 27001, no Atlassian Enterprise Certified status, no Cloud Fortified status.',
  '- No penetration test has been performed and none is implied.',
  '- No independent review has been performed of anything described here.',
  '- Nothing here was verified on a hosted Jira or Forge installation: results are LOCAL_PROVEN or REPRODUCED_IN_HARNESS only, and no Atlassian or Jira call was made.',
  CLAIMS_NOT_MADE_END,
].join('\n');

export function renderThreatModel(): string {
  const lines: string[] = [];
  lines.push('# FirstTry Evidence: threat model (STRIDE, internal)');
  lines.push('');
  lines.push(`Version ${THREAT_MODEL_VERSION}, ${THREAT_MODEL_DATE}. Generated from \`src/domain/enterprise/assurance/threatModel.ts\`; a test compares this file with the rendering, so edit the data, not this file.`);
  lines.push('');
  lines.push(`Basis: ${THREAT_MODEL_BASIS}`);
  lines.push('');
  lines.push('Status of this document: an internal engineering artifact written by the author of the controls. It has had no independent review. It is not a penetration test and it makes no certification claim.');
  lines.push('');
  lines.push(CLAIMS_NOT_MADE);
  lines.push('');
  lines.push('## Architecture in scope');
  lines.push('');
  lines.push('| Component | What it is in this repository |');
  lines.push('|---|---|');
  for (const c of COMPONENTS) lines.push(`| ${c} | ${esc(COMPONENT_DESCRIPTIONS[c])} |`);
  lines.push('');
  lines.push('Trust boundary: the invoking Jira user (browser) to the resolver function; the resolver function to Jira (read-only scopes) and to Forge storage of the same installation. There is no other boundary: no web trigger, no remote, no egress.');
  lines.push('');
  const status = countBy(THREATS, (t) => t.controlStatus);
  lines.push('## Summary');
  lines.push('');
  lines.push(`${THREATS.length} threats. Control status: ${summary(status, ['IMPLEMENTED_TESTED', 'PLATFORM_PROVIDED', 'PLANNED_OTHER_LANE', 'NOT_IMPLEMENTED'])}.`);
  lines.push(`By STRIDE category: ${STRIDE.map((s) => `${s} ${THREATS.filter((t) => t.stride === s).length}`).join(', ')}.`);
  lines.push('');
  lines.push('Control status vocabulary: IMPLEMENTED_TESTED = a test in this repository exercises the control (named below, and checked to exist); PLATFORM_PROVIDED = Atlassian provides it and this lane only measures its effect in a simulation; PLANNED_OTHER_LANE = a control that another lane or the corrective release owns and that is not in this branch; NOT_IMPLEMENTED = no control exists, the residual risk is stated.');
  lines.push('');
  for (const s of STRIDE) {
    lines.push(`## ${s}: ${STRIDE_NAMES[s]}`);
    lines.push('');
    for (const th of THREATS.filter((t) => t.stride === s)) {
      lines.push(`### ${th.id} ${th.title}`);
      lines.push('');
      lines.push(`- Component: ${th.component}`);
      lines.push(`- Scenario: ${th.scenario}`);
      lines.push(`- Control: ${th.control}`);
      lines.push(`- Control status: ${th.controlStatus}`);
      lines.push(`- Requirements: ${th.requirements.join(', ')}`);
      if (th.tests.length > 0) {
        lines.push('- Tests:');
        for (const x of th.tests) lines.push(`  - \`${x.file}\` (test text: "${x.marker}")`);
      } else lines.push('- Tests: none');
      lines.push(`- Residual risk: ${th.residualRisk ?? 'none identified beyond the platform baseline'}`);
      lines.push('');
    }
  }
  lines.push('## Coverage by component');
  lines.push('');
  lines.push('| Component | Threats |');
  lines.push('|---|---|');
  for (const c of COMPONENTS) lines.push(`| ${c} | ${THREATS.filter((t) => t.component === c).map((t) => t.id).join(', ')} |`);
  lines.push('');
  return lines.join('\n');
}

export function renderPrivacyAssessment(): string {
  const lines: string[] = [];
  lines.push('# FirstTry Evidence: privacy assessment of the enterprise data elements (internal)');
  lines.push('');
  lines.push(`Version ${PRIVACY_ASSESSMENT_VERSION}, ${PRIVACY_ASSESSMENT_DATE}. Generated from \`src/domain/enterprise/assurance/privacyAssessment.ts\`; a test compares this file with the rendering, so edit the data, not this file.`);
  lines.push('');
  lines.push('Method: every enterprise data element is classified anew (r64 enterprise assurance matrix, section 3). The classification of the corrective release (NON_BLOCKING because it stored no scope, no personal data and only project IDs) is not inherited. MCB = MANDATORY_COMPLIANCE_BLOCKER for release or claim of the feature until the stated condition is met.');
  lines.push('');
  lines.push('This is an engineering classification. It is not legal advice and not a data protection impact assessment.');
  lines.push('');
  lines.push('## Decisions recorded here');
  lines.push('');
  lines.push(`- Identity persistence approved: ${IDENTITY_PERSISTENCE_APPROVED ? 'YES' : 'NO'}. No lane may store a raw account identifier, a display name or an e-mail address. The only identity value that exists is the opaque ActorRef pseudonym behind an interface, and no shipped code path persists it.`);
  lines.push(`- Personal-data reporting question: ${PERSONAL_DATA_REPORTING_QUESTION}. Whether a pseudonym derived from an account identifier, or a stable reviewer reference, falls under Atlassian's personal data reporting duty (and whether \`storesPersonalData\` must become true) is NOT resolved here and no answer is assumed. It waits for the owner to submit the prepared request and for Atlassian's written answer (ECOHELP-193625).`);
  lines.push('- Customer-entered reviewer or approver names: not adopted.');
  lines.push('- Nothing in this document changes a Marketplace form, a contract text or a public statement.');
  lines.push('');
  lines.push(CLAIMS_NOT_MADE);
  lines.push('');
  const cls = countBy(DATA_ELEMENTS, (e) => e.classification);
  lines.push('## Summary');
  lines.push('');
  lines.push(`${DATA_ELEMENTS.length} elements. Classification: ${summary(cls, ['MCB', 'NON_BLOCKING', 'NOT_ADOPTED'])}.`);
  lines.push('');
  lines.push('| ID | Element | Personal data | Classification | Visibility |');
  lines.push('|---|---|---|---|---|');
  for (const e of DATA_ELEMENTS) lines.push(`| ${e.id} | ${esc(e.element)} | ${e.personalData} | ${e.classification} | ${e.visibility} |`);
  lines.push('');
  for (const e of DATA_ELEMENTS) {
    lines.push(`## ${e.id} ${e.element}`);
    lines.push('');
    lines.push(`- What it is: ${e.description}`);
    lines.push(`- Personal data: ${e.personalData}`);
    lines.push(`- Classification: ${e.classification}. Condition: ${e.condition}`);
    lines.push(`- Key families: ${e.keyFamilies.length > 0 ? e.keyFamilies.join(', ') : 'none (not stored under an enterprise key family by this branch)'}`);
    lines.push(`- Where stored: ${e.storedWhere}`);
    lines.push(`- Retention: ${e.retention}`);
    lines.push(`- Deletion: ${e.deletion}`);
    lines.push(`- Export: ${e.export}`);
    lines.push(`- Who can read: ${e.whoCanRead}`);
    lines.push(`- Internal-only versus client-visible: ${e.visibility}`);
    lines.push(`- Leaves Forge: ${e.leavesForge}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function renderAssuranceMatrix(): string {
  const lines: string[] = [];
  lines.push('# FirstTry Evidence: enterprise assurance matrix (living, internal)');
  lines.push('');
  lines.push(`Version ${ASSURANCE_MATRIX_VERSION}, ${ASSURANCE_MATRIX_DATE}. Generated from \`src/domain/enterprise/assurance/assuranceMatrix.ts\`; a test compares this file with the rendering, so edit the data, not this file.`);
  lines.push('');
  lines.push('Rows reference the r64 enterprise assurance matrix by ID (EA-xx). A status here is a claim about evidence in THIS repository: MET_WITH_EVIDENCE appears only where a test or a file listed in the row exists and a test checks that it does.');
  lines.push('');
  lines.push(CLAIMS_NOT_MADE);
  lines.push('');
  lines.push('## Status labels');
  lines.push('');
  lines.push('| Label | Meaning |');
  lines.push('|---|---|');
  lines.push('| MET_WITH_EVIDENCE | A test or file in this repository proves it (each evidence entry is checked to exist). |');
  lines.push('| DOC_SUPPORTED | Supported only by a document outside the repository; not proven here. |');
  lines.push('| PARTIAL | Some of the requirement is proven; the gap is named. |');
  lines.push('| NOT_MET | No evidence; the gap is named. |');
  lines.push('| NOT_ASSESSED | Not examined by this lane. |');
  lines.push('| NOT_APPLICABLE | Does not apply to this architecture (reason given). |');
  lines.push('');
  const counts = countBy(MATRIX_ROWS, (r) => r.status);
  lines.push('## Summary');
  lines.push('');
  lines.push(`${MATRIX_ROWS.length} rows. ${summary(counts, MATRIX_STATUSES)}.`);
  lines.push('');
  for (const [tier, name] of [['MM', 'Marketplace mandatory'], ['ER', 'Enterprise readiness (internal)'], ['FC', 'Formal certification criteria (none is met or claimed)']] as const) {
    lines.push(`## ${name}`);
    lines.push('');
    lines.push('| ID | Requirement | r64 status | Status here | Evidence | Note | Owner dependency |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const r of MATRIX_ROWS.filter((x) => x.tier === tier)) {
      const ev = r.evidence.length > 0 ? r.evidence.map((e) => (e.marker ? `\`${e.path}\` ("${e.marker}")` : `\`${e.path}\``)).join('; ') : 'none';
      lines.push(`| ${r.id} | ${esc(r.title)} | ${r.r64Status} | ${r.status} | ${esc(ev)} | ${esc(r.note)} | ${esc(r.ownerDependency)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
