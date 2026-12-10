/**
 * Governed WRITE capability C7 "Workflow / workflow scheme / screen changes" (R77). Domain/planning layer ONLY: status BLOCKED_BY_PERMISSION_DECISION (scopes not in manifest.yml; no variant manifest).
 * Definition (design doc section 1, row C7): "Workflow / workflow scheme / screen changes (migration, standardisation) | POST /workflows/create, PUT /workflowscheme/{id}, POST /screens |
 * write:workflow:jira; write:workflow-scheme:jira + 8 read; write:screen:jira + 4 read | CRITICAL: workflow changes affect every issue; draft/publish semantics | Not reversible by FirstTry".
 * This slice implements the two narrowest operations: SCREEN_CREATE (additive: creates a new, unused screen) and WORKFLOW_SCHEME_MAPPING (maps one issue type to an EXISTING workflow in a workflow scheme that NO project uses).
 * A scheme in use by any project is refused: draft/publish semantics are not modelled. `POST /workflows/create` is not implemented. No inverse is offered (design: not reversible by FirstTry); the plan lists manual steps only.
 */
import { createGovernedEngine, hasOnlyKeys, isPlainObject, BLOCKED_BY_PERMISSION_DECISION, safeLabel, type CapabilitySpec, type Effect, type Json, type Normalised, type TargetImage, type TargetItem } from './governedWriteEngine';
import type { PortOutcome } from './writePort';

