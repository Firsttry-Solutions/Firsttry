// Real-authority run configuration (see vitest.real.setup.ts).
import base from './vitest.config.mjs';
export default { ...base, test: { ...base.test, setupFiles: ['./vitest.setup.ts', './vitest.real.setup.ts'] } };
