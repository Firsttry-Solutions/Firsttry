/**
 * The single read of the Forge process environment for enterprise deployment flags (ENTERPRISE_FIRST_SLICE, the attribution-migration switch). Deliberately outside src/infra/enterprise,
 * src/resolvers/enterprise and the scheduled/consumer entries, so those layers read no ambient environment and do not import the Forge shell (forgeRuntime.ts, which holds the asUser binding).
 * Returns the live object by reference: callers read named keys only and never write to it.
 */
export const forgeEnvironment = (): Readonly<Record<string, string | undefined>> => process.env;
