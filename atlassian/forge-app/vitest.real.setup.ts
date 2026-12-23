// Test tooling: run any suite with REAL authority semantics (the vitest.setup.ts established-basis seam is switched off). Used by the S1b pre-publication review: `npx vitest run -c vitest.real.config.mjs <paths>`.
(globalThis as { __FT_REAL_AUTHORITY_BASIS__?: boolean }).__FT_REAL_AUTHORITY_BASIS__ = true;
