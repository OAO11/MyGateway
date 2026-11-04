import {spawn} from 'node:child_process';
import fs from 'node:fs';
const cases=[['codex',1000000],['codex',272000],['codex',128000],['claude',1000000],['claude',200000],['claude',272000,'gpt-fixture'],['claude',128000,'gpt-fixture'],['opencode',1000000],['opencode',272000],['opencode',128000],['claude',1000000,undefined,990000]],results=[];
let failure;
try{
 for(const [client,window,model,foreignWindow] of cases){
  await new Promise((resolve,reject)=>{const child=spawn(process.execPath,['scripts/validate-auto-compaction.mjs',`--client=${client}`,`--window=${window}`,...(model?[`--model=${model}`]:[]),...(foreignWindow?[`--foreign-window=${foreignWindow}`]:[])],{windowsHide:true,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code?reject(new Error(`${client} ${window} failed (${code})`)):resolve());});
  const result=JSON.parse(fs.readFileSync(`.test-artifacts/auto-compaction-${client}-${window}${foreignWindow?'-foreign-'+foreignWindow:''}.json`));results.push({client,foreignWindow,version:result.version,window,target:result.configuredPolicy.thresholdTokens,configuredThreshold:result.actualConfiguredThreshold,normalCalls:result.normalCalls,summaryCalls:result.summaryCalls,fixtureDir:result.fixtureDir,passed:result.passed});
 }
 console.log(`ALL ${cases.length} REAL CLI AUTO COMPACTION CASES PASS (local HTTP, synthetic usage; not full-window inference).`);
}catch(e){failure=e;}finally{fs.writeFileSync('.test-artifacts/auto-compaction-clients.json',JSON.stringify({passed:!failure,validation:'Real native automatic compaction and summary carry-forward. Usage counters are synthetic; real provider capacity and summary quality are not validated.',results,error:failure?.message},null,2));}
if(failure)throw failure;
