/**
 * SYNTHETIC-FIXTURE-DRIVEN. NOT WIRED. NOT A DELIVERED PRODUCT FEATURE.
 * Renders an ExportViewModel (progress of a paged evidence export). No logic: the view model says which controls exist; handlers are injected.
 * Not imported by main.ts; not part of the shipped bundle. Status is text plus symbol, progress is a native progress element with a text equivalent,
 * the live region is polite, the controls are native buttons.
 */
import type { ExportViewModel } from '../../../domain/enterprise/reporting/exportStatus';
import { STYLE, h } from './dom';

export interface ExportHandlers { onStart?: () => void; onResume?: () => void; onDownload?: () => void }

export function renderExportStatus(vm: ExportViewModel, handlers: ExportHandlers = {}): HTMLElement {
  const root = h('section', { id: 'ft-ent-export', 'aria-labelledby': 'ft-ent-export-h', style: STYLE.tile });
  root.appendChild(h('h2', { id: 'ft-ent-export-h', style: 'font-size:15px;margin:0 0 4px 0;' }, ['Evidence export']));
  root.appendChild(h('p', { role: 'note', style: 'margin:0 0 6px 0;font-size:12px;font-weight:600;' }, ['Synthetic fixture view. Not a delivered feature.']));
  const live = h('div', { role: 'status', 'aria-live': 'polite' });
  live.appendChild(h('p', { style: 'margin:4px 0;font-weight:600;font-size:13px;' }, [h('span', { 'aria-hidden': 'true' }, [`${vm.statusSymbol} `]), h('span', {}, [vm.statusLabel])]));
  live.appendChild(h('p', { style: 'margin:4px 0;font-size:13px;' }, [vm.detail]));
  root.appendChild(live);
  if (vm.progress) {
    root.appendChild(h('label', { for: 'ft-ent-export-progress', style: 'display:block;font-size:12px;' }, ['Export progress']));
    root.appendChild(h('progress', { id: 'ft-ent-export-progress', value: vm.progress.value, max: vm.progress.max, 'aria-valuetext': vm.progress.text }, [vm.progress.text]));
    root.appendChild(h('p', { style: STYLE.muted }, [vm.progress.text]));
  }
  const actions: Array<[string, boolean, (() => void) | undefined]> = [['Export evidence pack', vm.canStart, handlers.onStart], ['Resume export', vm.canResume, handlers.onResume], ['Download pack', vm.canDownload, handlers.onDownload]];
  for (const [label, enabled, fn] of actions) {
    if (!enabled || !fn) continue;
    const b = h('button', { type: 'button', style: STYLE.button + 'margin-right:8px;' }, [label]);
    b.addEventListener('click', () => fn());
    root.appendChild(b);
  }
  root.appendChild(h('p', { style: STYLE.muted + 'margin-top:8px;' }, [vm.notice]));
  return root;
}
