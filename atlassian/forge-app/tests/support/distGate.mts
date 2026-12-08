/**
 * R76g test-integrity helper: tests that need a built UI bundle must never pass vacuously when it is absent.
 * Without a bundle they are reported as SKIPPED (visible in the run summary); with FT_REQUIRE_DIST=1 (set after the build in CI) absence is a FAILURE.
 */
export function distUnavailable(ctx: { skip: (note?: string) => never }, reason: string): never {
  if (process.env.FT_REQUIRE_DIST === '1') throw new Error(`FT_REQUIRE_DIST=1 but ${reason}`);
  return ctx.skip(reason);
}
