/** Forge KVS value-size budget shared by every Lane 1 record (240 KiB; r64 traceability P04 / X12). Kept in its own module so records and key registry share one constant without an import cycle. */
import { PLATFORM_LIMITS } from './platformLimits';
export const KVS_VALUE_BUDGET_BYTES = PLATFORM_LIMITS.kvsValueBytes;
