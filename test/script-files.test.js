import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {ScriptRegistry, validateScript, scriptFingerprint} from '../src/core/script-registry.js';
const base=path.resolve('.test-artifacts/script-files-tests');fs.mkdirSync(base,{recursive:true});
const codec={encrypt:s=>Buffer.from('fixture:'+s).toString('base64'),decrypt:s=>{const raw=Buffer.from(s,'base64').toString();if(!raw.startsWith('fixture:'))throw new Error('bad fixture cipher');return raw.slice(8);}};
const code='const http=require("node:http");module.exports.createProxyServer=()=>http.createServer((q,s)=>s.end("managed-copy"));';
const hash=text=>createHash('sha256').update(text).digest('hex');
const filename=s=>`${s.id}-${hash(s.code)}.cjs`;
function fixture(t){const root=fs.mkdtempSync(path.join(base,'case-')),data=path.join(root,'data'),scripts=path.join(root,'script');fs.mkdirSync(data);t.after(()=>{const real=fs.realpathSync(root);assert.equal(path.dirname(real),fs.realpathSync(base));fs.rmSync(real,{recursive:true,force:true});});return{root,data,scripts,file:path.join(data,'scripts','registry.json'),registry:()=>new ScriptRegistry(data,codec)};}
function draft(overrides={}){return validateScript({name:'Managed proxy',code,enabled:true,providerIds:['p_a'],...overrides},undefined,['p_a']);}
function save(registry,input=draft()){return registry.save(input,['p_a'],{approved:scriptFingerprint(input)});}
function legacy(f,items){fs.mkdirSync(path.dirname(f.file),{recursive:true});fs.writeFileSync(f.file,JSON.stringify({version:1,encrypted:codec.encrypt(JSON.stringify(items))}));return fs.readFileSync(f.file,'utf8');}

