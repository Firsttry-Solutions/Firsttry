/**
 * UNIFIED TENANT KEY RESOLUTION
 * 
 * Single source of truth for all tenant identity within the application.
 * Every resolver, storage operation, and proof log MUST use this module.
 *
 * RULES:
 * - Deterministic per Jira site/installation (stable across page loads)
 * - Fails closed if required identity missing
 * - Returns both raw tenantKey and tenantKeyHash (an UNKEYED 12-hex SHA-256 prefix: a response/proof field only; LMR-01: logs use tenantRef() from shared/safeLog, a keyed pseudonym)
 * - NOT dependent on viewer/user account identity
 */

import * as crypto from 'crypto';
import { isValidTenantToken } from '../core/tenant_identity';
import { errorFields, safeToken } from '../shared/safeLog';

export type TenantKeyInfo = {
  tenantKey: string;
  tenantKeyHash: string;
  source: string;
};

/**
 * Resolve tenant key from Forge context.
 * 
 * Priority order:
 * 1) context.installationId (preferred if present)
 * 2) context.cloudId (fallback)
 * 3) context.siteUrl OR context.hostUrl (last resort)
 * 
 * FAILS CLOSED: throws if none available
 */
export function resolveTenantKey(context: any): TenantKeyInfo {
  if (!context) {
    throw new Error('TENANT_KEY_ERROR: context is null or undefined');
  }

  let tenantKey: string | null = null;
  let source: string = 'UNKNOWN';

  // Priority 1: installationId
  if (isValidTenantToken(context.installationId)) {
    tenantKey = context.installationId.trim();
    source = 'installationId';
  }
  // Priority 2: cloudId
  else if (isValidTenantToken(context.cloudId)) {
    tenantKey = context.cloudId.trim();
    source = 'cloudId';
  }
  // Priority 3: siteUrl or hostUrl
  else if (isValidTenantToken(context.siteUrl)) {
    tenantKey = context.siteUrl.trim();
    source = 'siteUrl';
  }
  else if (isValidTenantToken(context.hostUrl)) {
    tenantKey = context.hostUrl.trim();
    source = 'hostUrl';
  }

  // FAIL-CLOSED: no tenant identity found
  if (!tenantKey) {
    throw new Error('TENANT_KEY_ERROR: no installationId, cloudId, siteUrl, or hostUrl in context');
  }

  // Compute tenantKeyHash: first 12 hex chars of SHA256(tenantKey)
  const hash = crypto.createHash('sha256').update(tenantKey).digest('hex');
  const tenantKeyHash = hash.substring(0, 12);

  return {
    tenantKey,
    tenantKeyHash,
    source
  };
}

/**
 * Wrapper for safe calling (returns null on error instead of throwing).
 * Use this when you want to handle errors gracefully without throwing.
 */
export type TenantKeyOutcome = { ok: true; key: TenantKeyInfo } | { ok: false; code: string };

/** Structured form: a resolution failure is a typed `{ ok: false, code }` (the error class), never a bare null. */
export function resolveTenantKeyOutcome(context: any): TenantKeyOutcome {
  try {
    return { ok: true, key: resolveTenantKey(context) };
  } catch (err) {
    const ef = errorFields(err); const code = ef.errorCode || ef.errorClass || 'TENANT_KEY_UNRESOLVED';
    console.error('[resolveTenantKey] Error:', safeToken(code, 'none'));
    return { ok: false, code };
  }
}

export function resolveTenantKeyOrNull(context: any): TenantKeyInfo | null {
  const o = resolveTenantKeyOutcome(context);
  return o.ok ? o.key : null;
}
