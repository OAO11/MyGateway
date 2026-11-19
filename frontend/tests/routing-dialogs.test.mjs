import test from 'node:test';
import assert from 'node:assert/strict';
import {previewMarkup,routeMarkup} from '../src/features/clients/routing-dialogs.ts';

const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const ui={esc,icon:()=>''};
test('preview groups each file once, shows the real level and explains a removed override',()=>{
 const row={file:'C:\\test\\config.toml',field:'model_reasoning_effort',kind:'remove',before:'max',after:'未设置'};
 const out=previewMarkup([row,{...row,field:'model',kind:'update',before:'<test>',after:'new'}],ui);
 assert.equal((out.match(/class="diff-file"/g)||[]).length,1);
 for(const s of ['当前值','保存后','max','未设置','改用所选模型','2 项更改','&lt;test&gt;'])assert.ok(out.includes(s));
 assert.doesNotMatch(out,/<test>|受管配置差异/);
 assert.match(previewMarkup([],ui),/配置已一致/);
});
test('route details distinguish a local inspection from a generated test',()=>{
 const r={provider:'<upstream>',keyLabel:'office',model:'m',protocol:'responses',last:null};
 const out=routeMarkup(r,esc);assert.match(out,/最近真实请求/);assert.match(out,/暂无记录/);assert.match(out,/&lt;upstream&gt;/);assert.doesNotMatch(out,/验证通过|<upstream>/);
 assert.match(routeMarkup({...r,last:{startedAt:1000,status:200,outcome:'success'}},esc),/HTTP 200/);
});
