// ruleid: ft-hardcoded-api-tokens
const slackToken = "@@SLACK@@";
// ruleid: ft-hardcoded-api-tokens, forge-hardcoded-credentials
const atl = "@@ATBB@@";
// ruleid: ft-hardcoded-api-tokens
const apiSecret = "@@HEX32@@";
// ruleid: ft-hardcoded-api-tokens
let userToken = "@@HEX48@@";
// ok: ft-hardcoded-api-tokens
const buildSha = "e76695552e4e21790c86d577bef9624894ef397d";
// ok: ft-hardcoded-api-tokens
const GENESIS_HASH = "0000000000000000000000000000000000000000000000000000000000000000";
// ok: ft-hardcoded-api-tokens
const label = "hello world";
// ruleid: ft-private-key-in-code
const pem = "@@PEMPRIV@@";
// ok: ft-private-key-in-code
const pub = "-----BEGIN PUBLIC KEY-----";
// ruleid: ft-aws-access-key
const aws = "@@AWS@@";
// ok: ft-aws-access-key
const awsLike = "AKIA-short";
// ruleid: ft-jwt-token-hardcoded, forge-hardcoded-credentials
const jwt1 = "@@JWT@@";
// ok: ft-jwt-token-hardcoded
const notJwt = "eyJ-only-one-part";
// ruleid: ft-hardcoded-password
const password = "@@PASSWD@@";
// ruleid: ft-hardcoded-password
let PASSWORD = "@@PASSWD@@";
// ok: ft-hardcoded-password
const passwordFromEnv = process.env.PW;
// ruleid: ft-hardcoded-api-tokens, forge-hardcoded-credentials
const forgeTok = "@@ATBB@@";
// ok: ft-hardcoded-api-tokens, forge-hardcoded-credentials
const plain = "short";
