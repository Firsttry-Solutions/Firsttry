/**
 * UPGRADE manifest diff against the production 3.0.0 manifest (fixtures/manifest_v300.yml = `git show 4628a279:atlassian/forge-app/manifest.yml`, byte copy).
 * Forge versioning (developer.atlassian.com/platform/forge/versions, read 2026-12-08): a new SCOPE, CSP/external permission, egress category change, dynamic web trigger, enabling licensing or a provider change
 * makes a MAJOR version (admin consent, held back per site); the page does not classify new modules, scheduled triggers, consumers, functions or storage entities: those are treated as MINOR (auto-applied
 * within the installed major) and that classification is UNVERIFIED until a hosted deployment shows it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const OLD: any = parse(readFileSync(join(__dirname, 'fixtures/manifest_v300.yml'), 'utf8'));
const NEW: any = parse(readFileSync('manifest.yml', 'utf8'));
const keys = (o: any) => Object.keys(o ?? {}).sort();

describe('manifest: candidate vs production 3.0.0', () => {
  it('R76 PRIV4 CANDIDATE: the ONLY change that forces a MAJOR version is the added scope report:personal-data (admin consent); app id, runtime, resources, no egress / external / CSP / web trigger / licensing / provider additions are unchanged', () => {
    expect(NEW.app.id).toBe(OLD.app.id);
    expect(NEW.app.runtime).toEqual(OLD.app.runtime);
    expect({ ...NEW.permissions, scopes: OLD.permissions.scopes }).toEqual(OLD.permissions);   // nothing else in the permissions block changed
    expect(NEW.permissions.scopes).toEqual([...OLD.permissions.scopes, 'report:personal-data']);   // the one MAJOR-forcing change (DOCUMENTED: adding a scope needs admin consent)
    expect(NEW.resources).toEqual(OLD.resources);
    for (const forbidden of ['external', 'fetch', 'content', 'egress', 'remotes', 'providers', 'webtrigger']) {
      expect(NEW.permissions?.[forbidden], `permissions.${forbidden}`).toBeUndefined();
      expect(NEW.modules?.[forbidden], `modules.${forbidden}`).toBeUndefined();
      expect(NEW[forbidden], forbidden).toBeUndefined();
    }
    expect(NEW.app.licensing).toEqual(OLD.app.licensing);
  });

  it('shipped modules are unchanged: same dashboard gadget and admin page keys, resources and resolver function', () => {
    expect(NEW.modules['jira:dashboardGadget']).toEqual(OLD.modules['jira:dashboardGadget']);
    expect(NEW.modules['jira:adminPage']).toEqual(OLD.modules['jira:adminPage']);
    const oldFn = OLD.modules.function[0];
    expect(NEW.modules.function.find((f: any) => f.key === oldFn.key)).toEqual(oldFn);
  });

  it('the ADDITIVE differences are exactly: scheduledTrigger ft-collection-pump (hourly), consumer ft-collection-wake-consumer, functions ft-collection-pump-fn and ft-collect-consumer-fn, entities ftjob and ftgov', () => {
    expect(keys(OLD.modules)).toEqual(['function', 'jira:adminPage', 'jira:dashboardGadget']);
    expect(keys(NEW.modules)).toEqual(['consumer', 'function', 'jira:adminPage', 'jira:dashboardGadget', 'jira:globalPage', 'scheduledTrigger']);   // TRACK C adds jira:globalPage (auditor page)
    expect(NEW.modules['jira:globalPage']).toEqual([{ key: 'firsttry-evidence-auditor-page', title: 'FirstTry Evidence (auditor)', resource: 'govGadget2141', resolver: { function: 'get-status-snapshot-fn' }, unlicensedAccess: ['unlicensed'] }]);   // never `anonymous`
    expect(NEW.modules.scheduledTrigger).toEqual([{ key: 'ft-collection-pump', function: 'ft-collection-pump-fn', interval: 'hour' }]);
    expect(NEW.modules.consumer).toEqual([{ key: 'ft-collection-wake-consumer', queue: 'ft-collection-wake', function: 'ft-collect-consumer-fn' }]);
    expect(NEW.modules.function.map((f: any) => f.key).sort()).toEqual(['ft-collect-consumer-fn', 'ft-collection-pump-fn', 'get-status-snapshot-fn']);
    expect(OLD.app.storage.entities.map((e: any) => e.name)).toEqual(['ftlock']);
    expect(NEW.app.storage.entities.map((e: any) => e.name).sort()).toEqual(['ftgov', 'ftjob', 'ftlock']);
  });

  it('the deployed ftlock entity is unchanged (attributes of a deployed entity can never be deleted or retyped)', () => {
    expect(NEW.app.storage.entities.find((e: any) => e.name === 'ftlock')).toEqual(OLD.app.storage.entities.find((e: any) => e.name === 'ftlock'));
  });
});
