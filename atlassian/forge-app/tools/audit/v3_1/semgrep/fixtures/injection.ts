declare const db: any; declare const user: string; declare const el: any; declare const fs: any;
// ruleid: ft-sql-string-concatenation
db.query("select * from t where a = " + user);
// ruleid: ft-sql-string-concatenation
db.execute(`select ${"x"}${user}`);
// ok: ft-sql-string-concatenation
db.query("select * from t where a = ?", [user]);
// ruleid: ft-innerhtml-assignment
el.innerHTML = user;
// ruleid: ft-innerhtml-assignment
el.innerHTML = "<b>" + user;
// ok: ft-innerhtml-assignment
el.innerHTML = "<b>static</b>";
// ok: ft-innerhtml-assignment
el.textContent = user;
// ruleid: ft-path-traversal-fs
fs.readFile("/data/" + user, () => {});
// ruleid: ft-path-traversal-fs
fs.writeFileSync("/data/" + user, "x");
// ok: ft-path-traversal-fs
fs.readFile("/data/fixed.txt", () => {});
