/**
 * Configuration snapshot panel (R77 snapshot store; owner decision 3). RENDER AND CALL ONLY over four existing keys of the config-snapshots module, all behind the flag ENTERPRISE_SNAPSHOT_COLLECTOR (default OFF; with the flag off
 * every key answers DISABLED and this panel says so): ft_listConfigSnapshots_v1, ft_verifyConfigSnapshot_v1, ft_previewConfigSnapshotRestore_v1 and ft_collectConfigSnapshot_v1. Authority, licence, signature, trust, age, environment,
 * payload integrity and every sentence about them are the server's; this file only shows the server's answer as words and asks for a confirmation before the one action that stores something (collect).
 * NOTHING HERE RESTORES ANYTHING. There is no restore button: the restore capability is BLOCKED_BY_PERMISSION_DECISION (no write scope is held) and the preview is a dry-run that changes nothing in Jira. Nothing is requested until the
 * administrator asks; no timers; text is always set as text.
 *
 * Visible states of the list area (data-ft-state): IDLE, LOADING, DISABLED (flag off), EMPTY, READY, LICENCE, UNAUTHORISED, ERROR (with retry).
 * Result of verify / preview / collect (data-ft-result-state): IDLE, WORKING, VERIFIED, NOT_VERIFIED, REFUSED, PREVIEW, DONE, ERROR. A preview shows its overall word (NOT_COMPARABLE / NO_CHANGE / CHANGES / PARTIAL) and the recovery state word; NOT_COMPARABLE is
 * never worded as "no change". A state is always a word on screen, never colour alone.
 */
import { BTN, BTN_PRIMARY, confirmAction, el, explain, keyHolder, stateOf, str, type GovInvoke } from './common';

export type SnapListState = 'IDLE' | 'LOADING' | 'DISABLED' | 'EMPTY' | 'READY' | 'LICENCE' | 'UNAUTHORISED' | 'ERROR';
const LEAD: Readonly<Record<SnapListState, string>> = { IDLE: '', LOADING: 'Loading: ', DISABLED: 'Switched off: ', EMPTY: 'Nothing here yet: ', READY: '', LICENCE: 'Subscription needed: ', UNAUTHORISED: 'Not available to you: ', ERROR: 'Error: ' };
const LINE_WORD: Readonly<Record<string, string>> = {
  NO_CHANGE: 'No change', MISSING_LIVE: 'Missing in live (a restore would re-create it)', DIFFERS_LIVE: 'Differs from live (a restore never overwrites)', LIVE_ONLY: 'Only in live (a restore never removes)', NOT_COMPARABLE: 'Not comparable',
};
const OVERALL_WORD: Readonly<Record<string, string>> = {
  NOT_COMPARABLE: 'Not comparable: nothing could be compared, so this says nothing about whether anything changed.', NO_CHANGE: 'No change found in anything recorded.', CHANGES: 'Changes found.', PARTIAL: 'Partial: what could be compared matches; the rest could not be compared.',
};
const SNAP_ID = /^snap_[0-9a-f]{8,64}$/;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const isoDay = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 16).replace('T', ' ') + ' UTC' : '');

