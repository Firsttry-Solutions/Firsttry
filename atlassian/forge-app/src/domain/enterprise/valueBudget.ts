/** Forge KVS value-size budget shared by every Lane 1 record (240 KiB; r64 traceability P04 / X12). Kept in its own module so records and key registry share one constant without an import cycle. */
export const KVS_VALUE_BUDGET_BYTES = 240 * 1024;
