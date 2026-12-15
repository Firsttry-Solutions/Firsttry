/**
 * Administrator screens for BACKUP COVERAGE / RECOVERY ENTRY and LICENCE REVIEW (R77 OPS-BACKUP / OPS-LICENCE). Presentation only: every decision (flag, administrator, licence, signature, completeness, trust) is made by the resolvers
 * ft_opsBackup* and ft_opsLicence*; this module builds DOM with textContent, keeps nothing in the browser, uses no timers and makes one awaited call per click. Each section is a closed <details>: nothing is requested until it is opened.
 * It never calls a snapshot a backup, never calls a dataset restorable unless the server says RESTORABLE, and never states a licence saving. Off by default and not wired in this build: the section then says so and offers no control.
 */
export type OpsBackupInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
const reason = (r: any, fallback: string): string => { const c = String((r && (r.code || r.message)) || ''); const x = Array.isArray(r?.reasons) && r.reasons.length ? ` ${String(r.reasons[0]).slice(0, 60)}` : ''; return c ? `${fallback} (${c.slice(0, 60)}${x}).` : fallback; };

function section(doc: Document, host: HTMLElement, id: string, title: string, unavailable: string, onOpen: (body: HTMLElement, say: (t: string) => void, mk: Mk, btn: BtnMk) => Promise<void>): HTMLElement {
  const mk: Mk = (tag, text, attrs = {}) => { const e = doc.createElement(tag); if (text !== undefined) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const root = mk('details', undefined, { id: `${id}-root`, style: 'margin-top:16px;font-size:13px;' }); root.appendChild(mk('summary', title));
  const status = mk('p', '', { id: `${id}-status`, role: 'status', 'aria-live': 'polite' }); const body = mk('div', undefined, { id: `${id}-body` }); root.append(status, body); host.appendChild(root);
  const say = (t: string) => { status.textContent = t.slice(0, 700); };
  const btn: BtnMk = (label, bid, on) => { const b = mk('button', label, { type: 'button', id: `${id}-${bid}` }); b.addEventListener('click', () => { if (b.disabled) return; b.disabled = true; on().catch(() => say('The request could not be completed.')).finally(() => { b.disabled = false; }); }); return b; };
  let opened = false;
  root.addEventListener('toggle', () => { if ((root as HTMLDetailsElement).open && !opened) { opened = true; void onOpen(body, say, mk, btn).catch(() => say(unavailable)); } });
  return root;
}
type Mk = <T extends keyof HTMLElementTagNameMap>(tag: T, text?: string, attrs?: Record<string, string>) => HTMLElementTagNameMap[T];
type BtnMk = (label: string, id: string, on: () => Promise<void>) => HTMLButtonElement;
const list = (mk: Mk, parent: HTMLElement, items: readonly string[]) => { const ul = mk('ul'); for (const t of items) ul.appendChild(mk('li', t)); parent.appendChild(ul); };

export function wireOpsBackupJourneys(invoke: OpsBackupInvoke, doc: Document = document, host: HTMLElement | null = doc.body): HTMLElement[] {
  if (!host) return [];
  const UNAVAIL_B = 'Backup coverage is not available in this installation.'; const UNAVAIL_L = 'Licence review is not available in this installation.';
  const backup = section(doc, host, 'ft-ob', 'Administrators: backup coverage and recovery entry (off by default; reads Jira, changes nothing)', UNAVAIL_B, async (body, say, mk, btn) => {
    const r = await invoke('ft_opsBackupCoverage_v1', {});
    if (!r?.ok) { say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? UNAVAIL_B : reason(r, 'Coverage could not be read.')); return; }
    body.appendChild(mk('p', String(r.data.statement)));
    list(mk, body, (r.data.rows as any[]).map((x) => `${String(x.label)}: ${String(x.effective)}${x.effective !== x.capability ? ` (capability ${String(x.capability)})` : ''}. ${(x.effectiveReasons?.length ? x.effectiveReasons : x.reasons).map((s: unknown) => String(s)).join('; ')}`));
    const sid = mk('input', undefined, { id: 'ft-ob-sid', autocomplete: 'off' }); const lab = mk('label', 'Snapshot id', { for: 'ft-ob-sid' }); const out = mk('div', undefined, { id: 'ft-ob-out' });
    body.append(lab, sid, out);
    body.append(
      btn('Create a snapshot now (licensed; reads Jira, writes nothing to Jira)', 'run', async () => { const x = await invoke('ft_opsBackupRun_v1', { clientRequestId: `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}` }); say(x?.ok ? `Snapshot request: ${String(x.data.status)}${x.data.snapshotId ? ` ${String(x.data.snapshotId)}` : ''}.` : reason(x, 'Not created.')); }),
      btn('Show recovery points (stored snapshots, newest first)', 'pts', async () => {
        const x = await invoke('ft_opsBackupPoints_v1', {}); out.textContent = ''; if (!x?.ok) { say(reason(x, 'Recovery points could not be listed.')); return; }
        const d = x.data; say(`${String(d.points?.length ?? 0)} shown of ${String(d.stored)} stored (limit ${String(d.quota)}; kept at most ${String(d.retentionCeilingDays)} days). The label is what was recorded; the restore journey verifies it again.`);
        for (const pt of (d.points ?? []) as any[]) { const row = mk('div'); row.appendChild(mk('span', `${String(pt.collectedAtUtc)} (${String(pt.ageHours)} h old): ${String(pt.recordedProvenance)}, ${pt.coverageComplete ? 'complete' : 'NOT complete'}, ${String(pt.restoreWindow)} `)); const pick = mk('button', 'Select', { type: 'button' }); pick.addEventListener('click', () => { sid.value = String(pt.snapshotId); say(`Selected ${String(pt.snapshotId).slice(0, 14)}.`); }); row.appendChild(pick); out.appendChild(row); }
        const sc = d.schedule; out.appendChild(mk('p', sc && sc.state === 'ACTIVE' ? `Scheduled protection: every ${String(sc.intervalDays)} day(s), keeping ${String(sc.keep)}, authorised until ${String(sc.expiresAtUtc)}${sc.suspended ? ' (SUSPENDED after repeated failures: grant again)' : ''}. It only collects snapshots; it never restores or changes Jira.` : `Scheduled protection: ${String(sc?.state ?? 'NOT_CONFIGURED')}. Nothing runs unattended in this installation until the owner activates the trigger.`));
      }),
      btn('Grant scheduled protection: daily, keep 7, authorisation limited in time (licensed)', 'sch', async () => { const x = await invoke('ft_opsBackupSchedule_v1', { intervalDays: 1, keep: 7, expiresInDays: 30 }); say(x?.ok ? 'Standing authorisation recorded. It covers unattended snapshot collection only; it does not authorise any restoration.' : reason(x, 'Not granted.')); }),
      btn('Turn scheduled protection off', 'schoff', async () => { const x = await invoke('ft_opsBackupScheduleOff_v1', {}); say(x?.ok ? 'Scheduled protection revoked.' : reason(x, 'Not revoked.')); }),
      btn('List restorable differences', 'diff', async () => { const x = await invoke('ft_opsBackupDifferences_v1', { snapshotId: sid.value.trim() }); out.textContent = ''; if (!x?.ok) { say(reason(x, 'Differences could not be listed.')); return; }
        say(`Restore state: ${String(x.data.restoreState)}.`); list(mk, out, [...(x.data.restorable ?? []), ...(x.data.notRestorable ?? [])].map((i: any) => `${String(i.ref)}: ${String(i.restorability ?? "RESTORABLE")} (${String(i.reason)})`)); }),
      btn('Queue restorable items for the restore journey (licensed)', 'rec', async () => { const x = await invoke('ft_opsBackupRecommend_v1', { snapshotId: sid.value.trim() }); say(x?.ok ? `Queued ${String(x.data.created?.length ?? 0)}. Next: propose each in the restore section; a different administrator approves.` : reason(x, 'Nothing queued.')); }),
      btn('Export snapshot as portable evidence (not a backup)', 'exp', async () => { const x = await invoke('ft_opsBackupExport_v1', { snapshotId: sid.value.trim() }); say(x?.ok ? `Evidence export ready. Hash ${String(x.data.documentHash).slice(0, 16)}. It cannot be restored from.` : reason(x, 'Not exported.')); }),
    );
  });
  const licence = section(doc, host, 'ft-ol', 'Administrators: licence review (off by default; measured counts and a review queue only, no saving is claimed)', UNAVAIL_L, async (body, say, mk, btn) => {
    const r = await invoke('ft_opsLicenceReport_v1', {});
    if (!r?.ok) { say(r && r.code === 'ENTERPRISE_ADAPTER_NOT_WIRED' ? UNAVAIL_L : reason(r, 'The report could not be read.')); return; }
    body.appendChild(mk('p', String(r.data.statement))); const a = r.data.report?.accounts; body.appendChild(mk('p', a ? `Measured ${String(a.total)} accounts, ${String(a.inactive)} reported inactive (deactivated). Savings: ${String(r.data.report.savings.realised)}.` : `No measured account collection (${String(r.data.report?.status)}).`));
    body.appendChild(mk('strong', 'What the platform does not let this app do')); list(mk, body, (r.data.unsupported as unknown[]).map((s) => String(s)));
    const rid = mk('input', undefined, { id: 'ft-ol-rid', autocomplete: 'off' }); body.append(mk('label', 'Recommendation id', { for: 'ft-ol-rid' }), rid);
    body.append(
      btn('Queue the measured finding for review', 'queue', async () => { const x = await invoke('ft_opsLicenceQueue_v1', {}); say(x?.ok ? `${String(x.data.status)}. Nothing is changed in Jira.` : reason(x, 'Not queued.')); }),
      btn('Show the review queue', 'get', async () => { const x = await invoke('ft_opsLicenceGet_v1', {}); say(x?.ok ? `${String(x.data.queue?.length ?? 0)} item(s) in the queue.` : reason(x, 'The queue could not be read.')); }),
      btn('Mark reviewed (a different administrator)', 'rev', async () => { const x = await invoke('ft_opsLicenceDecide_v1', { recId: rid.value.trim(), decision: 'REVIEWED' }); say(x?.ok ? 'Review recorded. Nothing is changed in Jira.' : reason(x, 'Not recorded.')); }),
      btn('Dismiss', 'dis', async () => { const x = await invoke('ft_opsLicenceDecide_v1', { recId: rid.value.trim(), decision: 'DISMISSED' }); say(x?.ok ? 'Dismissed.' : reason(x, 'Not recorded.')); }),
    );
  });
  return [backup, licence];
}
