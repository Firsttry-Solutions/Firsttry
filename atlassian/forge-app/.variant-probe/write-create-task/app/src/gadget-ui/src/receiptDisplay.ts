/**
 * Receipt helpers for the deletion and privacy sections (R76d). The receipt is returned in the server response and the app keeps no copy: the administrator downloads it. The signing key's
 * fingerprint is shown in groups for COMPARISON OUT OF BAND (the receipt's own public key is not proof of origin); an unsigned receipt says so. Text only, no timer.
 */
const HEX64 = /^[0-9a-f]{64}$/;
export function receiptFingerprintText(receipt: unknown): string {
  const sig = receipt && typeof receipt === 'object' ? (receipt as { signature?: { fingerprint?: unknown; keyId?: unknown } }).signature : undefined;
  const fp = sig && typeof sig.fingerprint === 'string' && HEX64.test(sig.fingerprint) ? sig.fingerprint : null;
  if (!fp) return 'This receipt is not signed: it carries its content hash only.';
  const shown = (fp.slice(0, 32).match(/.{8}/g) ?? []).join(' ');
  return `Signing key fingerprint ${shown}. Compare it out of band with the fingerprint you recorded earlier or got from FirstTry support: the key inside the receipt does not prove who made it.`;
}
export function downloadJson(doc: Document, filename: string, value: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const a = doc.createElement('a'); a.href = url; a.download = filename; doc.body.appendChild(a); a.click(); doc.body.removeChild(a); URL.revokeObjectURL(url);
}
