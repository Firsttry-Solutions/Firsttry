// LMR-01 static log-hygiene scanner. Pure AST analysis of console.* calls (and hash-mislabel assignments) under src/.
// Rules (each finding is counted per file; tests/ci/log_hygiene_ratchet_r77.test.ts ratchets them against tests/ci/log_hygiene_baseline_r77.json):
//   TENANT_RAW   a console.* argument that mentions a raw tenant/installation/site identifier (tenantKey, tenantAri, tenantId, cloudId, installationId, siteUrl, hostUrl)
//   ERROR_RAW    a console.* argument that is a raw caught error (err/error/e/...), `${err}`, String(err), JSON.stringify(err), or err.message / err.stack / err.cause
//   REQUEST_RAW  a console.* argument that is a raw request/payload/context object or JSON.stringify of one
//   RESPONSE_RAW a console.* argument (or object property value, also shorthand) that is a whole reply / envelope / snapshot / result object, JSON.stringify of one, or a variable that was
//                assigned JSON.stringify(...) of one earlier in the same file (so `const w = JSON.stringify(reply); console.log({ json: w })` is seen)
//   HASH_MISLABEL an identifier/property named *hash* whose value is a substring/slice/substr of a tenant identifier (a prefix is not a hash)
// No suppression comments are honoured: there is no ignore mechanism, by design.
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const TENANT = new Set(['tenantKey', 'tenantAri', 'tenantId', 'cloudId', 'installationId', 'siteUrl', 'hostUrl']);
const ERR = /^(e|e\d|err|err\d|error|ex|exc|exception|caught|cause|\w+Err|\w+Error|storageErr|saveErr|closeErr)$/;
const REQ = /^(req|request|payload|context|event|body|ctx)$/;
const ERRTEXT = /^(errMsg|errorMsg|errorMessage|errMessage|backfillErrorMsg|errText)$/;
const SANITISERS = new Set(['tenantRef', 'errorFields', 'redactHttpObject']);
const RESP = /^(wireJson|wire|reply|replyJson|response|responseJson|res|envelope|envelopeJson|snapshot|snapshots|snap|result|results|dashboard|dashboardState|dashState|safe|normalized|handlerResult|raw|rawJson|body|bodyJson|json|serialized|serialised|dump|payloadJson)$/;
const CONSOLE = new Set(['log', 'warn', 'error', 'info', 'debug']);

