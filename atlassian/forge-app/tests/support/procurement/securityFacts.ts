/**
 * Security facts for procurement answers, DERIVED from the shipped manifest and code (no prose, no hand-entered value): permissions, egress, storage families, retention, logging posture.
 * Reuses the sources the trust-facts generators read (manifest.yml `permissions.scopes` as in docs/trust/generated/manifest_scopes.md; the reviewed runtime URL allowlist of tools/marketplace;
 * the storage key registry and retention policy that the storage and retention docs describe). Nothing here duplicates those generators: it reads the same sources and the test cross-checks the
 * generated trust doc. The committed JSON (docs/trust/generated/security_facts.json) is pinned by tests/procurement/procurementArtifacts.test.ts, so an answer cannot drift from the build.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { KEY_FAMILIES, KEY_NAMESPACE, MAX_KVS_TTL_DAYS, TTL_CLASSES, NO_EXPIRY_CLASS } from '../../../src/domain/enterprise/storageKeys';
import { RETENTION_POLICY, RETENTION_CLASS_OF_FAMILY } from '../../../src/domain/enterprise/retention';
import { SAFE_LOG_ALLOWED_KEYS } from '../../../src/shared/safeLog';

export const SECURITY_FACTS_PATH = 'docs/trust/generated/security_facts.json';
const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const walk = (d: string): string[] => readdirSync(d).sort().flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' ? [] : walk(p)) : /\.(ts|tsx)$/.test(n) ? [p] : []; });
const consoleCalls = (root: string, dir: string): number => walk(join(root, dir)).reduce((n, f) => n + (readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /\bconsole\.(log|error|warn|info|debug)\(/.test(l)).length), 0);

export function buildSecurityFacts(root: string): Record<string, unknown> {
  const manifestText = readFileSync(join(root, 'manifest.yml'), 'utf8'); const m = parse(manifestText) as any;
  const scopes: string[] = [...(m.permissions?.scopes ?? [])].sort(); const external = m.permissions?.external ?? null;
  const fetchBackend: string[] = [...(external?.fetch?.backend ?? [])].map((x: any) => (typeof x === 'string' ? x : x.address)).sort(); const fetchClient: string[] = [...(external?.fetch?.client ?? [])].map((x: any) => (typeof x === 'string' ? x : x.address)).sort();
  const modules: Record<string, string[]> = {}; for (const [k, v] of Object.entries(m.modules ?? {})) modules[k] = (v as any[]).map((x) => String(x.key)).sort();
  const fnHandlers = ((m.modules?.function ?? []) as any[]).map((f) => ({ key: String(f.key), handler: String(f.handler) })).sort((a, b) => (a.key < b.key ? -1 : 1));
  const allow = JSON.parse(readFileSync(join(root, 'tools/marketplace/runtime_url_allowlist.json'), 'utf8')) as { entries: { file: string; url: string; class: string }[]; allowed_classes: string[] };
  const families = Object.entries(KEY_FAMILIES).map(([id, f]) => ({ id, prefix: f.prefix, ttlClass: f.ttlClass, ttlDays: f.ttlClass === NO_EXPIRY_CLASS ? null : (TTL_CLASSES as any)[f.ttlClass].value, retentionClass: (RETENTION_CLASS_OF_FAMILY as any)[id] ?? null })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const retention = Object.values(RETENTION_POLICY).map((r) => ({ id: r.id, defaultDays: r.defaultDays, maxDays: r.maxDays, configurableWithinAuditPeriod: r.configurableWithinAuditPeriod, personalData: r.personalData, extendsPersonalDataRetention: r.extendsPersonalDataRetention, keyFamilies: [...r.keyFamilies].sort() })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const trustRetention = JSON.parse(readFileSync(join(root, 'docs/trust/RETENTION_POLICY.json'), 'utf8'));
  return {
    schema: 'firsttry.security_facts/1',
    claims: 'Derived from manifest.yml and source at generation time. Facts about the shipped build only; no hosted-behaviour, certification or customer-environment claim.',
    manifest: { sha256: sha(manifestText), appId: m.app?.id ?? null, runtime: m.app?.runtime?.name ?? null, modules, functionHandlers: fnHandlers, storageEntities: ((m.app?.storage?.entities ?? []) as any[]).map((e) => String(e.name)).sort(), resources: ((m.resources ?? []) as any[]).map((r) => ({ key: String(r.key), path: String(r.path) })).sort((a, b) => (a.key < b.key ? -1 : 1)) },
    permissions: { scopes, hasWriteOrDeleteScope: scopes.some((s) => /^(write|delete|manage|admin):/.test(s)), jiraReadScopes: scopes.filter((s) => s.startsWith('read:')), storageScope: scopes.includes('storage:app') },
    egress: { manifestExternalDeclared: external !== null, declaredFetchBackendHosts: fetchBackend, declaredFetchClientHosts: fetchClient, backendEgressPermittedByManifest: fetchBackend.length > 0, runtimeUrlLiteralAllowlist: { entries: allow.entries.length, classes: [...new Set(allow.entries.map((e) => e.class))].sort(), allowedClasses: [...allow.allowed_classes].sort(), note: 'Reviewed URL literals in runtime source that are NOT network destinations (schema identifiers, patterns, help text).' } },
    storage: { namespace: KEY_NAMESPACE, familyCount: families.length, families, ttlClasses: Object.entries(TTL_CLASSES).map(([k, v]) => ({ id: k, days: (v as any).value })).sort((a, b) => (a.id < b.id ? -1 : 1)), noExpiryClass: NO_EXPIRY_CLASS, maxTtlDays: MAX_KVS_TTL_DAYS },
    retention: { classes: retention, familiesWithoutRetentionClass: families.filter((f) => f.retentionClass === null).map((f) => f.id), trustPolicyFile: trustRetention },
    logging: { safeLogAllowedFields: [...SAFE_LOG_ALLOWED_KEYS].sort(), consoleStatements: { 'src/domain/enterprise': consoleCalls(root, 'src/domain/enterprise'), 'src/infra/enterprise': consoleCalls(root, 'src/infra/enterprise') }, note: 'The structured logger only emits the listed field names; the enterprise domain and infra layers contain no direct console statements (pinned). Other layers log through the resolvers and are not claimed here.' },
  };
}
export const renderSecurityFacts = (root: string): string => JSON.stringify(buildSecurityFacts(root), null, 2) + '\n';
