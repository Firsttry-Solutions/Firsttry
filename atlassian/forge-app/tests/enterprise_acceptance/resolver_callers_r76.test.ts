/**
 * R76 final closure (GOVB): per-key reconciliation of the final resolver registry against entitlement classification, the LICWIRE lapse table, gadget UI callers, internal callers and the manifest function.
 * The test DERIVES every fact from source; it fails when the committed classification (tools/resolver_caller_classification_r76.json) and the source disagree in EITHER direction:
 *   - a registered key lacks a classification when it has no gadget caller; a classified key now HAS a gadget caller (stale), is not registered, or its proof (internal caller) is absent from source;
 *   - the gadget UI invokes a key that is not registered (the only exception is the pinned, permanently disabled `ar.sealReview` control, itself checked against source);
 *   - the LICWIRE lapse table, the resolver classification and the enterprise registry list different keys; a key is reachable from no manifest function.
 * `UPDATE_RESOLVER_CALLERS_DOC=1 npx vitest run tests/enterprise_acceptance/resolver_callers_r76.test.ts` rewrites docs/enterprise/RESOLVER_CALLER_RECONCILIATION_R76.md; otherwise the document must equal the derived table.
 * Dist: the built gadget bundle is scanned only when it exists (the committed dist holds no bundle; CI `npm run build` produces it); a built bundle must invoke exactly the keys the source invokes.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS } from '../../src/domain/enterprise/licenceLapsePolicy';
import { RESOLVER_CLASSIFICATION } from '../../src/domain/enterprise/assurance/resolverClassification';

const ROOT = process.cwd();
const DOC = 'docs/enterprise/RESOLVER_CALLER_RECONCILIATION_R76.md';
const CLASSES = ['WRITE_WORKFLOW_NEEDED', 'READ_NEEDED', 'INTERNAL_MAINTENANCE', 'DIAGNOSTIC', 'DEPRECATED'] as const;
type Cls = typeof CLASSES[number];
const C = JSON.parse(readFileSync('tools/resolver_caller_classification_r76.json', 'utf8')) as { keys: Record<string, { classification: Cls; justification: string; proof?: { file: string; pattern: string }; absent?: { file: string; pattern: string } }> };
/** The one UI call to an unregistered key: pinned by tests/ui_click_wiring_contract.test.ts, and the control is permanently disabled in source. Anything else fails. */
const UNREGISTERED_UI_CALLS: Readonly<Record<string, { file: string; disabledPattern: string; why: string }>> = {
  'ar.sealReview': { file: 'src/gadget-ui/src/main.ts', disabledPattern: "sealReviewButton\\.disabled = true; // sealing is not available in this release", why: 'Legacy review-seal control: the button is disabled in this release, so the invocation cannot be reached; the registry deliberately defines no such key.' },
};

const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const walk = (dir: string, accept: (p: string) => boolean): string[] => {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'dist') out.push(...walk(p, accept)); } else if (accept(p)) out.push(p);
  }
  return out;
};
const isUiSource = (p: string): boolean => /\.(ts|tsx|js|mjs)$/.test(p) && !/\.(test|spec)\.(ts|tsx|js)$/.test(p) && !/__tests__/.test(p);
const rel = (p: string): string => relative(ROOT, p).split('\\').join('/');
const uiText = new Map(walk('src/gadget-ui/src', isUiSource).map((f) => [rel(f), strip(readFileSync(f, 'utf8'))]));
const callersOf = (key: string): string[] => [...uiText.entries()].filter(([, t]) => t.includes(`'${key}'`) || t.includes(`"${key}"`) || t.includes(`\`${key}\``)).map(([f]) => f).sort();

// ---- the final registry -------------------------------------------------------------------------------------------------------------------
const gadgetResolverSrc = strip(readFileSync('src/gadget-resolver.ts', 'utf8'));
const shippedKeys = [...gadgetResolverSrc.matchAll(/resolver\.define\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]).sort();
const enterprise = new Map<string, { module: string; cls: string; capability: string; feature: string | null; attribution: string }>();
for (const m of ENTERPRISE_MODULES) for (const k of Object.keys(m.resolvers)) { const c = m.classification[k]; enterprise.set(k, { module: m.name, cls: c.class, capability: c.capability, feature: c.feature ?? null, attribution: c.attribution ?? 'UNDECLARED' }); }
const shippedClass = new Map(RESOLVER_CLASSIFICATION.map((r) => [r.key, r.classification]));
const registry = [...new Set([...shippedKeys, ...enterprise.keys()])].sort();

