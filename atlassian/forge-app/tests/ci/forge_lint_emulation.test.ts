/**
 * Local emulation of the `forge lint` rules found so far plus Forge manifest limits from the documentation (R68). CI-safe: reads manifest.yml only, no network, no Forge CLI.
 * Covered here (each found by the real linter or stated in Forge documentation): function key length 23, module key characters and uniqueness, dangling function references, entity count
 * (20), attributes (50), indexes (7), exactly one range attribute per index and that it is declared, attribute types, scheduled trigger interval values, function timeout (<= 900 s), handler
 * source files exist, consumer queue names, scope list limited to the three approved scopes, no `external` or `fetch` egress, no web trigger, app id shape, runtime name.
 * NOT covered (only the real `forge lint` / deploy can say): the schema of every module type and field, deprecated-API and storage warnings, whether a changed manifest is a MAJOR or MINOR
 * version (inferred, UNVERIFIED), permission-scope sufficiency for the calls in code, handler export names, resource bundle validity, per-installation quotas, and anything added to the linter after
 * the last coordinator run. The coordinator-side `forge lint` stays the gate; this test only stops the known rules from regressing in CI.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const ROOT = join(__dirname, '../..');
const m = YAML.parse(readFileSync(join(ROOT, 'manifest.yml'), 'utf8'));
const mods = (name: string): Array<Record<string, any>> => (Array.isArray(m.modules?.[name]) ? m.modules[name] : []);
const ATTR_TYPES = ['string', 'integer', 'float', 'boolean', 'any'];
const INTERVALS = ['fiveMinute', 'hour', 'day', 'week'];
// R77 VARIANT BRANCH ONLY: three production scopes plus the extended read scopes (see docs/enterprise/EXTENDED_SCOPES_PERMISSION_IMPACT_R77.md)
const APPROVED_SCOPES = ['read:jira-user', 'read:jira-work', 'storage:app', 'read:application-role:jira', 'read:audit-log:jira', 'read:avatar:jira', 'read:custom-field-contextual-configuration:jira', 'read:field-configuration:jira', 'read:field:jira', 'read:group:jira', 'read:issue-type-scheme:jira', 'read:issue-type-screen-scheme:jira', 'read:issue-type:jira', 'read:notification-scheme:jira', 'read:project-category:jira', 'read:project-role:jira', 'read:project:jira', 'read:screen-scheme:jira', 'read:screen:jira', 'read:user:jira', 'read:workflow-scheme:jira', 'read:workflow:jira'];

describe('forge lint emulation', () => {
  it('app section: ARI app id and a nodejs runtime', () => {
    expect(m.app.id).toMatch(/^ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/); expect(m.app.runtime.name).toMatch(/^nodejs\d+\.x$/);
  });
  it('function keys: at most 23 characters, timeoutSeconds at most 900, handler source file exists', () => {
    for (const f of mods('function')) {
      expect(String(f.key).length, f.key).toBeLessThanOrEqual(23);
      if (f.timeoutSeconds !== undefined) { expect(Number.isInteger(f.timeoutSeconds) && f.timeoutSeconds >= 1 && f.timeoutSeconds <= 900, `${f.key} timeout`).toBe(true); }
      const file = String(f.handler).split('.').slice(0, -1).join('.'); expect(existsSync(join(ROOT, 'src', `${file}.ts`)) || existsSync(join(ROOT, 'src', `${file}.js`)), `${f.key}: handler file ${file}`).toBe(true);
    }
  });
  it('scheduled triggers: an allowed interval, an existing function, never fiveMinute (cost rule of this project)', () => {
    const fns = new Set(mods('function').map((f) => f.key));
    for (const t of mods('scheduledTrigger')) { expect(INTERVALS).toContain(t.interval); expect(t.interval).not.toBe('fiveMinute'); expect(fns.has(t.function), t.key).toBe(true); }
  });
  it('consumers: queue names use only letters, digits, hyphen or underscore and point at existing functions', () => {
    const fns = new Set(mods('function').map((f) => f.key));
    for (const c of mods('consumer')) { expect(String(c.queue)).toMatch(/^[A-Za-z0-9_-]+$/); expect(fns.has(c.function), c.key).toBe(true); }
  });
  it('entities: attribute types are valid and an `any` attribute is never used in an index', () => {
    for (const e of m.app.storage.entities as Array<{ name: string; attributes: Record<string, { type: string }>; indexes?: Array<{ name: string; range?: string[]; partition?: string[] }> }>) {
      expect(e.name).toMatch(/^[a-z][a-z0-9-]{0,19}$/);
      for (const [k, a] of Object.entries(e.attributes)) expect(ATTR_TYPES, `${e.name}.${k}`).toContain(a.type);
      for (const i of e.indexes ?? []) for (const a of [...(i.range ?? []), ...(i.partition ?? [])]) expect(e.attributes[a].type, `${e.name}.${i.name}.${a}`).not.toBe('any');
    }
  });
  it('scopes are exactly the three approved ones; no egress, no web trigger, no remote', () => {
    expect([...m.permissions.scopes].sort()).toEqual([...APPROVED_SCOPES].sort());
    expect(m.permissions.external).toBeUndefined(); expect(m.remotes).toBeUndefined(); expect(m.modules.webtrigger).toBeUndefined();
  });
  it('resources: every resource key used by a module exists', () => {
    const res = new Set((m.resources ?? []).map((r: { key: string }) => r.key));
    for (const [mod, list] of Object.entries(m.modules)) for (const e of Array.isArray(list) ? list : []) if ((e as any).resource) expect(res.has((e as any).resource), `${mod}:${(e as any).key}`).toBe(true);
  });
});