export function scanSource(text, fileName = 'x.ts') {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = { TENANT_RAW: 0, ERROR_RAW: 0, REQUEST_RAW: 0, RESPONSE_RAW: 0, HASH_MISLABEL: 0 };
  // names assigned a serialisation of a non-literal value anywhere in the file (a response turned into text in a variable first)
  const TEXTED = new Set();
  (function collect(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText(sf) === 'JSON.stringify' && n.initializer.arguments[0] && !ts.isObjectLiteralExpression(n.initializer.arguments[0]) && !ts.isArrayLiteralExpression(n.initializer.arguments[0]) && !(ts.isCallExpression(n.initializer.arguments[0]) && ts.isIdentifier(n.initializer.arguments[0].expression) && SANITISERS.has(n.initializer.arguments[0].expression.text))) TEXTED.add(n.name.text);
    ts.forEachChild(n, collect);
  })(sf);
  const respValue = (e) => {
    if (!e) return false;
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return respValue(e.expression);
    if (ts.isIdentifier(e)) return RESP.test(e.text) || TEXTED.has(e.text);
    if (ts.isCallExpression(e) && ['JSON.stringify', 'String', 'util.inspect', 'inspect'].includes(e.expression.getText(sf))) return e.arguments.length > 0 && respValue(e.arguments[0]);
    if (ts.isTemplateExpression(e)) return e.templateSpans.some((sp) => respValue(sp.expression));
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return respValue(e.left) || respValue(e.right);
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(e.operatorToken.kind)) return respValue(e.left) || respValue(e.right);
    if (ts.isConditionalExpression(e)) return respValue(e.whenTrue) || respValue(e.whenFalse);
    return false;
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console' && CONSOLE.has(node.expression.name.text)) {
      const flags = new Set();
      const respHit = (a) => { if (ts.isCallExpression(a) && a.expression.getText(sf) === 'JSON.stringify' && a.arguments[0]) return respHit(a.arguments[0]); if (respValue(a)) return true; if (ts.isObjectLiteralExpression(a)) return a.properties.some((p) => (ts.isPropertyAssignment(p) && respValue(p.initializer)) || (ts.isShorthandPropertyAssignment(p) && (RESP.test(p.name.text) || TEXTED.has(p.name.text))) || (ts.isSpreadAssignment(p) && respValue(p.expression))); return false; };
      if (node.arguments.some(respHit)) flags.add('RESPONSE_RAW');
      for (const arg of node.arguments) {
        // a bare identifier / template / call that mentions a sensitive name (property NAMES in object keys such as {tenantRef: ...} are not mentions)
        const ids = [];
        const walk = (n) => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SANITISERS.has(n.expression.text)) return; // tenantRef(x) / errorFields(e): the sanctioned reductions
          if (ts.isIdentifier(n) && !(n.parent && ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n && !(TENANT.has(n.text) && ts.isPropertyAccessExpression(n.parent)))) ids.push(n);
          else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.name) && TENANT.has(n.name.text)) ids.push(n.name);
          ts.forEachChild(n, walk);
        };
        walk(arg);
        for (const id of ids) {
          if (TENANT.has(id.text) && !(id.parent && ts.isPropertyAccessExpression(id.parent) && id.parent.expression === id && ['source', 'kind', 'length'].includes(id.parent.name.text))) flags.add('TENANT_RAW');
          if (ERR.test(id.text)) flags.add('ERROR_RAW');
          if (ERRTEXT.test(id.text)) flags.add('ERROR_RAW');
          if (REQ.test(id.text) && !(id.parent && (ts.isPropertyAccessExpression(id.parent) || ts.isElementAccessExpression(id.parent)) && id.parent.expression === id)) flags.add('REQUEST_RAW');
        }
        // err.name alone and `err instanceof Error ? ...` guards are not content; handled below by excluding pure `.name` / `.code` / `instanceof` uses
      }
      // exclude calls whose only error mentions are `.name`, `.code` or `instanceof` (class / code only)
      if (flags.has('ERROR_RAW')) {
        let onlySafe = true;
        const hasText = node.arguments.some((a) => { let h = false; const w = (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SANITISERS.has(n.expression.text)) return; if (ts.isIdentifier(n) && ERRTEXT.test(n.text) && !(n.parent && ts.isPropertyAssignment(n.parent) && n.parent.name === n)) h = true; ts.forEachChild(n, w); }; w(a); return h; });
        if (hasText) onlySafe = false;
        for (const arg of node.arguments) {
          const walk = (n) => {
            if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SANITISERS.has(n.expression.text)) return;
            if (ts.isIdentifier(n) && ERR.test(n.text) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && !['message', 'stack', 'cause'].includes(n.parent.name.text)) && !(n.parent && ts.isBinaryExpression(n.parent) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.parent.operatorToken.kind)) && !(n.parent && ts.isBinaryExpression(n.parent) && n.parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) && !(n.parent && ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !(n.parent && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) onlySafe = false;
            ts.forEachChild(n, walk);
          };
          walk(arg);
        }
        if (onlySafe) flags.delete('ERROR_RAW');
      }
      for (const f of flags) found[f]++;
    }
    if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && node.initializer && /hash/i.test(node.name.getText(sf))) {
      const init = node.initializer;
      if (ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && ['substring', 'slice', 'substr'].includes(init.expression.name.text) && /tenant|cloud|install|site/i.test(init.expression.expression.getText(sf)) && !/hash|ref/i.test(init.expression.expression.getText(sf))) found.HASH_MISLABEL++;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

export function listSourceFiles(root) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) { if (['node_modules', 'dist', 'build', '__tests__', '__mocks__'].includes(n) || p.endsWith(join('src', 'gadget-ui'))) continue; walk(p); }
      else if (/\.(ts|tsx)$/.test(n) && !/\.(test|spec)\.tsx?$/.test(n) && !n.endsWith('.d.ts')) out.push(p);
    }
  };
  walk(join(root, 'src'));
  return out.sort();
}

export function scanTree(root) {
  const res = {};
  for (const f of listSourceFiles(root)) {
    const r = scanSource(readFileSync(f, 'utf8'), f);
    const rel = relative(root, f).split(sep).join('/');
    for (const [k, v] of Object.entries(r)) if (v > 0) (res[rel] ??= {})[k] = v;
  }
  return res;
}

if (process.argv[1] && process.argv[1].endsWith('log_hygiene_scan.mjs')) {
  const res = scanTree(process.cwd());
  const totals = {};
  for (const r of Object.values(res)) for (const [k, v] of Object.entries(r)) totals[k] = (totals[k] ?? 0) + v;
  if (process.argv.includes('--write')) { (await import('node:fs')).writeFileSync('tests/ci/log_hygiene_baseline_r77.json', JSON.stringify({ schema: 'ft.log-hygiene-baseline.v1', note: 'Counts may only shrink (tests/ci/log_hygiene_ratchet_r77.test.ts). Not an exemption list: fix and lower. No suppression mechanism exists.', files: res }, null, 1) + '\n'); }
  console.log(JSON.stringify({ files: Object.keys(res).length, totals }));
}