export const WRITE_CAPABILITY_WORKFLOW_SCREEN = 'WORKFLOW_SCREEN' as const;
export const WRITE_FLAG_WORKFLOW_SCREEN = 'ENTERPRISE_WRITE_WORKFLOW_SCREEN' as const;
export const WORKFLOW_MAX_ITEMS_PER_EXECUTION = 3;
export const WORKFLOW_MAX_ITEMS_PER_DAY = 10;
export interface ScreenView { readonly nameTaken: boolean; readonly screenCount: number }
export interface SchemeMappingView { readonly exists: boolean; readonly name: string; readonly activeProjectCount: number; readonly mappedWorkflow: string | null; readonly workflowExists: boolean; readonly schemeDigest: string }
/** Reads plus exactly two writes. No workflow create/edit/delete, no screen edit/delete method exists. */
export interface WorkflowScreenWritePort {
  readScreens(name: string): Promise<PortOutcome<ScreenView>>;
  createScreen(name: string, description: string, idempotencyKey: string): Promise<PortOutcome<null>>;
  readSchemeMapping(schemeId: string, issueTypeId: string, workflow: string): Promise<PortOutcome<SchemeMappingView>>;
  setSchemeMapping(schemeId: string, issueTypeId: string, workflow: string, idempotencyKey: string): Promise<PortOutcome<null>>;
}
type WChange = { readonly kind: 'SCREEN_CREATE'; readonly name: string; readonly description: string } | { readonly kind: 'WORKFLOW_SCHEME_MAPPING'; readonly schemeId: string; readonly issueTypeId: string; readonly workflow: string };
const asChange = (i: TargetItem): WChange => i.change as unknown as WChange;
export const WORKFLOW_EFFECTS: readonly Effect[] = Object.freeze([
  { code: 'WORKFLOW_AFFECTS_ALL_ISSUES', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'A workflow scheme mapping decides which workflow every issue of that type follows once the scheme is used; this slice only touches schemes that no project uses today.' },
  { code: 'DRAFT_PUBLISH_NOT_MODELLED', status: 'VERIFIED', source: 'CODE', text: 'Schemes in use by any project, and anything needing a draft and a publish step, are refused. A later assignment of the scheme to a project is outside this capability and is NOT covered by this approval.' },
  { code: 'SCREEN_CREATE_ADDITIVE', status: 'UNKNOWN', source: null, text: 'A created screen is unused until an administrator assigns it; whether Jira accepts duplicate names, and the exact name limits, are UNVERIFIED until a hosted run.' },
  { code: 'NO_AUTOMATED_ROLLBACK', status: 'VERIFIED', source: 'DESIGN_R77_S1', text: 'FirstTry offers no inverse for any change here: a screen is removed, or a mapping changed back, by an administrator in Jira. This is not a backup.' },
] as const);
const ID = /^[0-9]{1,10}$/; const NAME = /^[A-Za-z0-9 _.:\-()]{1,100}$/;
export function normaliseWorkflowItem(raw: unknown): { ok: true; item: TargetItem } | { ok: false; code: string } {
  if (!isPlainObject(raw)) return { ok: false, code: 'ITEM_INVALID' };
  if (raw.kind === 'SCREEN_CREATE') {
    if (!hasOnlyKeys(raw, ['kind', 'name', 'description'])) return { ok: false, code: 'ITEM_INVALID' };
    if (typeof raw.name !== 'string' || !NAME.test(raw.name)) return { ok: false, code: 'SCREEN_NAME_INVALID' };
    const description = raw.description === undefined ? '' : raw.description; if (typeof description !== 'string' || description.length > 200 || Array.from(description).some((ch) => ch.charCodeAt(0) <= 0x1f)) return { ok: false, code: 'DESCRIPTION_INVALID' };
    const change: Json = { kind: 'SCREEN_CREATE', name: raw.name, description }; return { ok: true, item: { ref: `screens:site:${raw.name.replace(/ /g, '_')}`, change, label: raw.name } };
  }
  if (raw.kind === 'WORKFLOW_SCHEME_MAPPING') {
    if (!hasOnlyKeys(raw, ['kind', 'schemeId', 'issueTypeId', 'workflow'])) return { ok: false, code: 'ITEM_INVALID' };
    if (typeof raw.schemeId !== 'string' || !ID.test(raw.schemeId)) return { ok: false, code: 'SCHEME_ID_INVALID' };
    if (typeof raw.issueTypeId !== 'string' || !ID.test(raw.issueTypeId)) return { ok: false, code: 'ISSUE_TYPE_INVALID' };
    if (typeof raw.workflow !== 'string' || !NAME.test(raw.workflow)) return { ok: false, code: 'WORKFLOW_NAME_INVALID' };
    const change: Json = { kind: 'WORKFLOW_SCHEME_MAPPING', schemeId: raw.schemeId, issueTypeId: raw.issueTypeId, workflow: raw.workflow };
    return { ok: true, item: { ref: `workflowscheme:${raw.schemeId}:issuetype:${raw.issueTypeId}`, change, label: '' } };
  }
  return { ok: false, code: 'OP_UNSUPPORTED' };
}
const spec: CapabilitySpec<WorkflowScreenWritePort> = {
  capability: WRITE_CAPABILITY_WORKFLOW_SCREEN, keyStem: 'WorkflowScreen', flag: WRITE_FLAG_WORKFLOW_SCREEN, auditPrefix: 'WRITE_WORKFLOW_SCREEN', nounPlural: 'workflow scheme mappings and screens', risk: 'CRITICAL',
  capPerExecution: WORKFLOW_MAX_ITEMS_PER_EXECUTION, capPerDay: WORKFLOW_MAX_ITEMS_PER_DAY, effects: WORKFLOW_EFFECTS,
  scopes: { status: BLOCKED_BY_PERMISSION_DECISION, write: ['write:screen:jira', 'write:workflow-scheme:jira'], read: ['UNVERIFIED_SET: 4 screen and 8 workflow-scheme read scopes, see design doc section 1'], rejectedClassic: ['manage:jira-configuration', 'manage:jira-project'], note: 'Not in manifest.yml; no variant manifest exists. write:workflow:jira (POST /workflows/create) is deliberately not part of this slice.' },
  rollbackStatement: 'No automated reversal exists (design doc: not reversible by FirstTry). The plan lists the manual Jira steps only. This is not a backup of any workflow, scheme or screen.',
  normalise(raw: unknown): Normalised { const items: TargetItem[] = []; for (const r of (raw as { items: readonly unknown[] }).items) { const n = normaliseWorkflowItem(r); if ('code' in n) return { ok: false, code: n.code }; items.push(n.item); } return { ok: true, items }; },
  async read(port, item): Promise<PortOutcome<TargetImage>> {
    const c = asChange(item);
    if (c.kind === 'SCREEN_CREATE') { const r = await port.readScreens(c.name); if (r.status !== 'OK') return r; return { status: 'OK', value: { exists: true, label: 'screens', image: { nameTaken: r.value.nameTaken, screens: r.value.screenCount } } }; }
    const r = await port.readSchemeMapping(c.schemeId, c.issueTypeId, c.workflow); if (r.status !== 'OK') return r; const v = r.value;
    return { status: 'OK', value: { exists: v.exists, label: safeLabel(v.name), image: { activeProjects: v.activeProjectCount, mapped: v.mappedWorkflow, workflowExists: v.workflowExists, schemeDigest: v.schemeDigest } } };
  },
  precondition(item, live): string | null {
    const c = asChange(item);
    if (c.kind === 'SCREEN_CREATE') return (live.image as { nameTaken: boolean }).nameTaken ? 'ALREADY_APPLIED' : null;
    const im = live.image as { activeProjects: number; mapped: string | null; workflowExists: boolean };
    if (im.activeProjects > 0) return 'SCHEME_IN_USE_REFUSED'; if (!im.workflowExists) return 'WORKFLOW_NOT_FOUND'; return im.mapped === c.workflow ? 'ALREADY_APPLIED' : null;
  },
  isApplied(item, live): boolean { const c = asChange(item); return c.kind === 'SCREEN_CREATE' ? (live.image as { nameTaken: boolean }).nameTaken : (live.image as { mapped: string | null }).mapped === c.workflow; },
  apply(port, item, key): Promise<PortOutcome<null>> { const c = asChange(item); return c.kind === 'SCREEN_CREATE' ? port.createScreen(c.name, c.description, key) : port.setSchemeMapping(c.schemeId, c.issueTypeId, c.workflow, key); },
  inverse: () => null,
};
export const workflowScreenEngine = createGovernedEngine(spec);
export { spec as workflowScreenSpec };
