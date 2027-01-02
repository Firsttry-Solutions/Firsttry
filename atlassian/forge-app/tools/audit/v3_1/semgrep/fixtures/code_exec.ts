// Controlled fixtures: "// ruleid: a, b" = the NEXT line must be reported by exactly those rules; "// ok: x" = the next line must not be reported by any rule.
declare const user: string; declare const cp: any; declare const child_process: any; declare const re: RegExp; declare const store: any; declare const yaml: any; declare const vm: any;
// ruleid: ft-eval-usage, forge-no-eval
eval(user);
// ruleid: ft-function-constructor, forge-no-new-function
const f = new Function(user);
// ruleid: ft-vm-runInContext
vm.runInContext(user, {});
// ruleid: ft-vm-runInContext
vm.runInNewContext(user, {});
// a receiver is never judged by its variable name; only an import of child_process counts (see exec_variants.ts)
// ok: ft-child-process-exec
cp.exec(user);
// ok: ft-child-process-exec
child_process.execSync(user);
// ok: ft-child-process-exec, ft-vm-runInContext
const m1 = re.exec(user);
// ok: ft-child-process-exec
const m2 = /a(b)/.exec(user);
// ok: ft-child-process-exec
cp.exec("ls -la");
// ruleid: ft-child-process-shell-true
cp.spawn(user, [], { shell: true });
// ok: ft-child-process-shell-true
cp.spawn("ls", [user], { shell: false });
// ok: ft-unsafe-yaml-load
yaml.load(user);
// ok: ft-unsafe-yaml-load
const cur = store.load();
// ok: ft-unsafe-yaml-load
yaml.safeLoad(user);
// ok: ft-eval-usage, forge-no-eval, ft-function-constructor, forge-no-new-function
const parsed = JSON.parse(user);
