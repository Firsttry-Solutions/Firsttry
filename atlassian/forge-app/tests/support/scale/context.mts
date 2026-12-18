/** What every double needs from the world. Kept in its own file so the doubles can import it as a type without import cycles. */
import type { VirtualClock } from './clock.mts';
import type { FaultPlan } from './faults.mts';
import type { InvocationRunner } from './invocation.mts';
import type { Meter } from './meter.mts';
import type { PlatformLimits } from './limits.mts';

export interface HarnessContext {
  readonly clock: VirtualClock;
  readonly runner: InvocationRunner;
  readonly meter: Meter;
  readonly faults: FaultPlan;
  readonly limits: PlatformLimits;
}
