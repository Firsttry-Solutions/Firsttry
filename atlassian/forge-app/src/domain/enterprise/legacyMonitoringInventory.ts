/**
 * LMR-01: INVENTORY of the legacy monitoring-configuration records written by earlier app versions (resolvers getMonitoringConfig / saveMonitoringConfig, now REMOVED
 * from the shipped runtime). Pure and platform-free: it takes a reader, performs READ-ONLY gets of the known key families, and reports presence / shape / counts.
 *
 * It NEVER returns, logs or throws a stored value (a webhook URL is a credential; a domain can identify a customer). It writes and deletes nothing. It is NOT invoked
 * by any shipped handler and has NO call against customer installations: it exists so an administrator-confirmed procedure can be run deliberately (see
 * LEGACY_MONITORING_PROCEDURE and docs/enterprise/LOGGING_MONITORING_REMEDIATION_R77.md).
 *
 * Deletion is NOT implemented here: the keys are listed in LEGACY_MONITORING_EXACT_KEYS, the SINGLE source that the delete-all engine (ft_deleteSnapshots_v1 POINTER_KEYS,
 * deletionCoverage, runKeys LEGACY_POINTER_KEYS, storageKeys DELETION_COVERAGE) consumes, so the existing administrator-confirmed, verified, receipt-producing engine removes them.
 */
export const LEGACY_MONITORING_EXACT_KEYS = ['phase2.config.webhooks', 'phase2.config.allowedDomains'] as const;
export type LegacyMonitoringKey = typeof LEGACY_MONITORING_EXACT_KEYS[number];

export interface LegacyMonitoringFamily {
  readonly id: 'MONITORING_WEBHOOKS_AND_DOMAINS' | 'MONITORING_ALLOWED_DOMAINS';
  readonly key: LegacyMonitoringKey;
  readonly content: string;
  readonly writer: string;
  readonly personalData: 'CREDENTIAL_AND_POSSIBLE_CUSTOMER_IDENTIFIER' | 'POSSIBLE_CUSTOMER_IDENTIFIER';
  readonly retention: 'NO_TTL_UNTIL_DELETE_ALL';
}
export const LEGACY_MONITORING_FAMILIES: readonly LegacyMonitoringFamily[] = Object.freeze([
  { id: 'MONITORING_WEBHOOKS_AND_DOMAINS', key: 'phase2.config.webhooks', content: 'JSON {allowedDomains[], webhooks{slackWebhookUrl, genericWebhookUrl}} entered by an administrator', writer: 'removed resolvers/phase2_config.ts saveMonitoringConfig (earlier versions only)', personalData: 'CREDENTIAL_AND_POSSIBLE_CUSTOMER_IDENTIFIER', retention: 'NO_TTL_UNTIL_DELETE_ALL' },
  { id: 'MONITORING_ALLOWED_DOMAINS', key: 'phase2.config.allowedDomains', content: 'domain allow-list read by the unmounted continuous-drift detector; no shipped writer found in this lineage', writer: 'none in this lineage (read by continuous-drift/detector.ts, which no manifest module loads)', personalData: 'POSSIBLE_CUSTOMER_IDENTIFIER', retention: 'NO_TTL_UNTIL_DELETE_ALL' },
] as const);

export interface LegacyMonitoringReader { get(key: string): Promise<unknown> }
export type LegacyMonitoringShape = 'ABSENT' | 'WEBHOOK_CONFIG' | 'DOMAIN_LIST' | 'UNPARSEABLE' | 'OTHER';
export interface LegacyMonitoringRow {
  readonly familyId: LegacyMonitoringFamily['id'];
  readonly key: LegacyMonitoringKey;
  readonly present: boolean;
  readonly readable: boolean;
  readonly errorClass: string | null;
  readonly shape: LegacyMonitoringShape;
  readonly domainCount: number;
  readonly hasSlackWebhook: boolean;
  readonly hasGenericWebhook: boolean;
  readonly approxBytes: number;
  readonly action: 'NONE' | 'ADMIN_CONFIRMED_DELETE_ALL_REQUIRED' | 'RETRY_INVENTORY';
}
export interface LegacyMonitoringInventory {
  readonly schema: 'ft.legacy-monitoring-inventory.v1';
  readonly rows: readonly LegacyMonitoringRow[];
  readonly recordsFound: number;
  readonly unreadable: number;
  readonly writes: 0;
  readonly valuesIncluded: false;
}

