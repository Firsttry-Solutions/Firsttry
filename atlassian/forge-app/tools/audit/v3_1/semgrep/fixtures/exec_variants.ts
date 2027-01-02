import { exec as run } from "node:child_process";
// ruleid: forge-no-child-process
import * as cpns from "child_process";
import cpdef from "node:child_process";
// ruleid: forge-no-child-process
const cpreq = require("child_process");
const { execSync: es } = require("node:child_process");
declare const user: string;
// ruleid: ft-child-process-exec
run(user);
// ruleid: ft-child-process-exec
cpns.exec(user);
// ruleid: ft-child-process-exec
cpdef.execSync(user);
// ruleid: ft-child-process-exec
cpreq.exec(user);
// ruleid: ft-child-process-exec
es(user);
// ruleid: ft-child-process-exec, forge-no-child-process
require("child_process").exec(user);
// ruleid: ft-child-process-exec
require("node:child_process").execSync(user);
// ok: ft-child-process-exec
run("ls -la");
// ok: ft-child-process-exec
cpns.exec("ls -la");
// ok: ft-child-process-exec
const proc = /a/; proc.exec(user);
// ok: ft-child-process-exec
const cp = { exec(s: string) { return s; } }; cp.exec(user);
async function dyn() {
  const m = await import("node:child_process");
  // ruleid: ft-child-process-exec
  m.exec(user);
  const { exec } = await import("child_process");
  // ruleid: ft-child-process-exec
  exec(user);
  // ruleid: ft-child-process-exec
  (await import("child_process")).execSync(user);
}
// ruleid: ft-child-process-exec
import("child_process").then((m) => m.exec(user));
