// Stand-in for @forge/bridge in the real-browser hostile-value check: invoke() answers from window.__FT_RESOLVERS (a map resolver key -> function or value) set by the test page before the app loads.
declare global { interface Window { __FT_RESOLVERS?: Record<string, unknown>; __FT_CALLS?: string[] } }
export async function invoke<T = any>(key: string, payload?: unknown): Promise<T> {
  (window.__FT_CALLS ||= []).push(key);
  const r = window.__FT_RESOLVERS?.[key];
  if (r === '__HANG__') return new Promise<T>(() => undefined);   // never answers (keeps the L0 dashboard from replacing the page body, so the legacy panels stay in the page)
  if (r === undefined) return { ok: false, code: 'NOT_MOCKED' } as unknown as T;
  const v = typeof r === 'function' ? (r as (p: unknown) => unknown)(payload) : r;
  if (v instanceof Error) throw v;
  return JSON.parse(JSON.stringify(v)) as T;
}
export const view = { getContext: async () => ({ accountId: 'a', cloudId: 'c', environmentType: 'DEVELOPMENT', localId: 'l', extension: { type: 'jira:adminPage' } }), close: async () => undefined, submit: async () => undefined, refresh: async () => undefined, createHistory: async () => ({}) };
export const router = { open: async () => undefined, navigate: async () => undefined, reload: async () => undefined };
export const requestJira = async () => ({ ok: false, status: 0, json: async () => ({}), text: async () => '' });
export const showFlag = () => ({ close: async () => undefined });
export const events = { on: async () => ({ unsubscribe: () => undefined }), emit: async () => undefined };
export const Modal = class { open() { return Promise.resolve(); } };
