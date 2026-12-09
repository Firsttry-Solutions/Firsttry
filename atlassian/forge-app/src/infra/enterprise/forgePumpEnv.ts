/** The Forge shell of the PUMP (scheduled trigger) for environment values (R76 PRIV4, candidate): the only pump-side file allowed to read the environment (tenantSurface.test.ts), used for the default-OFF flag ENTERPRISE_PRIVACY_REPORTING. Resolver side: forgeRuntime.ts. */
export const forgePumpEnv = (): Readonly<Record<string, string | undefined>> => process.env;
