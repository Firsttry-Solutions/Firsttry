import { exec } from "child_process";
declare const user: string;
// ruleid: ft-child-process-exec
exec(user);
// ok: ft-child-process-exec
exec("ls -la");
