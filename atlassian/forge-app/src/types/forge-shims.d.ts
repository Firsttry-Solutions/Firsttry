declare module '@forge/api' {
  export const api: any;
  export const storage: any;
  export const html: any;
  export const router: any;
  export const scheduled: any;
  /** R76 PRIV4 (candidate): the documented User privacy API helper (`privacy.reportPersonalData`; needs the scope report:personal-data). */
  export const privacy: { reportPersonalData(accounts: Array<{ accountId: string; updatedAt: string }>): Promise<Array<{ accountId: string; status: 'updated' | 'closed' }>> };
  export default any;
}

declare module '@forge/ui' {
  export const view: any;
  export const View: any;
  export const render: any;
  export const Fragment: any;
  export const useState: any;
  export const useMemo: any;
  export default any;
}