test('managed copy is a regular independent file alongside data, not a reference to the original',t=>{
 const f=fixture(t),registry=f.registry(),original=path.join(f.root,'temporary-import.cjs');fs.writeFileSync(original,code);const s=save(registry,draft({code:fs.readFileSync(original,'utf8')}));
 assert.equal(s.managedPath,path.join(f.scripts,filename(s)));assert.equal(path.dirname(f.scripts),path.dirname(f.data));assert.equal(fs.readFileSync(s.managedPath,'utf8'),code);assert.equal(fs.statSync(s.managedPath).nlink,1);assert.notEqual(fs.statSync(s.managedPath).ino,fs.statSync(original).ino);
 fs.unlinkSync(original);assert.equal(registry.binding('p_a').code,code);assert.equal(f.registry().binding('p_a').code,code);assert.ok(!fs.readFileSync(f.file,'utf8').includes('node:http'));assert.equal(registry.list()[0].code,undefined);assert.equal(registry.list()[0].storageStatus,'ready');
});
test('legacy encrypted scripts migrate using saved code, preserving approval, bindings, IDs and timestamps',t=>{
 const f=fixture(t),s=draft();s.approval=scriptFingerprint(s);const raw=legacy(f,[s]);const registry=f.registry(),loaded=registry.get(s.id);
 assert.equal(loaded.code,s.code);assert.equal(loaded.createdAt,s.createdAt);assert.equal(loaded.updatedAt,s.updatedAt);assert.deepEqual(loaded.providerIds,s.providerIds);assert.equal(loaded.approval,s.approval);assert.equal(registry.binding('p_a').code,s.code);assert.equal(fs.readFileSync(loaded.managedPath,'utf8'),s.code);assert.notEqual(fs.readFileSync(f.file,'utf8'),raw);assert.equal(JSON.parse(fs.readFileSync(f.file)).version,2);assert.equal(JSON.parse(codec.decrypt(JSON.parse(fs.readFileSync(f.file)).encrypted))[0].code,s.code);assert.equal(f.registry().list()[0].approved,true);
});
test('legacy migration never overwrites a conflicting target and can retry without losing encrypted code',t=>{
 const f=fixture(t),s=draft();s.approval=scriptFingerprint(s);const raw=legacy(f,[s]);fs.mkdirSync(f.scripts);const destination=path.join(f.scripts,filename(s));fs.writeFileSync(destination,'unrelated bytes');const registry=f.registry();
 assert.equal(fs.readFileSync(destination,'utf8'),'unrelated bytes');assert.equal(fs.readFileSync(f.file,'utf8'),raw);assert.equal(registry.list()[0].approved,false);assert.throws(()=>registry.binding('p_a'),/迁移|冲突|覆盖/);fs.unlinkSync(destination);assert.equal(f.registry().binding('p_a').code,s.code);
});
test('failed directory creation preserves legacy encrypted registry; no AppData fallback',t=>{
 const f=fixture(t),s=draft();s.approval=scriptFingerprint(s);const raw=legacy(f,[s]);fs.writeFileSync(f.scripts,'not a directory');const registry=f.registry();assert.equal(fs.readFileSync(f.file,'utf8'),raw);assert.equal(fs.readFileSync(f.scripts,'utf8'),'not a directory');assert.equal(registry.list()[0].approved,false);assert.throws(()=>registry.binding('p_a'),/目录|迁移|路径/);assert.throws(()=>save(registry,{...s,name:'Renamed'}),/目录|路径/);
});
test('external edits cannot execute with old approval; editor returns actual code for explicit reapproval',t=>{
 const f=fixture(t),registry=f.registry(),saved=save(registry),changed=code+'\n// externally changed';fs.writeFileSync(saved.managedPath,changed);assert.throws(()=>registry.binding('p_a'),/变化|修改|确认/);assert.equal(registry.list()[0].approved,false);assert.equal(registry.list()[0].storageStatus,'changed');const edit=registry.get(saved.id);assert.equal(edit.code,changed);assert.ok(registry.needsApproval(edit));assert.throws(()=>registry.save(edit,['p_a']),/确认/);const updated=save(registry,edit);assert.notEqual(updated.managedPath,saved.managedPath);assert.equal(registry.binding('p_a').code,changed);assert.equal(fs.readFileSync(saved.managedPath,'utf8'),changed,'changed old copy must not be destroyed implicitly');assert.equal(f.registry().binding('p_a').code,changed);
});
test('missing managed file is not silently replaced or executed from backup, explicit save restores it',t=>{
 const f=fixture(t),registry=f.registry(),s=save(registry);fs.unlinkSync(s.managedPath);const reopened=f.registry();assert.equal(fs.existsSync(s.managedPath),false);assert.equal(reopened.list()[0].storageStatus,'missing');assert.throws(()=>reopened.binding('p_a'),/缺失|不存在|恢复/);const edit=reopened.get(s.id);assert.equal(edit.code,code);reopened.save(edit,['p_a']);assert.equal(reopened.binding('p_a').code,code);assert.equal(fs.readFileSync(s.managedPath,'utf8'),code);
});
test('source and registry write failures leave the old approved revision and binding intact',t=>{
 const f=fixture(t),registry=f.registry(),s=save(registry),raw=fs.readFileSync(f.file,'utf8'),edit=draft({...s,code:code+'\n// next'});const originalEncrypt=codec.encrypt;codec.encrypt=()=>{throw new Error('fixture encryption unavailable');};try{assert.throws(()=>save(registry,edit),/encryption/);}finally{codec.encrypt=originalEncrypt;}
 assert.equal(registry.binding('p_a').code,code);assert.equal(fs.readFileSync(f.file,'utf8'),raw);assert.deepEqual(fs.readdirSync(f.scripts),[filename(s)]);
 const write=fs.writeFileSync;const mock=t.mock.method(fs,'writeFileSync',function(file,...args){if(typeof file==='string'&&file.startsWith(f.file+'.tmp-'))throw Object.assign(new Error('fixture disk full'),{code:'ENOSPC'});return write.call(fs,file,...args);});assert.throws(()=>save(registry,edit),/disk full/);mock.mock.restore();assert.equal(registry.binding('p_a').code,code);assert.equal(fs.readFileSync(f.file,'utf8'),raw);assert.deepEqual(fs.readdirSync(f.scripts),[filename(s)]);
});
test('same-name imports cannot collide; save then delete cleans only verified managed copies, not originals/logs',t=>{
 const f=fixture(t),registry=f.registry(),s=save(registry);const original=path.join(f.root,'original.cjs');fs.writeFileSync(original,code);const logs=path.join(f.data,'scripts','logs.sqlite');fs.writeFileSync(logs,'keep log history');const unrelated=path.join(f.scripts,'unmanaged.cjs');fs.writeFileSync(unrelated,'keep user file');
 assert.throws(()=>save(registry,draft()),/重复/);const next=save(registry,draft({...s,code:code+'\n// new revision'}));assert.equal(fs.existsSync(s.managedPath),false);registry.remove(next.id);assert.equal(fs.existsSync(next.managedPath),false);assert.equal(fs.readFileSync(original,'utf8'),code);assert.equal(fs.readFileSync(logs,'utf8'),'keep log history');assert.equal(fs.readFileSync(unrelated,'utf8'),'keep user file');assert.equal(f.registry().list().length,0);
});
test('managed directory junctions, file hardlinks and forged paths never read or overwrite an external file',t=>{
 const f=fixture(t),outside=path.join(f.root,'outside');fs.mkdirSync(outside);fs.symlinkSync(outside,f.scripts,'junction');const registry=f.registry();assert.throws(()=>save(registry),/链接|路径/);assert.equal(fs.readdirSync(outside).length,0);fs.unlinkSync(f.scripts);fs.mkdirSync(f.scripts);const s=save(registry),victim=path.join(outside,'do-not-touch.cjs');fs.writeFileSync(victim,code);fs.unlinkSync(s.managedPath);fs.linkSync(victim,s.managedPath);assert.throws(()=>registry.binding('p_a'),/链接|读取|路径/);assert.equal(registry.list()[0].approved,false);registry.remove(s.id);assert.equal(fs.readFileSync(victim,'utf8'),code);fs.unlinkSync(s.managedPath);
 const forged={...draft(),managedFile:'../../outside/do-not-touch.cjs'};fs.writeFileSync(f.file,JSON.stringify({version:2,encrypted:codec.encrypt(JSON.stringify([forged]))}));assert.throws(()=>f.registry(),/脚本配置/);assert.equal(fs.readFileSync(victim,'utf8'),code);
});
test('oversized or non-UTF8 managed contents are rejected before execution and remain recoverable metadata',t=>{
 const f=fixture(t),registry=f.registry(),s=save(registry);fs.writeFileSync(s.managedPath,Buffer.alloc(512*1024+1,65));assert.throws(()=>registry.binding('p_a'),/512|读取|大小/);assert.equal(registry.list()[0].approved,false);assert.equal(registry.get(s.id).code,code);fs.writeFileSync(s.managedPath,Buffer.from([0xff,0xfe,0xfd]));assert.throws(()=>registry.binding('p_a'),/UTF|读取|编码/);assert.equal(registry.list()[0].approved,false);
});
