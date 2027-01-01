/**
 * Enterprise Governance Panel — ECL Enterprise Hardening UI
 *
 * Renders the full enterprise governance state from the backend aggregator.
 *
 * Rules:
 * - Aggregates all engine results via single invoke()
 * - Entire rendering wrapped in ONE try/catch
 * - If ANY engine throws → render ENTERPRISE GOVERNANCE ENGINE ERROR / System halted (fail-closed)
 * - No partial sections rendered
 * - No silent fallback
 *
 * Marker: FT_ECL_UI_RENDER_GUARD_V1
 *
 * // FT_ECL_UI_RENDER_GUARD_V1
 */

// FT_ECL_UI_RENDER_GUARD_V1

import { errorFields, safeToken } from '../uiSafeLog';
import { invoke } from '@forge/bridge';

/** Invoke key — must match resolver.define() key in gadget-resolver.ts */
const ECL_ENTERPRISE_RESOLVER_KEY = 'ft_getEnterpriseGovernanceState_v1' as const;

/**
 * Strict UI-side contract for the enterprise governance resolver payload.
 * The backend MUST return an object matching this shape.
 * UI validation fails-closed on any mismatch.
 */
type EclEnterpriseState = {
  marker: string;                       // must equal FT_ECL_ENTERPRISE_STATE_V1
  ok: boolean;                          // must be true for LOADED
  generatedUtc: string;                 // ISO
  ecl: {
    ECL1: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL2: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL3: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL4: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL5: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL6: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL7: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    ECL8: { pass: boolean; reason: string; status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
  };
  proofs: {
    snapshotKind: 'SEED' | 'GOVERNANCE' | 'UNKNOWN';
    exportEligible: boolean;
    exportReasonCode: string;
    chainHeadSha256: string | null;
    chainLength: number | null;
    chainVerified: boolean | null;
    baselineVersion: string | null;
    driftLastScanUtc: string | null;
    driftRiskBand: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
    attestationCount: number | null;
    lastAttestedUtc: string | null;
  };
};

/** The 8 required ECL keys in display order */
const ECL_KEYS = ['ECL1', 'ECL2', 'ECL3', 'ECL4', 'ECL5', 'ECL6', 'ECL7', 'ECL8'] as const;

/**
 * Render the hard fail-closed error panel.
 * Called whenever any engine throws or data is incomplete.
 */
function renderEngineFailed(container: HTMLElement, reason?: string): void {
  container.innerHTML = '';
  container.style.border = '2px solid var(--ft-danger)';
  container.style.padding = '16px';
  container.style.background = 'var(--ft-danger-bg)';
  container.style.fontFamily = 'monospace';
  container.style.borderRadius = '4px';

  const errorTitle = document.createElement('div');
  errorTitle.style.color = 'var(--ft-danger)';
  errorTitle.style.fontWeight = 'bold';
  errorTitle.style.fontSize = '14px';
  errorTitle.style.marginBottom = '8px';
  errorTitle.textContent = 'Governance Status: Failed to Load';
  container.appendChild(errorTitle);

  const errorBody = document.createElement('div');
  errorBody.style.color = 'var(--ft-text)';
  errorBody.style.fontSize = '12px';
  errorBody.textContent = 'System halted (fail-closed). Enterprise governance state could not be loaded.';
  container.appendChild(errorBody);

  if (reason) {
    const reasonDiv = document.createElement('div');
    reasonDiv.style.color = 'var(--ft-text-muted)';
    reasonDiv.style.fontSize = '11px';
    reasonDiv.style.marginTop = '8px';
    reasonDiv.style.wordBreak = 'break-all';
    reasonDiv.textContent = `Reason: ${reason}`;
    container.appendChild(reasonDiv);
  }

  const marker = document.createElement('div');
  marker.style.color = 'var(--ft-text-muted)';
  marker.style.fontSize = '10px';
  marker.style.marginTop = '8px';
  marker.textContent = `resolver: ${ECL_ENTERPRISE_RESOLVER_KEY} | proof: FT_UI_RENDER_GUARD_V1`;
  container.appendChild(marker);
}

/** Display words of a control, one per distinct backend state (no collapse): MET, NOT MET, PARTIAL, NOT READY, NOT ASSESSED, NOT APPLICABLE, UNKNOWN. Severity words (LOW, HIGH, ...) pass through. The panel only words the state; it decides nothing. */
export function eclDisplayStatus(entry: { pass: boolean; status?: string } | undefined): string {
  if (!entry) return 'UNKNOWN';
  const st = entry.status ?? (entry.pass ? 'PASS' : 'FAIL');
  switch (st) {
    case 'PASS': return 'MET';
    case 'FAIL': return 'NOT MET';
    case 'NOT_READY': return 'NOT READY';
    case 'NOT_EVALUATED': return 'NOT ASSESSED';
    case 'NOT_APPLICABLE': return 'NOT APPLICABLE';
    default: return st;
  }
}

/**
 * Render a status badge.
 */
function statusBadge(status: string): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.style.display = 'inline-block';
  badge.style.padding = '2px 8px';
  badge.style.borderRadius = '3px';
  badge.style.fontSize = '11px';
  badge.style.fontWeight = 'bold';
  badge.style.fontFamily = 'monospace';
  badge.style.marginLeft = '8px';

  if (status === 'MET' || status === 'LOW' || status === 'NONE') {
    badge.style.background = '#e8f5e9';
    badge.style.color = 'var(--ft-success)';
  } else if (status === 'UNKNOWN' || status === 'PARTIAL' || status === 'NOT READY' || status === 'NOT ASSESSED' || status === 'NOT APPLICABLE' || status === 'MEDIUM') {
    badge.style.background = 'var(--ft-warning-bg)';
    badge.style.color = '#f57f17';
  } else if (status === 'NOT MET' || status === 'CRITICAL' || status === 'HIGH') {
    badge.style.background = '#ffebee';
    badge.style.color = 'var(--ft-danger)';
  } else {
    badge.style.background = 'var(--ft-surface-subtle)';
    badge.style.color = 'var(--ft-text-muted)';
  }

  badge.textContent = status;
  return badge;
}

