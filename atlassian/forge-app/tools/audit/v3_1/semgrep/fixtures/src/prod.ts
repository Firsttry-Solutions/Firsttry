declare const storage: any; declare const tenantScopedKey: string;
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.log("x");
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.error("x", storage);
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.warn("x", storage);
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.info("x", storage);
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.debug("x", storage);
// ruleid: ft-console-log-in-production, forge-no-console-log-in-prod
console.trace("x", storage);
// ok: ft-console-log-in-production, forge-no-console-log-in-prod
const notConsole = { error: (x: string) => x }; notConsole.error("x");
// ruleid: forge-storage-static-key-no-tenant
storage.get("fixed-key");
// ruleid: forge-storage-static-key-no-tenant
storage.set("fixed-key", 1);
// ruleid: forge-storage-static-key-no-tenant
storage.delete("fixed-key");
// ok: forge-storage-static-key-no-tenant
storage.get(tenantScopedKey);
