declare const input: string; declare const k: string; declare const x: number; declare const y: number; declare const z: number; declare const w: number;
// ruleid: ft-regex-dos
const r1 = /((a|b)+)+$/;
// ruleid: ft-regex-dos
const r2 = /^(a|aa)+$/;
// ruleid: ft-regex-dos
const r3 = new RegExp("(a+)+");
// ruleid: ft-regex-dos
const r4 = new RegExp('^(\\w+\\s?)*$');
// ruleid: ft-regex-dos
const r5 = /(aa|a)+b/;
// ruleid: ft-regex-dos
const f1 = (s: string) => /(a+)+$/.test(s);
// ruleid: ft-regex-dos
/(a+)+$/.test(input);
// ruleid: ft-regex-dos
const r6 = RegExp(`(x*)*y`);
// ruleid: ft-regex-dos
const r7 = /((a+)b)+/;
// ruleid: ft-regex-dos
const r8 = /(a{1,})+/;
// ruleid: ft-regex-dos
const r9 = /([a-z]+(x)?)+/;
function sw() { switch (k) {
  // ruleid: ft-regex-dos
  case /(x+)+/.source: break;
} }
// ok: ft-regex-dos
const o1 = new RegExp("^[a-z]+$");
// ok: ft-regex-dos
const o2 = /^(ab|cd)+$/;
// ok: ft-regex-dos
const o3 = /(a)b+/;
// ok: ft-regex-dos
const o4 = x / y + (z * w);
// ok: ft-regex-dos
const o5 = 1 / (x + y) / z;
// ok: ft-regex-dos
const o6 = new RegExp("(abc|def)+x");
// ok: ft-regex-dos
const o7 = /(?:https?|ftp):\/\/[^\s]+/;
