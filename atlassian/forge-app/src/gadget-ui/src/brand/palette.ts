/**
 * FirstTry Evidence brand reference palette (R77 brand consistency). These are BRAND REFERENCES for identity surfaces (header, wordmark area, primary buttons, focus ring). They are NOT
 * replacements for Atlassian semantic design tokens: functional states (danger, success, warning, link, selected) take the Atlassian token (var(--ds-*)) first and fall back to a local value only
 * where the Atlassian token CSS is not loaded (for example outside Jira). The CSS custom properties in styles/brand.css mirror this table; tests/brand compares the two.
 */
export const BRAND = {
  navy: '#102B50',
  gold: '#FFC107',
  slate: '#445B78',
  lightBackground: '#F4F6FA',
  white: '#FFFFFF',
  border: '#DFE4EC',
} as const;

/** Product name as shown to people. One spelling everywhere: capital F, capital T, no space. */
export const PRODUCT_NAME = 'FirstTry Evidence';
/** Marketplace listing title is frozen by the manifest and is not renamed here. */
export const PRODUCT_NAME_LISTING = 'FirstTry: Audit Evidence for Jira';

/** WCAG 2.x relative luminance of #RRGGBB. */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex); if (!m) throw new Error(`not a #RRGGBB colour: ${hex}`);
  const v = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
}
/** WCAG contrast ratio, 1..21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
