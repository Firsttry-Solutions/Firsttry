/**
 * Manifest change gate (r64 L15, Q03): a change to scopes, modules, functions, consumers, triggers or storage entities can change the Marketplace version class (per-site consent) and the
 * deployed storage shape. The recorded fingerprint in docs/enterprise/MANIFEST_FINGERPRINT.json must be updated in the SAME reviewed change, with the version-class note, so a manifest edit is
 * never silent. Rewrite with FT_WRITE_FINGERPRINT=1 after the coordinator has run `forge lint` and the owner has accepted the version class. Which version class applies is inferred from the
 * Forge versions page and is UNVERIFIED until a deployment shows it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { canonicalJson, sha256Hex } from '../../src/domain/enterprise/canonical';

const ROOT = join(__dirname, '../..');
const FILE = join(ROOT, 'docs/enterprise/MANIFEST_FINGERPRINT.json');
const m = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
const shape = {
  scopes: [...m.permissions.scopes].sort(), external: m.permissions.external ?? null,
  modules: Object.fromEntries(Object.entries(m.modules).map(([k, v]) => [k, (v as any[]).map((e) => ({ key: e.key, function: e.function ?? null, queue: e.queue ?? null, interval: e.interval ?? null, handler: e.handler ?? null, timeoutSeconds: e.timeoutSeconds ?? null, resource: e.resource ?? null })).sort((a, b) => (a.key < b.key ? -1 : 1))])),
  entities: (m.app.storage.entities as any[]).map((e) => ({ name: e.name, attributes: e.attributes, indexes: e.indexes ?? [] })).sort((a, b) => (a.name < b.name ? -1 : 1)),
  licensing: m.app.licensing ?? null, runtime: m.app.runtime.name,
};
const sha = sha256Hex(canonicalJson(shape));
const summary = { scopes: shape.scopes.length, functions: (shape.modules.function ?? []).length, entities: shape.entities.length, scheduledTriggers: (shape.modules.scheduledTrigger ?? []).length, consumers: (shape.modules.consumer ?? []).length, licensing: shape.licensing };

describe('manifest fingerprint', () => {
  it('equals the recorded fingerprint (update docs/enterprise/MANIFEST_FINGERPRINT.json with FT_WRITE_FINGERPRINT=1 together with a version-class decision)', () => {
    if (process.env.FT_WRITE_FINGERPRINT === '1') writeFileSync(FILE, JSON.stringify({ sha256: sha, summary, versionClassNote: 'Adding a scheduledTrigger, consumer or function was treated as MINOR (inferred, UNVERIFIED); any scope, egress or licensing change is MAJOR (per-site consent). Decide and record before deploy.' }, null, 2) + '\n');
    const rec = JSON.parse(readFileSync(FILE, 'utf8'));
    expect(rec.sha256, 'manifest changed: record the new fingerprint and the version class').toBe(sha); expect(rec.summary).toEqual(summary);
  });
  it('the VARIANT manifest keeps the approved shape: three production scopes plus the 19 R77 read scopes, no egress, licensing not enabled', () => {
    expect(shape.scopes).toEqual([...['read:jira-user', 'read:jira-work', 'storage:app', 'read:application-role:jira', 'read:audit-log:jira', 'read:avatar:jira', 'read:custom-field-contextual-configuration:jira', 'read:field-configuration:jira', 'read:field:jira', 'read:group:jira', 'read:issue-type-scheme:jira', 'read:issue-type-screen-scheme:jira', 'read:issue-type:jira', 'read:notification-scheme:jira', 'read:project-category:jira', 'read:project-role:jira', 'read:project:jira', 'read:screen-scheme:jira', 'read:screen:jira', 'read:user:jira', 'read:workflow-scheme:jira', 'read:workflow:jira']].sort()); expect(shape.external).toBeNull();
    expect(shape.licensing === null || shape.licensing.enabled !== true).toBe(true);
  });
});