export function mountSnapshotPanel(host: HTMLElement, invoke: GovInvoke): { load(): void; root: HTMLElement } {
  host.setAttribute('data-ft-snapshot-panel', '1');
  const root = el('section', { id: 'ft-snapshot-panel', 'aria-labelledby': 'ft-snap-title', style: 'margin:12px 0;border:1px solid #8993a4;border-radius:6px;padding:12px 14px;' });
  root.appendChild(el('h3', { id: 'ft-snap-title', style: 'margin:0 0 6px 0;font-size:15px;' }, 'Configuration snapshots: list, verify and restore preview'));
  root.appendChild(el('p', { style: 'font-size:12px;margin:0 0 4px 0;' }, 'A snapshot stores the configuration descriptors (ids and group, role and permission keys: no people) read from this site, so that a later state can be compared with it. FirstTry is not a backup product. Only a snapshot signed by a key you independently trust, from this environment and less than 24 hours old, could ever be restored from, and nothing can be restored from this screen: restoring is not available because the write permission has not been granted. An unsigned snapshot supports a read-only comparison only. The preview changes nothing in Jira.'));
  const status = el('p', { role: 'status', 'aria-live': 'polite', 'data-ft-snap-status': '1', style: 'margin:4px 0;font-size:12px;' });
  const out = el('div', { 'data-ft-state': 'IDLE', 'aria-live': 'polite', 'data-ft-snap-list': '1' });
  const result = el('div', { 'data-ft-result-state': 'IDLE', 'aria-live': 'polite', 'data-ft-snap-result': '1', style: 'margin-top:8px;' });
  const confirmBox = el('div', { 'data-ft-snap-confirm': '1' });
  const keys = keyHolder('snapcollect');

  const setState = (state: SnapListState, text: string, retry?: () => void): void => {
    const p = el('p', { 'data-ft-state': state, role: state === 'LOADING' || state === 'EMPTY' ? 'status' : 'alert', style: 'font-size:12px;margin:6px 0;' }, `${LEAD[state]}${text}`);
    out.setAttribute('data-ft-state', state); out.replaceChildren(p);
    if (retry && state === 'ERROR') { const b = el('button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', () => { setState('LOADING', 'Reading the stored snapshots...'); retry(); }); out.appendChild(b); }
  };
  const setResult = (state: string, nodes: Node[]): void => { result.setAttribute('data-ft-result-state', state); result.replaceChildren(...nodes); };
  const line = (text: string, state = 'ERROR'): void => setResult(state, [el('p', { role: state === 'WORKING' ? 'status' : 'alert', style: 'font-size:12px;margin:4px 0;' }, text)]);

  const refused = (r: any, fallback: string): boolean => {
    if (r && r.ok === false) {
      if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { line(`Subscription needed: ${explain(r, 'This needs an active FirstTry subscription.')}`, 'ERROR'); return true; }
      line(stateOf(r) === 'UNAUTHORISED' ? `Not available to you: ${explain(r, 'Jira administrator permission is required.')}` : `Error: ${explain(r, fallback)}`); return true;
    }
    return false;
  };
  const disabled = (d: any): boolean => { if (d && d.status === 'DISABLED') { line('Switched off: configuration snapshots are switched off for this installation (default). Nothing was read and nothing is kept.', 'ERROR'); return true; } return false; };

  const verify = (id: string): void => {
    setResult('WORKING', [el('p', { role: 'status', style: 'font-size:12px;margin:4px 0;' }, `Verifying ${id}: reading back every stored part...`)]);
    void (async () => {
      let r: any; try { r = await invoke('ft_verifyConfigSnapshot_v1', { snapshotId: id }); } catch { line('Error: the request could not be completed.'); return; }
      if (refused(r, 'The request could not be completed.')) return;
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null; if (!d || disabled(d)) { if (!d) line('Error: the answer could not be read.'); return; }
      const st = d.status === 'VERIFIED' ? 'VERIFIED' : d.status === 'REFUSED' ? 'REFUSED' : d.status === 'NOT_VERIFIED' ? 'NOT_VERIFIED' : 'ERROR';
      const head = st === 'VERIFIED' ? 'Verified' : st === 'REFUSED' ? 'Refused' : st === 'NOT_VERIFIED' ? 'Not verified' : 'Error';
      const nodes: Node[] = [el('h4', { style: 'margin:4px 0;font-size:13px;' }, `${head}: ${id}`)];
      nodes.push(el('p', { 'data-ft-payload': d.payloadVerified === true ? 'VERIFIED' : 'NOT_VERIFIED', style: 'font-size:12px;margin:2px 0;' }, d.payloadVerified === true ? `Stored payload read back and verified in full: ${num(d.payload?.objectsVerified)} objects in ${num(d.payload?.chunks)} parts.` : 'Stored payload NOT verified: it was not read back in full, so it is not a usable backup.'));
      if (typeof d.restoreState === 'string') nodes.push(el('p', { 'data-ft-restore-state': str(d.restoreState, 60), style: 'font-size:12px;margin:2px 0;font-weight:600;' }, `Recovery state: ${str(d.restoreState, 60)}. ${str(d.sentence, 400)}`));
      if (typeof d.code === 'string') nodes.push(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Reason code: ${str(d.code, 80)}${typeof d.detail === 'string' && d.detail ? ` (${str(d.detail, 80)})` : ''}`));
      if (st === 'VERIFIED' && d.evidence) nodes.push(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Signed by a trusted key in good standing (${str(d.evidence.keyStanding, 60)}), environment ${str(d.evidence.environment, 20)}, collected ${isoDay(d.evidence.collectedAtUtc)}.`));
      nodes.push(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Restoring is not available: the write permission has not been granted.'));
      setResult(st, nodes);
    })();
  };

  const preview = (id: string): void => {
    setResult('WORKING', [el('p', { role: 'status', style: 'font-size:12px;margin:4px 0;' }, `Previewing ${id}: reading the stored payload and the current configuration (read-only)...`)]);
    void (async () => {
      let r: any; try { r = await invoke('ft_previewConfigSnapshotRestore_v1', { snapshotId: id }); } catch { line('Error: the request could not be completed.'); return; }
      if (refused(r, 'The request could not be completed.')) return;
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null; if (!d || disabled(d)) { if (!d) line('Error: the answer could not be read.'); return; }
      if (d.status === 'REFUSED') { setResult('REFUSED', [el('h4', { style: 'margin:4px 0;font-size:13px;' }, `Preview refused: ${id}`), el('p', { 'data-ft-restore-state': str(d.restoreState, 60), style: 'font-size:12px;margin:2px 0;font-weight:600;' }, `Recovery state: ${str(d.restoreState, 60)}. ${str(d.sentence, 400)}`), el('p', { style: 'font-size:12px;margin:2px 0;' }, `Reason code: ${str(d.code, 80)}${typeof d.detail === 'string' && d.detail ? ` (${str(d.detail, 80)})` : ''}`)]); return; }
      if (d.status !== 'PREVIEW') { line('Error: the answer could not be read.'); return; }
      const nodes: Node[] = [el('h4', { style: 'margin:4px 0;font-size:13px;' }, `Restore preview (dry run): ${id}`)];
      nodes.push(el('p', { 'data-ft-overall': str(d.overall, 30), style: 'font-size:12px;margin:2px 0;font-weight:600;' }, `Overall: ${OVERALL_WORD[String(d.overall)] ?? str(d.overall, 60)}`));
      nodes.push(el('p', { 'data-ft-restore-state': str(d.restoreState, 60), style: 'font-size:12px;margin:2px 0;' }, `Recovery state: ${str(d.restoreState, 60)}. ${str(d.sentence, 400)}`));
      nodes.push(el('p', { style: 'font-size:12px;margin:2px 0;' }, `Comparison label: ${str(d.comparisonProvenance, 60)}. Collected ${isoDay(d.collectedAtUtc)}, environment ${str(d.environment, 20)}. Nothing was changed; restoring is not available: the write permission has not been granted.`));
      const ds = Array.isArray(d.datasets) ? d.datasets : [];
      if (ds.length > 0) {
        const ul = el('ul', { 'data-ft-preview-datasets': '1', style: 'font-size:12px;margin:4px 0;padding-left:18px;' });
        for (const x of ds.slice(0, 25)) ul.appendChild(el('li', {}, `${str(x.datasetId, 40)}: ${x.comparable === true ? 'compared' : `Not comparable (${str(x.reason, 60)})`}; snapshot ${str(x.snapshotCoverage, 20)}, live ${str(x.liveCoverage, 20)}`));
        nodes.push(ul);
      }
      const ls = Array.isArray(d.lines) ? d.lines : [];
      if (ls.length > 0) {
        const ul = el('ul', { 'data-ft-preview-lines': '1', style: 'font-size:12px;margin:4px 0;padding-left:18px;' });
        for (const x of ls.slice(0, 50)) ul.appendChild(el('li', { 'data-ft-line': str(x.status, 20) }, `${LINE_WORD[String(x.status)] ?? str(x.status, 30)}: ${str(x.ref, 120)}`));
        nodes.push(ul);
        if (d.linesTruncated === true || ls.length > 50) nodes.push(el('p', { style: 'font-size:12px;margin:2px 0;' }, 'Only the first entries are shown.'));
      }
      setResult('PREVIEW', nodes);
    })();
  };

  const renderList = (entries: any[], extra: string): void => {
    out.setAttribute('data-ft-state', 'READY'); out.replaceChildren();
    const ul = el('ul', { 'data-ft-snapshots': '1', style: 'font-size:13px;margin:4px 0;padding-left:18px;' });
    for (const e of entries.slice(0, 50)) {
      const id = typeof e.snapshotId === 'string' && SNAP_ID.test(e.snapshotId) ? e.snapshotId : null; if (!id) continue;
      const li = el('li', { 'data-ft-snapshot-id': id, style: 'margin:4px 0;' });
      const label = e.provenance === 'SIGNED' ? 'Signed (not yet verified)' : 'Unsigned: comparison only';
      li.appendChild(el('span', {}, `${id.slice(0, 13)}... collected ${isoDay(e.collectedAtUtc)}. ${label}. `));
      const v = el('button', { type: 'button', style: BTN, 'aria-label': `Verify snapshot ${id}` }, 'Verify'); v.addEventListener('click', () => verify(id));
      const p = el('button', { type: 'button', style: BTN, 'aria-label': `Preview restore of snapshot ${id}` }, 'Preview restore'); p.addEventListener('click', () => preview(id));
      li.append(v, p); ul.appendChild(li);
    }
    out.appendChild(ul);
    if (extra) out.appendChild(el('p', { style: 'font-size:12px;margin:2px 0;' }, extra));
  };

  const load = (): void => {
    const again = (): void => { load(); };
    setState('LOADING', 'Reading the stored snapshots...'); status.textContent = '';
    void (async () => {
      let r: any; try { r = await invoke('ft_listConfigSnapshots_v1', {}); } catch { setState('ERROR', 'The request could not be completed.', again); return; }
      if (r && r.ok === false) {
        if (r.code === 'LICENSE_REQUIRED' || r.status === 'LICENSE_REQUIRED') { setState('LICENCE', explain(r, 'This needs an active FirstTry subscription. What is already stored stays readable.')); return; }
        if (stateOf(r) === 'UNAUTHORISED') setState('UNAUTHORISED', explain(r, 'Jira administrator permission is required.')); else setState('ERROR', explain(r, 'The request could not be completed.'), again);
        return;
      }
      const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null;
      if (!d) { setState('ERROR', 'The answer could not be read.', again); return; }
      if (d.status === 'DISABLED') { setState('DISABLED', 'configuration snapshots are switched off for this installation (default). An administrator of the app can switch them on in the app settings. Nothing was read and nothing is kept.'); return; }
      if (d.status !== 'LISTED' || !Array.isArray(d.snapshots)) { setState('ERROR', 'The answer could not be read.', again); return; }
      if (d.snapshots.length === 0) { setState('EMPTY', 'no snapshot has been stored. An empty list says nothing about whether the configuration changed.'); return; }
      renderList(d.snapshots, `${typeof d.invalidEntries === 'number' && d.invalidEntries > 0 ? `${d.invalidEntries} stored entries could not be read. ` : ''}${d.truncated === true ? 'More snapshots exist than are shown. ' : ''}The label is what was recorded when the snapshot was written: it is not a verification. Use Verify.`);
      status.textContent = 'Shown below.';
    })();
  };

  const bar = el('div', { 'data-ft-snap-actions': '1' });
  const list = el('button', { type: 'button', style: BTN_PRIMARY, 'data-ft-snap-run': '1' }, 'List stored snapshots'); list.addEventListener('click', () => load());
  const collect = el('button', { type: 'button', style: BTN, 'data-ft-snap-collect': '1' }, 'Collect a snapshot now');
  collect.addEventListener('click', () => {
    void confirmAction(confirmBox, { title: 'Collect a snapshot now?', lines: ['This reads the configuration of this site (fields, permission scheme grants and project role groups; no people and no group members) and stores the descriptors for the retention period shown in the retention card. It changes nothing in Jira. The snapshot is signed only if a signing key has been configured; otherwise it is stored as UNSIGNED, for comparison only.'], confirmLabel: 'Confirm: collect' }).then((yes) => {
      if (!yes) { status.textContent = 'Cancelled. Nothing was stored.'; return; }
      const body = { clientRequestId: keys.keyFor('collect') };
      setResult('WORKING', [el('p', { role: 'status', style: 'font-size:12px;margin:4px 0;' }, 'Collecting: reading the configuration...')]);
      void (async () => {
        let r: any; try { r = await invoke('ft_collectConfigSnapshot_v1', body); } catch { line('Error: the request could not be completed, so it is not known whether a snapshot was stored. Pressing the button again repeats the same request.'); return; }
        if (refused(r, 'The snapshot was not stored.')) return;
        const d = r && r.ok === true && r.data && typeof r.data === 'object' ? r.data : null; if (!d) { line('Error: the answer could not be read.'); return; }
        if (disabled(d)) return;
        if (d.status !== 'DONE') { line('Error: the answer could not be read.'); return; }
        keys.clear();
        setResult('DONE', [el('p', { role: 'status', 'data-ft-collected': '1', style: 'font-size:12px;margin:4px 0;' }, `Stored ${str(d.snapshotId, 60)}: ${num(d.objectsStored)} objects in ${num(d.payload?.chunkCount)} parts; ${d.provenance === 'SIGNED' ? 'signed' : 'UNSIGNED: comparison only, never restorable'}. ${num(d.quarantinedForPersonData)} entries held person data and were left out; ${num(d.personEntriesExcluded)} person-level entries were counted and not stored. Not yet verified: use Verify.`)]);
        load();
      })();
    });
  });
  bar.append(list, collect);
  root.append(bar, confirmBox, status, out, result);
  host.appendChild(root);
  return { load, root };
}
