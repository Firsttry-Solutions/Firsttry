/**
 * Test support (runtime builder F): loads every enterprise resolver module exported by the OTHER runtime branches (collection, campaigns, decisions, reporting)
 * when their files exist in this tree, so the classification gate and the authorisation runtime can be proven over the whole surface at merge time. On a tree
 * where they are absent (this branch alone) `loaded` is empty and `skipped` says which files were missing: the callers print that message and skip, never pass
 * silently as if the modules had been checked.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';

const APP = join(__dirname, '..', '..', '..');
export const RUNTIME_MODULE_FILES = ['collection', 'campaigns', 'decisions', 'reporting'] as const;

const isModule = (v: unknown): v is EnterpriseResolverModule => {
  if (v === null || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return typeof m.name === 'string' && m.resolvers !== null && typeof m.resolvers === 'object' && m.classification !== null && typeof m.classification === 'object';
};

export async function loadRuntimeModules(): Promise<{ loaded: EnterpriseResolverModule[]; skipped: string[] }> {
  const loaded: EnterpriseResolverModule[] = []; const skipped: string[] = [];
  for (const name of RUNTIME_MODULE_FILES) {
    const file = join(APP, 'src/resolvers/enterprise/modules', `${name}.ts`);
    if (!existsSync(file)) { skipped.push(`SKIPPED: src/resolvers/enterprise/modules/${name}.ts is not present in this tree (module of another runtime branch)`); continue; }
    const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
    const exported = Object.entries(mod).filter(([k, v]) => k.endsWith('Module') && isModule(v)).map(([, v]) => v as EnterpriseResolverModule);
    if (exported.length === 0) throw new Error(`RUNTIME_MODULE_FILE_WITHOUT_MODULE_EXPORT:${name}`);
    loaded.push(...exported);
  }
  return { loaded, skipped };
}
