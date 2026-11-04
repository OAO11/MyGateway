import assert from'node:assert/strict';import fs from'node:fs';import path from'node:path';import {execFileSync}from'node:child_process';import {createRequire}from'node:module';
const require=createRequire(import.meta.url),electron=require('electron'),base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'storage-multiprocess-'));const results=[];
for(const action of ['legacy','migrate','reopen']){
 const output=path.join(root,action+'.json');execFileSync(electron,['scripts/storage-process-fixture.cjs',action,root,output],{windowsHide:true,stdio:'pipe',timeout:30000});const r=JSON.parse(fs.readFileSync(output));assert.equal(r.ok,true);assert.equal(r.keyVerified,true);assert.equal(r.providers,1);
 if(action!=='legacy'){assert.equal(r.migration,'complete');assert.equal(r.legacyGone,true);}results.push(r);
}
fs.writeFileSync('.test-artifacts/storage-multiprocess.json',JSON.stringify({passed:true,root,results,checks:['separate old profile process','Local State preserved before ready','real DPAPI provider and backups decrypted after relocation','old AppData fixture removed','subsequent cold restart works']},null,2));console.log('COLD-PROCESS LEGACY -> DATA MIGRATION -> REOPEN PASS');