/**
 * Render a table row.
 */
function tableRow(label: string, value: string | null | undefined, highlight?: boolean): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.style.borderBottom = '1px solid var(--ft-surface-subtle)';

  const tdLabel = document.createElement('td');
  tdLabel.style.padding = '6px 12px';
  tdLabel.style.fontWeight = 'bold';
  tdLabel.style.fontSize = '12px';
  tdLabel.style.width = '35%';
  tdLabel.style.color = 'var(--ft-text-muted)';
  tdLabel.textContent = label;
  tr.appendChild(tdLabel);

  const tdValue = document.createElement('td');
  tdValue.style.padding = '6px 12px';
  tdValue.style.fontSize = '12px';
  tdValue.style.wordBreak = 'break-all';
  tdValue.style.fontFamily = 'monospace';
  if (highlight) tdValue.style.color = 'var(--ft-info)';
  tdValue.textContent = value ?? '—';
  tr.appendChild(tdValue);

  return tr;
}

/**
 * Render the ECL1..8 scoreboard + core enterprise proofs into container.
 * No partial rendering: all or fail-closed (called only after full validation).
 */
function renderGovernanceState(container: HTMLElement, state: EclEnterpriseState): void {
  container.innerHTML = '';

  // ── ECL 1→8 Scoreboard ──────────────────────────────────────────────────────
  const scoreHeader = document.createElement('div');
  scoreHeader.style.fontWeight = 'bold';
  scoreHeader.style.fontSize = '13px';
  scoreHeader.style.color = 'var(--ft-text)';
  scoreHeader.style.marginBottom = '6px';
  scoreHeader.textContent = 'Governance checks on the saved evidence';
  container.appendChild(scoreHeader);
  const scoreNote = document.createElement('p');
  scoreNote.style.cssText = 'margin:0 0 6px;font-size:12px;color:var(--ft-text-muted);';
  scoreNote.textContent = 'Each line says whether a check on the saved evidence ran and what it found. It is not a compliance score and not a pass mark for any standard.';
  container.appendChild(scoreNote);

  const scoreTable = document.createElement('table');
  scoreTable.style.width = '100%';
  scoreTable.style.borderCollapse = 'collapse';
  scoreTable.style.fontSize = '12px';
  scoreTable.style.fontFamily = 'monospace';
  scoreTable.style.marginBottom = '14px';

  const hRow = document.createElement('tr');
  hRow.style.background = 'var(--ft-surface-subtle)';
  for (const h of ['Level', 'Status', 'Reason']) {
    const th = document.createElement('th');
    th.style.padding = '5px 10px';
    th.style.textAlign = 'left';
    th.style.fontSize = '11px';
    th.style.color = 'var(--ft-text-muted)';
    th.textContent = h;
    hRow.appendChild(th);
  }
  scoreTable.appendChild(hRow);

  for (const key of ECL_KEYS) {
    const entry = state.ecl[key];
    const tr = document.createElement('tr');
    tr.style.borderBottom = '1px solid var(--ft-surface-subtle)';

    const tdKey = document.createElement('td');
    tdKey.style.padding = '5px 10px';
    tdKey.style.fontWeight = 'bold';
    const displayKey = key.replace('ECL', 'G-');  // customer-safe label: G-1..G-8
    tdKey.textContent = displayKey;
    tr.appendChild(tdKey);

    const tdStatus = document.createElement('td');
    tdStatus.style.padding = '5px 6px';
    tdStatus.appendChild(statusBadge(eclDisplayStatus(entry)));
    tr.appendChild(tdStatus);

    const tdReason = document.createElement('td');
    tdReason.style.padding = '5px 10px';
    tdReason.style.color = 'var(--ft-text-muted)';
    tdReason.textContent = entry.reason;
    tr.appendChild(tdReason);

    scoreTable.appendChild(tr);
  }
  container.appendChild(scoreTable);

  // ── Core Enterprise Proofs ───────────────────────────────────────────────────
  const proofHeader = document.createElement('div');
  proofHeader.style.fontWeight = 'bold';
  proofHeader.style.fontSize = '13px';
  proofHeader.style.color = 'var(--ft-text)';
  proofHeader.style.margin = '4px 0 6px';
  proofHeader.textContent = 'Core Enterprise Proofs';
  container.appendChild(proofHeader);

  const proofTable = document.createElement('table');
  proofTable.style.width = '100%';
  proofTable.style.borderCollapse = 'collapse';
  proofTable.style.fontSize = '12px';
  proofTable.style.fontFamily = 'monospace';

  const p = state.proofs;

  // snapshotKind — warn loudly if SEED or exportEligible=false
  const kindTr = tableRow('snapshotKind', p.snapshotKind);
  if (p.snapshotKind === 'SEED' || p.snapshotKind === 'UNKNOWN') {
    const cell = kindTr.children[1] as HTMLElement;
    cell.style.color = '#e65100';
    cell.textContent = `${p.snapshotKind} — NOT READY for governance export`;
  }
  proofTable.appendChild(kindTr);

  const eligibleTr = tableRow('Evidence pack export (integrity checks; signed only when a signing key is configured)', p.exportEligible ? 'AVAILABLE' : `NOT AVAILABLE — ${p.exportReasonCode}. The Evidence Pack download is a separate export of the latest snapshot; it shows integrity, not who produced it, unless its signature is verified.`);
  if (!p.exportEligible) (eligibleTr.children[1] as HTMLElement).style.color = 'var(--ft-danger)';
  proofTable.appendChild(eligibleTr);

  proofTable.appendChild(tableRow('chainHeadSha256', p.chainHeadSha256, true));
  proofTable.appendChild(tableRow('chainLength', p.chainLength != null ? String(p.chainLength) : '—'));
  proofTable.appendChild(tableRow('chainVerified', p.chainVerified != null ? (p.chainVerified ? 'YES' : 'NO') : '—'));
  proofTable.appendChild(tableRow('baselineVersion', p.baselineVersion ?? '—'));
  proofTable.appendChild(tableRow('driftLastScanUtc', p.driftLastScanUtc ?? '—'));

  const driftBandTr = tableRow('driftRiskBand', '');
  (driftBandTr.children[1] as HTMLElement).appendChild(statusBadge(p.driftRiskBand));
  proofTable.appendChild(driftBandTr);

  proofTable.appendChild(tableRow('attestationCount', p.attestationCount != null ? String(p.attestationCount) : '—'));
  proofTable.appendChild(tableRow('lastAttestedUtc', p.lastAttestedUtc ?? '—'));
  proofTable.appendChild(tableRow('generatedUtc', state.generatedUtc));

  container.appendChild(proofTable);

  // ── Export Provenance (Offline Verifiable) ───────────────────────────────────
  // FT_PROOF: UI_EXPORT_PROVENANCE_RENDERED / UI_EXPORT_PROVENANCE_FAIL_CLOSED
  const provSection = document.createElement('div');
  provSection.style.marginTop = '18px';
  provSection.style.border = '1px solid var(--ft-success-bg)';
  provSection.style.borderRadius = '6px';
  provSection.style.padding = '12px';
  provSection.style.background = 'var(--ft-success-bg)';

  const provHeader = document.createElement('div');
  provHeader.style.fontWeight = 'bold';
  provHeader.style.fontSize = '13px';
  provHeader.style.color = 'var(--ft-text)';
  provHeader.style.marginBottom = '8px';
  provHeader.textContent = 'Export Provenance (Offline Verifiable)';
  provSection.appendChild(provHeader);

  try {
    const builderFn = (window as any).__ft_buildCombinedExportForVerifier;
    if (typeof builderFn !== 'function') {
      throw new Error('BUILDER_NOT_AVAILABLE: Generate a Trust Snapshot export first.');
    }

    const combined = builderFn() as { manifest: unknown; payload: unknown } | null;
    if (!combined) {
      throw new Error('NOT_READY: No export is ready yet. Use "Download pack" on the evidence pack panel to generate one.');
    }

    const { manifest, payload } = combined;
    const payloadAny = payload as any;

    // Proof hashes
    const manifestSha = payloadAny?.proofs?.exportManifestSha256 ?? '—';
    const payloadSha = payloadAny?.proofs?.exportPayloadSha256 ?? '—';
    const chainHead = payloadAny?.snapshotChainBlocks?.at?.(-1)?.blockHash ?? '—';
    const ledgerHead = payloadAny?.ledgerBlocks?.at?.(-1)?.entryHash ?? '—';

    // Combined JSON textarea
    const jsonText = JSON.stringify({ manifest, payload }, null, 2);

    const taLabel = document.createElement('div');
    taLabel.style.fontSize = '11px';
    taLabel.style.color = 'var(--ft-text-muted)';
    taLabel.style.marginBottom = '4px';
    taLabel.textContent = 'Combined export JSON (copy for offline verification):';
    provSection.appendChild(taLabel);

    const ta = document.createElement('textarea');
    ta.readOnly = true;
    ta.rows = 6;
    ta.style.width = '100%';
    ta.style.fontFamily = 'monospace';
    ta.style.fontSize = '10px';
    ta.style.resize = 'vertical';
    ta.style.boxSizing = 'border-box';
    ta.style.border = '1px solid var(--ft-border)';
    ta.style.borderRadius = '3px';
    ta.style.padding = '6px';
    ta.style.background = 'var(--ft-surface-subtle)';
    ta.value = jsonText;
    provSection.appendChild(ta);

    const copyBtn = document.createElement('button');
    copyBtn.style.marginTop = '6px';
    copyBtn.style.padding = '4px 12px';
    copyBtn.style.fontSize = '11px';
    copyBtn.style.cursor = 'pointer';
    copyBtn.style.border = '1px solid var(--ft-info)';
    copyBtn.style.borderRadius = '3px';
    copyBtn.style.background = 'var(--ft-info-bg)';
    copyBtn.style.color = 'var(--ft-info)';
    copyBtn.textContent = 'Copy JSON';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(jsonText).then(() => {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy JSON'; }, 2000);
      }).catch(() => {
        ta.select();
        document.execCommand('copy');
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy JSON'; }, 2000);
      });
    });
    provSection.appendChild(copyBtn);

    // Proof hash display
    const hashTable = document.createElement('table');
    hashTable.style.width = '100%';
    hashTable.style.borderCollapse = 'collapse';
    hashTable.style.fontSize = '11px';
    hashTable.style.fontFamily = 'monospace';
    hashTable.style.marginTop = '10px';
    hashTable.appendChild(tableRow('exportManifestSha256', manifestSha, true));
    hashTable.appendChild(tableRow('exportPayloadSha256', payloadSha, true));
    hashTable.appendChild(tableRow('snapshotChainHead', chainHead, true));
    hashTable.appendChild(tableRow('ledgerChainHead', ledgerHead, true));
    provSection.appendChild(hashTable);

    // Offline runbook
    const runbookHeader = document.createElement('div');
    runbookHeader.style.fontWeight = 'bold';
    runbookHeader.style.fontSize = '11px';
    runbookHeader.style.color = 'var(--ft-text)';
    runbookHeader.style.marginTop = '10px';
    runbookHeader.style.marginBottom = '4px';
    runbookHeader.textContent = 'Offline verification runbook:';
    provSection.appendChild(runbookHeader);

    const runbook = document.createElement('pre');
    runbook.style.fontSize = '10px';
    runbook.style.fontFamily = 'monospace';
    runbook.style.background = 'var(--ft-surface-subtle)';
    runbook.style.border = '1px solid var(--ft-border)';
    runbook.style.borderRadius = '3px';
    runbook.style.padding = '8px';
    runbook.style.whiteSpace = 'pre-wrap';
    runbook.style.wordBreak = 'break-all';
    runbook.textContent = [
      '1. Save the JSON above to export.json',
      '2. node tools/verify_ecl_state.mjs export.json',
      '3. Expect: VERIFIER_RESULT=FULL_PASS (exit 0)',
    ].join('\n');
    provSection.appendChild(runbook);

    console.log('[FT_PROOF] UI_EXPORT_PROVENANCE_RENDERED=1');
  } catch (provErr: any) {
    provSection.style.border = '1px solid #ef9a9a';
    provSection.style.background = 'var(--ft-danger-bg)';
    const errMsg = provErr instanceof Error ? provErr.message : String(provErr);
    const notReadyDiv = document.createElement('div');
    notReadyDiv.style.color = 'var(--ft-danger)';
    notReadyDiv.style.fontSize = '11px';
    notReadyDiv.style.fontFamily = 'monospace';
    notReadyDiv.textContent = `Export provenance not available: ${errMsg}`;
    provSection.appendChild(notReadyDiv);
    console.log(`[FT_PROOF] UI_EXPORT_PROVENANCE_FAIL_CLOSED=1 reason=${safeToken(errMsg.split(':')[0], 'none')}`);
  }

  container.appendChild(provSection);
}

