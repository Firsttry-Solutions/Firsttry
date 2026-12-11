/* FT_PROOF:PHASE4_FULL_BUNDLE_CLI_V1 */

import { runCanonicalSelfTest } from "../canonicalJson.selftest";
import { generatePhase4FullProofBundle } from "./phase4Bundle";
import { errorFields } from '../../shared/safeLog';

async function main() {
  runCanonicalSelfTest(); // fail-closed
  generatePhase4FullProofBundle();
}

main().catch((e) => {
  console.error("FT_PROOF:PHASE4_FULL_BUNDLE_FAIL");
  console.error(errorFields(e).errorClass || errorFields(e).errorClass);
  process.exit(1);
});
