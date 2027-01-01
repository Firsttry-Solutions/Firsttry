declare const kvs: any; declare const cloudId: string;
// ruleid: forge-storage-static-key-no-tenant
await kvs.get("static-key");
// ruleid: forge-storage-static-key-no-tenant
await kvs.set("k", 1);
// ruleid: forge-storage-static-key-no-tenant
await kvs.delete("k2");
// ruleid: forge-storage-static-key-no-tenant
await kvs.setSecret("s", "v");
// ok: forge-storage-static-key-no-tenant
await kvs.get(`tenant:${cloudId}`);
