/**
 * Wire contract between the governance UI and the reporting resolvers (R66 integration E). BROWSER-SAFE: types and pure functions only, no Node import, nothing that
 * compiles a schema at load. The UI bundle imports this module; it must stay that way (a test scans the built bundle graph).
 *
 * The server builds the view models (domain/reporting/viewModels.ts runs on the server only) and returns them; the UI renders what arrives and decides nothing.
 * Which state the viewer is in (administrator or not, licensed or not, data present or not) is read from the SERVER RESPONSE, never from a client-side hint.
 */
import type { DashboardViewModel, TileViewModel } from './viewModels';

export const GOVERNANCE_RESOLVERS = Object.freeze({
  dashboard: 'ft_getGovernanceDashboard_v1',
  risks: 'ft_listGovernanceRisks_v1',
  campaigns: 'ft_listGovernanceCampaigns_v1',
  decisions: 'ft_listGovernanceDecisions_v1',
  exceptions: 'ft_listGovernanceExceptions_v1',
  remediation: 'ft_listGovernanceRemediation_v1',
  audit: 'ft_listGovernanceAudit_v1',
  exportOpen: 'ft_exportOpen_v1',
  exportPage: 'ft_exportPage_v1',
} as const);
export type GovernanceListKind = 'risks' | 'campaigns' | 'decisions' | 'exceptions' | 'remediation' | 'audit';
/** Page kind (pagination.ts PageKind) to the resolver key that serves it. */
export const RESOLVER_OF_PAGE_KIND = Object.freeze({
  RISKS: GOVERNANCE_RESOLVERS.risks, CAMPAIGNS: GOVERNANCE_RESOLVERS.campaigns, DECISIONS: GOVERNANCE_RESOLVERS.decisions,
  EXCEPTIONS: GOVERNANCE_RESOLVERS.exceptions, REMEDIATION: GOVERNANCE_RESOLVERS.remediation, AUDIT_HISTORY: GOVERNANCE_RESOLVERS.audit,
} as const);

export interface RetentionDisplay { runId: string; state: string; /** Exactly RETENTION_STATE_TEXT[state]; no other wording is used for a retention state. */ text: string; evidenceAsOfUtc: string | null; ageDays: number | null }
export interface ExportAvailability { available: boolean; runRef: string | null; text: string; /** present only when the read itself failed */ code?: 'READER_FAILED' }
/** What the server states about where each tile's numbers come from. Shown in the UI so real data is never mistaken for a fixture and vice versa. */
export interface DataProvenance { evidence: 'STORED_EVIDENCE'; governanceRecords: 'READER_WIRED' | 'NOT_AVAILABLE'; text: string }

export interface DashboardData { viewModel: DashboardViewModel; retention: RetentionDisplay | null; exportAvailability: ExportAvailability; provenance: DataProvenance }
export type DashboardOk = { ok: true; status: 'OK'; data: DashboardData; generatedAtUtc: string };
export interface PageData { tiles: TileViewModel[]; rowCount: number; nextCursor: string | null; total: number | null }
export type PageOk = { ok: true; status: 'OK'; data: PageData; generatedAtUtc: string };
export interface ServerDenial { ok: false; status: string; reason?: string; debugCode?: string; retryable?: boolean }

export type UiStateCode = 'ADMIN_REQUIRED' | 'LICENSE_REQUIRED' | 'PERMISSION_CHECK_UNAVAILABLE' | 'NOT_AVAILABLE' | 'ERROR';
export const UI_STATE_TEXT: Readonly<Record<UiStateCode, string>> = Object.freeze({
  ADMIN_REQUIRED: 'Jira administrator permission is required to see the governance dashboard.',
  LICENSE_REQUIRED: 'This feature needs an active FirstTry subscription. Stored evidence, collection, export and deletion remain available.',
  PERMISSION_CHECK_UNAVAILABLE: 'Your permission could not be checked right now. Please try again.',
  NOT_AVAILABLE: 'NOT AVAILABLE: the governance dashboard is not available on this site.',
  ERROR: 'The governance dashboard could not be loaded. Please try again.',
});
export type DashboardOutcome = { kind: 'READY'; data: DashboardData } | { kind: 'STATE'; state: UiStateCode; text: string; retryable: boolean };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Maps a resolver response to what the UI shows. The decision comes from the response only; anything not recognised is ERROR (never READY). */
export function interpretDashboardResponse(res: unknown): DashboardOutcome {
  if (!isObj(res)) return { kind: 'STATE', state: 'ERROR', text: UI_STATE_TEXT.ERROR, retryable: true };
  if (res.ok === true) {
    const d = res.data;
    if (res.status === 'OK' && isObj(d) && isObj(d.viewModel) && Array.isArray(d.viewModel.tiles) && isObj(d.exportAvailability) && isObj(d.provenance)) return { kind: 'READY', data: d as unknown as DashboardData };
    return { kind: 'STATE', state: 'ERROR', text: UI_STATE_TEXT.ERROR, retryable: true };
  }
  const st = String(res.status);
  if (st === 'FORBIDDEN') return { kind: 'STATE', state: 'ADMIN_REQUIRED', text: UI_STATE_TEXT.ADMIN_REQUIRED, retryable: false };
  if (st === 'LICENSE_REQUIRED') return { kind: 'STATE', state: 'LICENSE_REQUIRED', text: UI_STATE_TEXT.LICENSE_REQUIRED, retryable: false };
  if (st === 'PERMISSION_CHECK_UNAVAILABLE' || st === 'STALE_AUTHORITY') return { kind: 'STATE', state: 'PERMISSION_CHECK_UNAVAILABLE', text: UI_STATE_TEXT.PERMISSION_CHECK_UNAVAILABLE, retryable: true };
  if (st === 'UNKNOWN_CAPABILITY' || st === 'NOT_AVAILABLE') return { kind: 'STATE', state: 'NOT_AVAILABLE', text: UI_STATE_TEXT.NOT_AVAILABLE, retryable: false };
  // A bridge failure (the key is not registered on this site, or the call threw) and a handler error envelope are both "not available" to the viewer: no detail is shown.
  if (st === 'ERROR') return { kind: 'STATE', state: 'NOT_AVAILABLE', text: UI_STATE_TEXT.NOT_AVAILABLE, retryable: true };
  return { kind: 'STATE', state: 'ERROR', text: UI_STATE_TEXT.ERROR, retryable: true };
}

export type PageOutcome = { kind: 'PAGE'; data: PageData } | { kind: 'STATE'; state: UiStateCode; text: string };
export function interpretPageResponse(res: unknown): PageOutcome {
  if (isObj(res) && res.ok === true && res.status === 'OK' && isObj(res.data) && Array.isArray(res.data.tiles)) return { kind: 'PAGE', data: res.data as unknown as PageData };
  const o = interpretDashboardResponse(res);
  return o.kind === 'STATE' ? { kind: 'STATE', state: o.state, text: o.text } : { kind: 'STATE', state: 'ERROR', text: UI_STATE_TEXT.ERROR };
}