function parseMaybeJson(v: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof v !== 'string') return { ok: true, value: v };
  try { return { ok: true, value: JSON.parse(v) }; } catch { return { ok: false }; }
}
const nonEmptyString = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0;
const SAFE_CLASS = /^[A-Za-z0-9_]{1,40}$/;

export async function inventoryLegacyMonitoringConfig(reader: LegacyMonitoringReader): Promise<LegacyMonitoringInventory> {
  const rows: LegacyMonitoringRow[] = [];
  for (const fam of LEGACY_MONITORING_FAMILIES) {
    let raw: unknown;
    try { raw = await reader.get(fam.key); } catch (e) {
      const n = (e as { constructor?: { name?: unknown } } | null)?.constructor?.name;
      rows.push({ familyId: fam.id, key: fam.key, present: false, readable: false, errorClass: typeof n === 'string' && SAFE_CLASS.test(n) ? n : 'Error', shape: 'ABSENT', domainCount: 0, hasSlackWebhook: false, hasGenericWebhook: false, approxBytes: 0, action: 'RETRY_INVENTORY' });
      continue;
    }
    if (raw === undefined || raw === null) { rows.push({ familyId: fam.id, key: fam.key, present: false, readable: true, errorClass: null, shape: 'ABSENT', domainCount: 0, hasSlackWebhook: false, hasGenericWebhook: false, approxBytes: 0, action: 'NONE' }); continue; }
    let sizeUnreadable = false;
    const approxBytes = ((): number => { try { return typeof raw === 'string' ? raw.length : JSON.stringify(raw).length; } catch { sizeUnreadable = true; return 0; } })();   // a value that cannot even be serialised is reported UNPARSEABLE, not as a 0-byte record
    const parsed = parseMaybeJson(raw);
    let shape: LegacyMonitoringShape = 'OTHER', domainCount = 0, slack = false, generic = false;
    if (!parsed.ok || sizeUnreadable) shape = 'UNPARSEABLE';
    else if (Array.isArray(parsed.value)) { shape = 'DOMAIN_LIST'; domainCount = parsed.value.filter((d) => typeof d === 'string').length; }
    else if (parsed.value && typeof parsed.value === 'object') {
      const o = parsed.value as { allowedDomains?: unknown; webhooks?: { slackWebhookUrl?: unknown; genericWebhookUrl?: unknown } };
      shape = 'WEBHOOK_CONFIG';
      domainCount = Array.isArray(o.allowedDomains) ? o.allowedDomains.filter((d) => typeof d === 'string').length : 0;
      slack = nonEmptyString(o.webhooks?.slackWebhookUrl);
      generic = nonEmptyString(o.webhooks?.genericWebhookUrl);
    }
    rows.push({ familyId: fam.id, key: fam.key, present: true, readable: true, errorClass: null, shape, domainCount, hasSlackWebhook: slack, hasGenericWebhook: generic, approxBytes, action: 'ADMIN_CONFIRMED_DELETE_ALL_REQUIRED' });
  }
  return Object.freeze({ schema: 'ft.legacy-monitoring-inventory.v1' as const, rows, recordsFound: rows.filter((r) => r.present).length, unreadable: rows.filter((r) => !r.readable).length, writes: 0 as const, valuesIncluded: false as const });
}

/** The procedure, as data (documented in docs/enterprise/LOGGING_MONITORING_REMEDIATION_R77.md). No step is executed by the app. */
export const LEGACY_MONITORING_PROCEDURE = Object.freeze({
  invokedAgainstCustomerInstallations: false,
  steps: Object.freeze([
    'OWNER_APPROVES_A_NAMED_INSTALLATION (no customer installation is touched by this change)',
    'ADMIN_RUNS_INVENTORY (inventoryLegacyMonitoringConfig; read-only; counts and booleans only)',
    'ADMIN_RECORDS_ANY_WEBHOOK_AS_CREDENTIAL_TO_ROTATE_AT_THE_PROVIDER (the app cannot rotate it; a stored URL may already have been exposed in earlier logs or storage)',
    'ADMIN_RUNS_THE_EXISTING_DELETE_ALL_PREVIEW_THEN_CONFIRM (ft_deleteSnapshots_v1: confirmation token bound to the administrator, verified deletion, signed receipt)',
    'admin re-runs the inventory and expects recordsFound=0',
  ]),
});
