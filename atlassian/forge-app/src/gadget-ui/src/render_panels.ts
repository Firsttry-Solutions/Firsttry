/** Small panels built only with createElement / textContent (no markup string): the value is always text. */
export function buildCssFailurePanel(doc: Document, details: string): HTMLElement {
  const root = doc.createElement('div'); root.className = 'error-panel';
  const strong = doc.createElement('strong'); strong.textContent = 'FATAL:'; root.appendChild(strong);
  root.appendChild(doc.createTextNode(' UI CSS not applied (or stripped).'));
  root.appendChild(doc.createElement('br'));
  root.appendChild(doc.createTextNode('This gadget is running without required styles.'));
  root.appendChild(doc.createElement('br')); root.appendChild(doc.createElement('br'));
  const muted = doc.createElement('div'); muted.className = 'muted'; muted.textContent = 'Diagnostics: ' + details; root.appendChild(muted);
  root.appendChild(doc.createElement('br'));
  root.appendChild(doc.createTextNode('Fix: Remove and re-add the gadget, hard refresh, or redeploy/upgrade.'));
  return root;
}
