// Usage: (cd growth && python3 -m http.server 8766 &) ; node verifier/tests/browser_verifier_parity.cjs
// Compares the browser verifier with the Node verifier on every fixture, checks the UI paths, the size limit and network isolation.
const { chromium } = require('playwright'); const { spawnSync } = require('child_process'); const fs=require('fs');
const path=require('path'); const ROOT=path.resolve(__dirname,'..')+'/'; const NODE_VERIFIER=path.resolve(__dirname,'../../../atlassian/forge-app/tools/verify_evidence_pack.mjs');
(async()=>{
  const b=await chromium.launch(); const ctx=await b.newContext(); const p=await ctx.newPage(); const external=[]; const blocked=[];
  p.on('request',r=>{ if(!r.url().startsWith('http://localhost:8766')&&!r.url().startsWith('data:')) external.push(r.url()); });
  p.on('console',m=>{ if(/Content Security Policy/i.test(m.text())) blocked.push(m.text().slice(0,80)); });
  await p.goto('http://localhost:8766/verifier/index.html');
  const rows=[]; let mismatches=0;
  for (const f of fs.readdirSync(ROOT+'fixtures').sort()) {
    const buf=fs.readFileSync(ROOT+'fixtures/'+f);
    const node=spawnSync('node',[NODE_VERIFIER,ROOT+'fixtures/'+f],{encoding:'utf8'});
    const nodeOk=node.status===0;
    const r=await p.evaluate(async (arr)=>{ try{ const x=await window.__ftVerify(new Uint8Array(arr)); return {ok:x.ok,f:x.failures.map(s=>s.split(':')[0])}; }catch(e){ return {ok:false,f:['EXCEPTION '+e.message]}; } }, Array.from(buf));
    const nodeCodes=(node.stdout.match(/ - ([A-Z_]+)/g)||[]).map(s=>s.slice(3));
    const same = nodeOk===r.ok; if(!same) mismatches++;
    rows.push([f, 'node:'+(nodeOk?'PASS':'FAIL'), 'browser:'+(r.ok?'PASS':'FAIL'), same?'agree':'DISAGREE', r.f.slice(0,3).join(',')]);
  }
  rows.forEach(r=>console.log(r.join(' | ')));
  // UI path: file input + displayed text
  await p.setInputFiles('#file', ROOT+'fixtures/valid.zip'); await p.waitForTimeout(500); console.log('UI valid ->', (await p.textContent('#result')).slice(0,60));
  await p.setInputFiles('#file', ROOT+'fixtures/modified-evidence.zip'); await p.waitForTimeout(500); console.log('UI modified ->', (await p.textContent('#result')).slice(0,80));
  // oversize via 26MB file
  fs.writeFileSync('/tmp/big.zip', Buffer.alloc(26*1024*1024)); await p.setInputFiles('#file','/tmp/big.zip'); await p.waitForTimeout(800); console.log('UI oversize ->', (await p.textContent('#result')).slice(0,70));
  // network isolation: page script attempts fetch
  const net=await p.evaluate(async()=>{ try{ await fetch('https://example.com/'); return 'FETCH_ALLOWED'; }catch(e){ return 'FETCH_BLOCKED'; } });
  console.log('fetch attempt:', net, '| external requests:', external.length, '| mismatches:', mismatches, '| CSP messages:', blocked.length);
  await b.close();
})();