// ---- manifest: which function serves which resolver keys ---------------------------------------------------------------------------------
const manifest = readFileSync('manifest.yml', 'utf8').split('\n').filter((l) => !/^\s*#/.test(l));
const functions: Record<string, string> = {};
{ let inFn = false, cur = ''; for (const l of manifest) { if (/^ {2}function:\s*$/.test(l)) { inFn = true; continue; } if (inFn && /^\S/.test(l)) inFn = false; if (!inFn) continue; let m = /^ {4}- key:\s*(\S+)/.exec(l); if (m) cur = m[1]; m = /^ {6}handler:\s*(\S+)/.exec(l); if (m && cur) functions[cur] = m[1]; } }
const resolverFunctions = (() => { const out = new Set<string>(); let inResolver = false; for (const l of manifest) { if (/^\s*resolver:\s*$/.test(l)) { inResolver = true; continue; } const m = /^\s*function:\s*(\S+)/.exec(l); if (inResolver && m) { out.add(m[1]); inResolver = false; } else if (inResolver && !/^\s/.test(l)) inResolver = false; } return out; })();
const FN_OF_KEY = 'get-status-snapshot-fn';   // gadget-resolver.handler: ONE resolver function registers the shipped keys and every enterprise module

const proofHolds = (p: { file: string; pattern: string }): boolean => existsSync(p.file) && new RegExp(p.pattern).test(readFileSync(p.file, 'utf8'));

interface Row { key: string; origin: 'SHIPPED' | 'ENTERPRISE'; entitlement: string; lapse: string; ui: string[]; internal: string; cls: Cls | 'UI_CALLED'; fn: string }
const rows: Row[] = registry.map((key) => {
  const ent = enterprise.get(key); const ui = callersOf(key); const c = C.keys[key];
  return {
    key, origin: ent ? 'ENTERPRISE' : 'SHIPPED',
    entitlement: ent ? `${ent.cls}/${ent.capability}${ent.feature ? `+${ent.feature}` : ''}/${ent.attribution}` : `${shippedClass.get(key) ?? 'UNCLASSIFIED'}`,
    lapse: ent ? (KEY_LAPSE_CLASS[key] ?? 'MISSING') : 'n/a (shipped)',
    ui, internal: c?.proof ? `${c.proof.file}#${c.proof.pattern}` : '-', cls: ui.length ? 'UI_CALLED' : (c?.classification ?? ('UNCLASSIFIED' as never)), fn: FN_OF_KEY,
  };
});
const table = (): string => {
  const esc = (s: string): string => s.replace(/\|/g, '\\|');
  const lines = ['| Key | Origin | Entitlement (class/capability+feature/attribution) | LICWIRE lapse class | Gadget UI caller | Internal caller (proof) | Classification | Manifest function |', '|---|---|---|---|---|---|---|---|'];
  for (const r of rows) lines.push(`| \`${r.key}\` | ${r.origin} | ${esc(r.entitlement)} | ${r.lapse} | ${r.ui.length ? r.ui.map((f) => `\`${f.replace('src/gadget-ui/src/', '')}\``).join(', ') : 'none'} | ${r.internal === '-' ? '-' : `\`${esc(r.internal)}\``} | ${r.cls} | \`${r.fn}\` |`);
  return lines.join('\n');
};
const counts = (): Record<string, number> => { const o: Record<string, number> = {}; for (const r of rows) o[r.cls] = (o[r.cls] ?? 0) + 1; return o; };
const documentText = (): string => {
  const cnt = counts(); const enterpriseCount = enterprise.size; const uncalled = rows.filter((r) => r.cls !== 'UI_CALLED' && r.origin === 'ENTERPRISE');
  return [
    '# Resolver caller reconciliation (R76 final closure)', '',
    'Generated by `tests/enterprise_acceptance/resolver_callers_r76.test.ts` from source and `tools/resolver_caller_classification_r76.json`. Do not edit by hand (`UPDATE_RESOLVER_CALLERS_DOC=1 npx vitest run tests/enterprise_acceptance/resolver_callers_r76.test.ts` rewrites it). The test fails when this table and the source disagree in either direction.', '',
    '## Inventories reconciled', '',
    `- Final registry (every \`resolver.define\` plus every enterprise module key): **${registry.length}** keys = ${shippedKeys.length} shipped + ${enterpriseCount} enterprise.`,
    `- LICWIRE lapse table (\`KEY_LAPSE_CLASS\`, src/domain/enterprise/licenceLapsePolicy.ts): **${Object.keys(KEY_LAPSE_CLASS).length}** keys; identical to the enterprise registry (no key missing either way). The "95" quoted in the brief is not a count of this table at this commit: the table has ${Object.keys(KEY_LAPSE_CLASS).length} rows (93 at feature/licence-resolver-path-r76d, +1 here); it is reconciled by key, not by number.`,
    `- REACH inventory (\`tools/resolver_reachability_classification.json\`, the 40 keys with no gadget caller at baseline 5059de74): the keys that still have no gadget caller must equal the keys of \`tools/resolver_caller_classification_r76.json\` (enforced); the "94" is the enterprise registry count at the baseline. Differences found: none by key; the new classification adds the finer WRITE_WORKFLOW_NEEDED / READ_NEEDED / INTERNAL_MAINTENANCE / DIAGNOSTIC / DEPRECATED classes.`,
    `- Manifest: resolver keys are served by exactly one function, \`${FN_OF_KEY}\` (handler \`${functions[FN_OF_KEY]}\`; used by the Jira dashboard gadget and the admin page). \`ft-collection-pump-fn\` and \`ft-collect-consumer-fn\` define no resolver keys (checked).`, '',
    `Rows by state: ${Object.entries(cnt).sort().map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    `Enterprise keys with no gadget caller: **${uncalled.length}**.`, '',
    '## Classes', '',
    '- UI_CALLED: a non-test gadget source file invokes the key (quoted key found).',
    '- WRITE_WORKFLOW_NEEDED: customer-facing privileged write; a guided workflow (validation, confirmation, visible outcome) must exist. Listed here only while none is wired.',
    '- READ_NEEDED: customer-facing read that needs a screen.',
    '- INTERNAL_MAINTENANCE / DIAGNOSTIC: no screen by design; a proof (file + pattern) shows the capability is reached another way (pump step, another gadget path). No control is added for these.',
    '- DEPRECATED: the source marks the key deprecated (proof pattern).', '',
    '## Per-key table', '', table(), '',
  ].join('\n');
};

describe('R76 resolver caller reconciliation (derived from source, fails in both directions)', () => {
  it('the registry, the LICWIRE lapse table and the resolver classification list the same keys', () => {
    expect(Object.keys(KEY_LAPSE_CLASS).sort()).toEqual([...enterprise.keys()].sort());
    expect(RESOLVER_CLASSIFICATION.map((r) => r.key).sort()).toEqual(shippedKeys);
    expect(shippedKeys.filter((k) => enterprise.has(k))).toEqual([]);
    expect(rows.every((r) => r.lapse !== 'MISSING')).toBe(true);
    expect(rows.filter((r) => r.origin === 'ENTERPRISE').every((r) => !r.entitlement.endsWith('/UNDECLARED'))).toBe(true);
  });

  it('every key is reachable from a manifest function: one resolver function serves all keys; the pump and the consumer define none', () => {
    expect(functions[FN_OF_KEY]).toBe('gadget-resolver.handler');
    expect([...resolverFunctions]).toEqual([FN_OF_KEY]);   // gadget and admin page share it
    expect(gadgetResolverSrc).toMatch(/registerEnterpriseModules\(/);
    for (const f of ['src/enterprise/scheduled.ts', 'src/enterprise/consumer.ts']) { expect(existsSync(f), f).toBe(true); expect(/resolver\.define\(/.test(strip(readFileSync(f, 'utf8'))), f).toBe(false); }
    for (const [fn, handler] of Object.entries(functions)) { const file = `src/${handler.slice(0, handler.lastIndexOf('.'))}.ts`; expect(existsSync(file), `${fn} -> ${file}`).toBe(true); }
  });

  it('every registered key without a gadget caller is classified; every classified key is registered, still has no gadget caller, and its proof holds in source', () => {
    const uncalled = registry.filter((k) => callersOf(k).length === 0);
    expect(uncalled.filter((k) => !C.keys[k]), 'registered with no caller and no classification').toEqual([]);
    for (const [k, v] of Object.entries(C.keys)) {
      expect(registry.includes(k), `${k} is classified but not registered`).toBe(true);
      expect(callersOf(k), `${k} is classified as having no gadget caller but ${callersOf(k).join(', ')} invokes it: remove the classification`).toEqual([]);
      expect(CLASSES as readonly string[], k).toContain(v.classification);
      expect(v.justification.length, k).toBeGreaterThan(40);
      if (v.classification === 'INTERNAL_MAINTENANCE' || v.classification === 'DIAGNOSTIC' || v.classification === 'DEPRECATED') { expect(v.proof, `${k}: an internal/diagnostic/deprecated key needs a proof`).toBeDefined(); expect(proofHolds(v.proof!), `${k} proof absent from source`).toBe(true); }
      if (v.proof) expect(proofHolds(v.proof), `${k} proof absent from source`).toBe(true);
      if (v.absent) expect(new RegExp(v.absent.pattern, 'm').test(readFileSync(v.absent.file, 'utf8')), `${k}: ${v.absent.file} now matches ${v.absent.pattern} (the premise of the classification no longer holds)`).toBe(false);
      if (v.classification === 'DEPRECATED') expect(v.proof!.pattern, k).toMatch(/@deprecated/);
    }
  });

  it('the older REACH classification file and this one cover the same keys (no key in one only), with consistent categories', () => {
    const O = JSON.parse(readFileSync('tools/resolver_reachability_classification.json', 'utf8')) as { keys: Record<string, { category: string }> };
    expect(Object.keys(O.keys).sort()).toEqual(Object.keys(C.keys).filter((k) => enterprise.has(k)).sort());   // the REACH file covers enterprise keys; this file also classifies the shipped keys
    for (const [k, v] of Object.entries(O.keys)) {
      const want = v.category === 'INTERNAL_MAINTENANCE' ? 'INTERNAL_MAINTENANCE' : v.category === 'DIAGNOSTIC' ? 'DIAGNOSTIC' : v.category === 'PRIVILEGED_ADMIN' ? 'WRITE_WORKFLOW_NEEDED' : 'READ_NEEDED';
      expect(C.keys[k].classification, k).toBe(want);
    }
  });

  it('the gadget UI invokes only registered keys (negative control: the one unregistered call is pinned and its control is disabled in source)', () => {
    const invoked = new Set<string>();
    for (const t of uiText.values()) {
      for (const m of t.matchAll(/\b(?:[A-Za-z_]*[iI]nvoke[A-Za-z_]*)\(\s*['"`]([A-Za-z_][A-Za-z0-9_.]*)['"`]/g)) invoked.add(m[1]);
      for (const m of t.matchAll(/['"`](ft_[A-Za-z0-9]+_v\d+)['"`]/g)) invoked.add(m[1]);
    }
    const unregistered = [...invoked].filter((k) => !registry.includes(k)).sort();
    expect(unregistered, 'a gadget source invokes a key no resolver registers').toEqual(Object.keys(UNREGISTERED_UI_CALLS).filter((k) => invoked.has(k)));
    for (const [k, v] of Object.entries(UNREGISTERED_UI_CALLS)) { expect(invoked.has(k), `${k} pinned exception no longer invoked: remove it`).toBe(true); expect(new RegExp(v.disabledPattern).test(readFileSync(v.file, 'utf8')), `${k}: the control is no longer disabled`).toBe(true); expect(v.why.length).toBeGreaterThan(40); }
    // negative control for the derivation itself
    expect(registry.includes('ft_notARealKey_v1')).toBe(false);
    expect(callersOf('ft_notARealKey_v1')).toEqual([]);
  });

  it('a built gadget bundle, when present, invokes only registered keys and every source-invoked enterprise key', () => {
    const dist = 'src/gadget-ui/dist';
    const js = existsSync(dist) ? walk(dist, (p) => /\.(js|mjs)$/.test(p) && statSync(p).size > 0) : [];
    if (js.length === 0) { expect(js.length, 'no bundle built in this checkout: dist scan not applicable (CI build produces it)').toBe(0); return; }
    const text = js.map((f) => readFileSync(f, 'utf8')).join('\n');
    const inDist = new Set([...text.matchAll(/['"`](ft_[A-Za-z0-9]+_v\d+)['"`]/g)].map((m) => m[1]));
    expect([...inDist].filter((k) => !registry.includes(k))).toEqual([]);
    const fromSource = registry.filter((k) => callersOf(k).length > 0 && k.startsWith('ft_'));
    expect(fromSource.filter((k) => !inDist.has(k))).toEqual([]);
  });

  it('the reconciliation document equals the table derived from source', () => {
    const text = documentText();
    if (process.env.UPDATE_RESOLVER_CALLERS_DOC === '1') writeFileSync(DOC, text);
    expect(readFileSync(DOC, 'utf8')).toBe(text);
  });
});
