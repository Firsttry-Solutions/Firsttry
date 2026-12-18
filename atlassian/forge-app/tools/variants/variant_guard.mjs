// Variant build guard (extends the release-guard pattern: explicit allow-list of environments, production refusal, digest recording, UNSIGNED drafts only, never deploys).
// Pure functions only (no I/O, no process spawn): the build tool and the tests both call them.
import { createHash } from 'node:crypto';

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const ARI = /^ari:cloud:ecosystem::app\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const idOf = (v) => { const m = ARI.exec(String(v ?? '')); return m ? m[1] : null; };
export const manifestAppId = (text) => { const m = /^\s{2}id:\s*(ari:cloud:ecosystem::app\/\S+)\s*$/m.exec(text); return m ? m[1] : null; };

/** Returns the list of refusal codes (empty = allowed). Never consults the network; the environment must be named explicitly. */
export function refusals({ registry, variant, env, appId, processEnv = {}, outDirState = 'EMPTY', shippedManifest, variantManifest }) {
  const out = [];
  if (!registry.variants[variant]) out.push('UNKNOWN_VARIANT');
  if (!env) out.push('ENVIRONMENT_NOT_NAMED');
  else if (registry.refuse.environments.includes(env)) out.push('PRODUCTION_ENVIRONMENT_REFUSED');
  else if (!registry.allowedEnvironments.includes(env)) out.push('ENVIRONMENT_NOT_ALLOWED');
  for (const k of ['FORGE_ENVIRONMENT', 'FT_ENV', 'FT_ENVIRONMENT', 'NODE_ENV', 'FT_RELEASE_MODE']) { if (String(processEnv[k] ?? '').toLowerCase() === 'production') out.push(`PRODUCTION_ENV_VAR_REFUSED:${k}`); }
  const id = idOf(appId);
  if (!id) out.push('APP_ID_MISSING_OR_MALFORMED');
  else {
    if (registry.refuse.appIds.includes(id)) out.push('PRODUCTION_OR_SHIPPED_APP_ID_REFUSED');
    const shippedId = idOf(manifestAppId(shippedManifest ?? ''));
    if (shippedId && shippedId === id) out.push('APP_ID_EQUALS_SHIPPED_APP_ID');
  }
  if (outDirState !== 'EMPTY') out.push(`OUTPUT_DIR_${outDirState}`);
  if (shippedManifest !== undefined && variantManifest !== undefined) {
    const d = manifestDelta(shippedManifest, variantManifest);
    if (!d.ok) out.push(`VARIANT_MANIFEST_NOT_ADDITIVE:${d.reason}`);
  }
  return [...new Set(out)];
}

/**
 * The variant manifest may only ADD lines to the shipped one (new scopes, an external block, comments) apart from the app id line: nothing shipped may be removed or changed.
 * Compared as an ordered subsequence of lines; returns the added lines for the record.
 */
export function manifestDelta(shipped, variant) {
  const a = shipped.split('\n').filter((l) => !/^\s{2}id:\s*ari:cloud/.test(l)); const b = variant.split('\n').filter((l) => !/^\s{2}id:\s*ari:cloud/.test(l));
  const added = []; let i = 0;
  for (const line of b) { if (i < a.length && line === a[i]) i++; else added.push(line); }
  if (i !== a.length) return { ok: false, reason: `shipped line ${i + 1} missing or changed`, added };
  return { ok: true, added };
}

/** Replaces only the app id line. */
export const withAppId = (manifest, appId) => manifest.replace(/^(\s{2}id:\s*)ari:cloud:ecosystem::app\/\S+(\s*)$/m, `$1${appId}$2`);

// ---- Overlay (wiring) checks. Pure: the caller supplies `read(relPath) => string | undefined` for the checkout files. ----
const normRel = (p) => String(p).replace(/\\/g, '/');
const safeRel = (p) => /^[A-Za-z0-9_./-]+$/.test(p) && !p.split('/').includes('..') && !p.startsWith('/');

/** Returns refusal codes for an overlay descriptor (empty = allowed). An overlay may only replace/patch the allow-listed shell wiring modules, only from files under variants/<name>/overlay/, never the manifest, dist or domain code. */
export function overlayRefusals({ registry, variant, overlay, read }) {
  const out = []; const allowed = registry.allowedOverlayTargets ?? [];
  if (!overlay || overlay.schema !== 'firsttry.variant_overlay/1') return ['OVERLAY_SCHEMA_INVALID'];
  if (overlay.variant !== variant) out.push('OVERLAY_VARIANT_MISMATCH');
  const shims = Array.isArray(overlay.shims) ? overlay.shims : []; const patches = Array.isArray(overlay.patches) ? overlay.patches : [];
  if (!shims.length && !patches.length) out.push('OVERLAY_EMPTY');
  const targets = new Set();
  for (const s of shims) {
    const to = normRel(s.to ?? ''), from = normRel(s.from ?? ''), keep = normRel(s.keepOriginalAs ?? '');
    if (!safeRel(to) || !allowed.includes(to)) out.push(`OVERLAY_TARGET_NOT_ALLOWED:${to}`);
    if (!safeRel(from) || !from.startsWith(`variants/${variant}/overlay/`)) out.push(`OVERLAY_SOURCE_OUTSIDE_VARIANT:${from}`);
    if (keep !== to.replace(/\.ts$/, '.base.ts')) out.push(`OVERLAY_KEEP_NAME_INVALID:${to}`);
    if (targets.has(to)) out.push(`OVERLAY_TARGET_DUPLICATE:${to}`); targets.add(to);
    if (safeRel(to) && read(to) === undefined) out.push(`OVERLAY_TARGET_MISSING:${to}`);
    if (safeRel(from) && read(from) === undefined) out.push(`OVERLAY_SOURCE_MISSING:${from}`);
  }
  for (const p of patches) {
    const f = normRel(p.file ?? '');
    if (!safeRel(f) || !allowed.includes(f)) { out.push(`OVERLAY_PATCH_TARGET_NOT_ALLOWED:${f}`); continue; }
    if (targets.has(f)) out.push(`OVERLAY_PATCH_ON_SHIMMED_TARGET:${f}`);
    const text = read(f); if (text === undefined) { out.push(`OVERLAY_TARGET_MISSING:${f}`); continue; }
    if (typeof p.find !== 'string' || !p.find || typeof p.replace !== 'string') { out.push(`OVERLAY_PATCH_MALFORMED:${f}`); continue; }
    const n = text.split(p.find).length - 1; if (n !== 1) out.push(`OVERLAY_ANCHOR_${n === 0 ? 'NOT_FOUND' : 'NOT_UNIQUE'}:${f}`);
  }
  return [...new Set(out)];
}

/** Applies exact-anchor patches in order; the caller has already verified every anchor is unique in the ORIGINAL text. */
export const applyPatches = (text, patches) => patches.reduce((t, p) => t.split(p.find).join(p.replace), text);