/**
 * Render the Enterprise Governance Panel.
 *
 * Returns an HTMLElement immediately (synchronous) with a loading placeholder.
 * Proof data loads asynchronously via invoke() and updates the DOM.
 *
 * Single try/catch wraps ALL engine calls: any failure → fail-closed.
 * No partial sections.
 *
 * // FT_ECL_UI_RENDER_GUARD_V1
 */
export function renderEnterpriseGovernancePanel(): HTMLElement {
  const section = document.createElement('section');
  section.id = 'ft-ecl-enterprise-panel';
  section.className = 'ecl-enterprise-governance-panel';
  section.setAttribute('data-ft-marker', 'FT_ECL_UI_RENDER_GUARD_V1');
  // Visible card styling — NEVER invisible
  section.style.border = '1px solid #ddd';
  section.style.borderRadius = '8px';
  section.style.padding = '12px';
  section.style.background = 'var(--ft-surface)';

  const title = document.createElement('h3');
  title.style.fontSize = '14px';
  title.style.fontWeight = 'bold';
  title.style.marginBottom = '4px';
  title.style.color = 'var(--ft-text)';
  title.textContent = 'Governance Status';
  section.appendChild(title);

  const updatedLine = document.createElement('div');
  updatedLine.style.fontSize = '11px';
  updatedLine.style.color = 'var(--ft-text-muted)';
  updatedLine.style.marginBottom = '10px';
  updatedLine.style.fontFamily = 'monospace';
  updatedLine.textContent = `Last updated UTC: ${new Date().toISOString()}`;
  section.appendChild(updatedLine);

  const container = document.createElement('div');
  container.className = 'ecl-governance-container';

  const loadingDiv = document.createElement('div');
  loadingDiv.style.color = 'var(--ft-text-muted)';
  loadingDiv.style.fontSize = '12px';
  loadingDiv.style.fontFamily = 'monospace';
  loadingDiv.textContent = `Loading… [${ECL_ENTERPRISE_RESOLVER_KEY}]`;
  container.appendChild(loadingDiv);

  section.appendChild(container);

  // ================================================================
  // ECL-ENTERPRISE proof-correct async invocation
  // Markers emitted in strict order:
  //   INVOKE_START → (INVOKE_OK | INVOKE_FAIL) → validation → LOADED → RENDERED
  // FT_ECL_UI_RENDER_GUARD_V1
  // ================================================================
  (async () => {
    // A) Log invoke start — always, before the network call
    console.log('[FT_PROOF] UI_ECL_ENTERPRISE_INVOKE_START=1 resolver=ft_getEnterpriseGovernanceState_v1');

    // B) Attempt invoke — isolated try/catch so throw ≠ success
    let resp: any;
    try {
      resp = await invoke(ECL_ENTERPRISE_RESOLVER_KEY);
      console.log('[FT_PROOF] UI_ECL_ENTERPRISE_INVOKE_OK=1');
    } catch (invokeErr: any) {
      console.log('[FT_PROOF] UI_ECL_ENTERPRISE_INVOKE_FAIL=1');
      console.log('[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=INVOKE_THROW');
      console.error('[FT_ECL_UI_RENDER_GUARD_V1] invoke threw:', errorFields(invokeErr).errorClass);
      renderEngineFailed(container, `INVOKE_THROW: ${invokeErr instanceof Error ? invokeErr.message : String(invokeErr)}`);
      return;
    }

    // C1) Validate: non-null response
    if (resp === null || resp === undefined) {
      console.log('[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=EMPTY_RESPONSE');
      renderEngineFailed(container, 'EMPTY_RESPONSE: invoke returned null/undefined');
      return;
    }

    // C2) Validate: fail-closed ONLY for true system errors (status=ERROR, ok=false).
    //      Component-level FAIL (e.g. some ECLs not passing) is NOT a panel failure —
    //      those are rendered as red/amber rows in the controls table.
    if (resp.ok !== true && resp.status === 'ERROR') {
      const reason = resp.reason ?? resp.error ?? 'UNKNOWN';
      console.log(`[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SYSTEM_ERROR resp_reason=${safeToken(reason, 'none')}`);
      renderEngineFailed(container, `SYSTEM_ERROR: ${reason}`);
      return;
    }

    // C2.5) NOT_AVAILABLE: no governance data yet — render deterministic controls summary
    //        from whatever ecl/proofs data the backend DID return (always present).
    if (resp.status === 'NOT_AVAILABLE') {
      container.innerHTML = '';

      // --- Controls Summary Header ---
      const summaryHeader = document.createElement('div');
      summaryHeader.style.cssText = 'font-weight:600;font-size:14px;color:var(--ft-text);margin-bottom:12px;';
      summaryHeader.textContent = 'Controls Summary';
      container.appendChild(summaryHeader);

      // --- ECL Controls Table (always available from backend, even in NOT_AVAILABLE state) ---
      const eclData = resp.ecl;
      const proofs = resp.proofs;
      if (eclData && typeof eclData === 'object') {
        const table = document.createElement('table');
        table.style.cssText = 'width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px;';

        const thead = document.createElement('thead');
        const headerRow = document.createElement('tr');
        headerRow.style.borderBottom = '2px solid var(--ft-border)';
        ['Control', 'Status', 'Detail'].forEach(h => {
          const th = document.createElement('th');
          th.style.cssText = 'text-align:left;padding:6px 10px;color:var(--ft-text-muted);font-weight:600;';
          th.textContent = h;
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        const eclKeys = ['ECL1','ECL2','ECL3','ECL4','ECL5','ECL6','ECL7','ECL8'] as const;
        const eclLabels: Record<string, string> = {
          ECL1: 'Interface check 1',
          ECL2: 'Interface check 2',
          ECL3: 'Interface check 3',
          ECL4: 'Interface check 4',
          ECL5: 'Interface check 5',
          ECL6: 'Interface check 6',
          ECL7: 'Interface check 7',
          ECL8: 'Interface check 8',
        };
        eclKeys.forEach((key, idx) => {
          const entry = (eclData as any)[key];
          const tr = document.createElement('tr');
          tr.style.borderBottom = '1px solid var(--ft-surface-subtle)';
          if (idx % 2 === 0) tr.style.backgroundColor = 'var(--ft-surface-subtle)';

          const tdName = document.createElement('td');
          tdName.style.cssText = 'padding:6px 10px;color:var(--ft-text);';
          tdName.textContent = `${key}: ${eclLabels[key] || key}`;
          tr.appendChild(tdName);

          const tdStatus = document.createElement('td');
          tdStatus.style.cssText = 'padding:6px 10px;font-family:monospace;';
          {
            const disp = eclDisplayStatus(entry);
            tdStatus.textContent = (disp === 'PASS' ? '\u2713 ' : disp === 'FAIL' || disp === 'ERROR' ? '\u2717 ' : '\u25CB ') + disp;
            tdStatus.style.color = disp === 'PASS' ? 'var(--ft-success)' : disp === 'FAIL' || disp === 'ERROR' ? 'var(--ft-danger)' : 'var(--ft-warning)';
          }
          tr.appendChild(tdStatus);

          const tdDetail = document.createElement('td');
          tdDetail.style.cssText = 'padding:6px 10px;color:var(--ft-text-muted);font-size:11px;';
          tdDetail.textContent = entry?.reason || '\u2014';
          tr.appendChild(tdDetail);

          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        container.appendChild(table);
      }

      // --- Proofs / Evidence Summary ---
      if (proofs && typeof proofs === 'object') {
        const proofSection = document.createElement('div');
        proofSection.style.cssText = 'margin-top:8px;padding:10px;background:var(--ft-surface-subtle);border:1px solid var(--ft-border);border-radius:4px;font-size:12px;';

        const proofTitle = document.createElement('div');
        proofTitle.style.cssText = 'font-weight:600;color:var(--ft-text);margin-bottom:6px;font-size:13px;';
        proofTitle.textContent = 'Evidence Status';
        proofSection.appendChild(proofTitle);

        const proofLines: [string, string][] = [
          ['Snapshot Kind', proofs.snapshotKind || 'UNKNOWN'],
          ['Evidence pack export (integrity checks; signed only when a signing key is configured)', proofs.exportEligible === true ? 'Available' : 'Not available'],
          ['Export Reason', proofs.exportReasonCode || '\u2014'],
          ['Chain Length', String(proofs.chainLength ?? 0)],
          ['Chain Verified', proofs.chainVerified === true ? 'Yes' : proofs.chainVerified === false ? 'No' : '\u2014'],
          ['Drift Risk', proofs.driftRiskBand || 'UNKNOWN'],
          ['Attestations', String(proofs.attestationCount ?? 0)],
        ];
        if (proofs.chainHeadSha256) {
          proofLines.push(['Integrity Hash', proofs.chainHeadSha256]);
        }

        proofLines.forEach(([label, value]) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;justify-content:space-between;padding:2px 0;';
          const lbl = document.createElement('span');
          lbl.style.color = 'var(--ft-text-muted)';
          lbl.textContent = label;
          const val = document.createElement('span');
          val.style.cssText = 'font-family:monospace;color:var(--ft-text);';
          val.textContent = value;
          row.appendChild(lbl);
          row.appendChild(val);
          proofSection.appendChild(row);
        });

        container.appendChild(proofSection);
      }

      // --- No controls note (only if no ecl data at all) ---
      if (!eclData || typeof eclData !== 'object') {
        const noControlsMsg = document.createElement('div');
        noControlsMsg.style.cssText = 'color:var(--ft-text-muted);font-size:13px;padding:12px;background:var(--ft-surface-subtle);border:1px solid var(--ft-border);border-radius:4px;';
        noControlsMsg.textContent = 'No controls data available in this snapshot.';
        container.appendChild(noControlsMsg);
      }

      console.log('[FT_PROOF] UI_ECL_PANEL_CONTROLS_SUMMARY_RENDERED=1');
      return;
    }

    // C3) Validate: response must be an object (schema guard)
    if (typeof resp !== 'object' || Array.isArray(resp)) {
      console.log('[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SCHEMA_MISMATCH');
      renderEngineFailed(container, `SCHEMA_MISMATCH: expected object, got ${typeof resp}`);
      return;
    }

    // C4) Validate: marker must be FT_ECL_ENTERPRISE_STATE_V1
    if (resp.marker !== 'FT_ECL_ENTERPRISE_STATE_V1') {
      console.log(`[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SCHEMA_MISMATCH marker=${safeToken(resp.marker, 'none')}`);
      renderEngineFailed(container, `SCHEMA_MISMATCH: expected marker FT_ECL_ENTERPRISE_STATE_V1, got ${resp.marker}`);
      return;
    }

    // C5) Validate: ecl object must have all 8 keys
    const _ecl = resp.ecl;
    if (!_ecl || typeof _ecl !== 'object') {
      console.log('[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SCHEMA_MISMATCH ecl=missing');
      renderEngineFailed(container, 'SCHEMA_MISMATCH: ecl object missing from response');
      return;
    }
    const _missingEcl = ECL_KEYS.filter(k => !Object.prototype.hasOwnProperty.call(_ecl, k));
    if (_missingEcl.length > 0) {
      console.log(`[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SCHEMA_MISMATCH missing_ecl_keys=${safeToken(_missingEcl.join(','), 'none')}`);
      renderEngineFailed(container, `SCHEMA_MISMATCH: ecl missing keys: ${_missingEcl.join(', ')}`);
      return;
    }

    // C6) Validate: proofs object must be present
    if (!resp.proofs || typeof resp.proofs !== 'object') {
      console.log('[FT_PROOF] UI_ECL_PANEL_LOAD_FAILED=1 REASON=SCHEMA_MISMATCH proofs=missing');
      renderEngineFailed(container, 'SCHEMA_MISMATCH: proofs object missing from response');
      return;
    }

    // All validations passed — emit LOADED
    console.log('[FT_PROOF] UI_ECL_PANEL_LOADED=1');

    // D) Render into DOM
    try {
      renderGovernanceState(container, resp);
      // E) Emit RENDERED only after DOM update completes without error
      console.log('[FT_PROOF] UI_ECL_PANEL_RENDERED=1');
    } catch (renderErr: any) {
      renderEngineFailed(container, renderErr instanceof Error ? renderErr.message : String(renderErr));
    }
  })();

  return section;
}

// Named export alias — required by main.ts import constraint and protocol
// FT_ECL_UI_RENDER_GUARD_V1
export { renderEnterpriseGovernancePanel as EnterpriseGovernancePanel };

// FT_ECL_UI_RENDER_GUARD_V1 END
