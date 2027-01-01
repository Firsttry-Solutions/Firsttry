/**
 * Guard hooks for the registration block (R66 runtime builder F). Log lines carry ONLY the resolver key, the stage / capability and a fixed code: never a request
 * field, an identifier, free text, an error MESSAGE or a seal. Errors are reported by their class name only.
 */
import { safeToken } from '../../shared/safeLog';
import type { GuardDeps } from '../../resolvers/enterprise/licensedAdminOnly';

export interface LogSink { log(line: string): void; error(line: string): void }

export function createGuardHooks(sink: LogSink): Pick<GuardDeps, 'audit' | 'onError'> {
  return {
    audit: ({ name, capability, decision }) => {
      sink.log(`[FT_ENTERPRISE_AUTH] key=${safeToken(name, 'none')} capability=${safeToken(capability, 'none')} outcome=${decision.allow ? 'ALLOWED' : 'DENIED'} reason=${decision.allow ? 'NONE' : safeToken((decision as { reason: string }).reason, 'none')}`);
    },
    onError: (name, stage, error) => {
      const kind = error !== null && typeof error === 'object' && typeof (error as { name?: unknown }).name === 'string' ? (error as { name: string }).name.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40) : 'NonError';
      sink.error(`[FT_ENTERPRISE_ERROR] key=${safeToken(name, 'none')} stage=${safeToken(stage, 'none')} kind=${safeToken(kind, 'none')}`);
    },
  };
}
