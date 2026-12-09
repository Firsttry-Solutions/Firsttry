#!/usr/bin/env node
// FirstTry signing-key generator (R76H). RUN OFFLINE on a machine you control. Uses only node:crypto; no network, no dependency, nothing is sent anywhere.
//
//   node tools/gen_signing_key.mjs --environment staging|production --private-out <file outside any git work tree> [--generation <1..16>]
//   node tools/gen_signing_key.mjs --check <private-file> --expect-fingerprint <64 hex>      (confirms a stored private key matches a published fingerprint; prints nothing secret)
//
// OUTPUT (stdout, JSON): ONLY public data: key id, algorithm, fingerprint (sha256 of the raw 32-byte public key), public key (hex), environment, key label, created time, and a key-list entry to publish.
// The PRIVATE SEED (32 random bytes, hex) is written ONLY to --private-out (mode 0600, create-only, refused inside a git work tree, refused if the file exists). It is NEVER printed, logged or returned.
// Keep that file offline; after it is stored in Forge as an ENCRYPTED variable (docs/enterprise/STAGING_SIGNING_RUNBOOK_R76.md) destroy the local copy or keep it in your own secret vault.
// Staging and production keys MUST be generated separately: the environment label is part of the key label and of every signed document (signing environment, see signingEnvironment.ts).
import { generateKeyPairSync, createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { writeFileSync, readFileSync, existsSync, statSync, constants, openSync, closeSync, writeSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX_LEN = 12;
const fail = (code, detail) => { console.error(`${code}: ${detail}`); process.exit(2); };
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const allowed = new Set(['--environment', '--private-out', '--generation', '--check', '--expect-fingerprint', '--created-at']);
for (let i = 0; i < argv.length; i += 2) if (!allowed.has(argv[i]) || argv[i + 1] === undefined) fail('USAGE', 'node gen_signing_key.mjs --environment staging|production --private-out <file> [--generation n] | --check <private-file> --expect-fingerprint <hex>');

const publicOfSeed = (seedHex) => {
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(SPKI_PREFIX_LEN).toString('hex');
  const fingerprint = createHash('sha256').update(Buffer.from(pub, 'hex')).digest('hex');
  return { publicKey: pub, fingerprint, keyId: 'rk_' + fingerprint.slice(0, 16) };
};
// A git work tree is any directory with a .git entry in it or in an ancestor. A private key inside one risks being committed.
const insideGitWorkTree = (dir) => { let d = resolve(dir); for (;;) { if (existsSync(resolve(d, '.git'))) return true; const up = dirname(d); if (up === d) return false; d = up; } };

if (opt('--check') !== undefined) {
  const file = opt('--check'), want = String(opt('--expect-fingerprint') ?? '').replace(/\s+/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) fail('USAGE', '--expect-fingerprint must be the 64-hex fingerprint');
  let seed; try { seed = readFileSync(file, 'utf8').trim(); } catch { fail('CANNOT_READ', 'private key file could not be read'); }
  if (!/^[0-9a-f]{64}$/.test(seed)) fail('PRIVATE_KEY_MALFORMED', 'the file does not contain a 64-hex seed');
  const got = publicOfSeed(seed);
  console.log(JSON.stringify({ match: got.fingerprint === want, keyId: got.keyId, fingerprint: got.fingerprint }));
  process.exit(got.fingerprint === want ? 0 : 1);
}

const environment = opt('--environment'), out = opt('--private-out');
if (environment !== 'staging' && environment !== 'production') fail('USAGE', '--environment must be staging or production (a key is never environment-neutral)');
if (!out) fail('USAGE', '--private-out <file> is required: the private key is never printed');
const generation = opt('--generation') === undefined ? 1 : Number(opt('--generation'));
if (!Number.isInteger(generation) || generation < 1 || generation > 16) fail('USAGE', '--generation must be an integer from 1 to 16');
const target = resolve(out);
if (insideGitWorkTree(dirname(target))) fail('REFUSED', 'the private key file would be inside a git work tree; choose a directory outside every repository');
if (existsSync(target)) fail('REFUSED', 'the private key file already exists; it is never overwritten');
if (!existsSync(dirname(target)) || !statSync(dirname(target)).isDirectory()) fail('REFUSED', 'the directory of --private-out does not exist');

const { privateKey } = generateKeyPairSync('ed25519');
const seedHex = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8_PREFIX.length).toString('hex');
let fd; try { fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); writeSync(fd, seedHex + '\n'); closeSync(fd); } catch { fail('REFUSED', 'the private key file could not be created exclusively'); }
const pub = publicOfSeed(seedHex);
const createdAtUtc = opt('--created-at') ?? new Date().toISOString();
const entry = { keyId: pub.keyId, algorithm: 'Ed25519', fingerprint: pub.fingerprint, publicKey: pub.publicKey, environment, label: `ft-${environment}-${pub.keyId}`, validFromUtc: createdAtUtc, status: 'active', retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false };
console.log(JSON.stringify({ schema: 'ft.signing-key-public/1', environment, generation, keyId: pub.keyId, algorithm: 'Ed25519', fingerprint: pub.fingerprint, publicKey: pub.publicKey, keyLabel: entry.label, createdAtUtc, keyListEntry: entry, privateKeyFile: target, privateKeyPrinted: false }, null, 2));
console.error(`Private key written to ${target} (mode 0600). It was NOT printed. Next steps: docs/enterprise/STAGING_SIGNING_RUNBOOK_R76.md`);
