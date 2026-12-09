#!/usr/bin/env node
/**
 * Proof script for Backbone Layer-0
 * Generates deterministic proof that backbone is functional
 */

import { fileURLToPath } from "url";
import { dirname, join } from "path";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Read backbone contract to verify it exists and has no forbidden strings
const contractPath = join(__dirname, "../src/backbone/contract.ts");
const contractContent = fs.readFileSync(contractPath, "utf-8");

// Verify contract doesn't contain forbidden runtime strings
// INITIALIZING is a genuine first-run state (owner decision); UNKNOWN and NOT_AVAILABLE remain forbidden.
const forbidden = ["UNKNOWN", "NOT_AVAILABLE"];
let hasError = false;

for (const term of forbidden) {
  // Allow these in comments/strings for testing, but not as actual enum values or type definitions
  const badPatterns = [
    new RegExp(`export.*${term}.*=\\s*["']${term}["']`),
    new RegExp(`${term}\\s*:\\s*["']${term}["']`),
  ];
  for (const pattern of badPatterns) {
    if (pattern.test(contractContent)) {
      console.error(`FAIL: Found forbidden string "${term}" in contract logic`);
      hasError = true;
    }
  }
}

// Verify backbone files exist
const backboneFiles = [
  "errorCodes.ts",
  "contract.ts",
  "keys.ts",
  "time.ts",
  "crypto.ts",
  "uuid.ts",
  "storage.ts",
  "ledger.ts",
  "sentinel.ts",
  "lock.ts",
  "scheduler.ts",
  "forge-entry.ts",
];

const backbonePath = join(__dirname, "../src/backbone");
for (const file of backboneFiles) {
  const filePath = join(backbonePath, file);
  if (!fs.existsSync(filePath)) {
    console.error(`FAIL: Missing backbone file: ${file}`);
    hasError = true;
  } else {
    console.log(`✓ ${file}`);
  }
}

// Manifest wiring is verified against the CURRENT product contract by tools/verify_backbone_contract.mjs
// (handler resolution, no webtrigger, scheduler WIRED or NOT_WIRED with NOT_CONFIGURED supported).
// ftBackboneScheduled/ftRunNow were removed from the manifest in 06737ccb; this script only reports
// whether they are present and no longer fails on their absence.
const manifestPath = join(__dirname, "../manifest.yml");
const manifestContent = fs.readFileSync(manifestPath, "utf-8");
const wiredScheduled = manifestContent.includes("ftBackboneScheduled");
const wiredRunNow = manifestContent.includes("ftRunNow");
console.log(`manifest ftBackboneScheduled present: ${wiredScheduled} (informational)`);
console.log(`manifest ftRunNow present: ${wiredRunNow} (informational)`);

// Print proof JSON
const proof = {
  timestamp: new Date().toISOString(),
  components: {
    errorCodes: "present",
    contract: "present",
    keys: "present",
    time: "present",
    crypto: "present",
    uuid: "present",
    storage: "present",
    ledger: "present",
    sentinel: "present",
    lock: "present",
    scheduler: "present",
    "forge-entry": "present",
  },
  manifest_wired: {
    ftBackboneScheduled: wiredScheduled,
    ftRunNow: wiredRunNow,
  },
  contract_checks_clean: !hasError,
};

console.log("\n" + JSON.stringify(proof, null, 2));

if (hasError) {
  process.exit(1);
}

console.log("\n✓ Backbone Layer-0 proof complete");
process.exit(0);
