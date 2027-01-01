declare const crypto: any; declare const jwt: any; declare const err: any; declare const res: any;
// ruleid: ft-weak-crypto-algorithm
crypto.createHash("md5");
// ruleid: ft-weak-crypto-algorithm
crypto.createHash('sha1');
// ok: ft-weak-crypto-algorithm
crypto.createHash("sha256");
// ruleid: ft-insecure-cipher-mode
const mode = "aes-128-ecb";
// ok: ft-insecure-cipher-mode
const mode2 = "aes-256-gcm";
// ruleid: ft-weak-jwt-secret
jwt.sign({}, "short");
// ok: ft-weak-jwt-secret
jwt.sign({}, "@@LONGSECRET@@");
// ruleid: ft-stack-trace-exposure
const s1 = (() => { return err.stack; })();
// ok: ft-stack-trace-exposure
const s2 = err.message;
// ruleid: ft-regex-dos
const bad1 = /(a+)+$/;
// ruleid: ft-regex-dos
const bad2 = /^(\w+\s?)*$/;
// ok: ft-regex-dos
const fine1 = /^[a-z]+$/;
// ok: ft-regex-dos
// a comment that mentions /(a+)+$/ and (x*)+ must not count as a regex
const fine3 = 1;
// ok: ft-regex-dos
const fine2 = /(ab)+c/;
