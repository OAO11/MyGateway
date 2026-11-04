import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {resolveStorageLayout,prepareStorage,finishStorage,prepareEncryptionState,verifyCredentials}=require('../src/desktop/storage.cjs');
const base=path.resolve('.test-artifacts/storage-unit');fs.mkdirSync(base,{recursive:true});
const codec={encrypt:s=>'encrypted:'+Buffer.from(s).toString('base64'),decrypt:s=>{assert.ok(s.startsWith('encrypted:'));return Buffer.from(s.slice(10),'base64').toString();}};
function fixture(t){
 const root=fs.mkdtempSync(path.join(base,'case-'));
 t.after(()=>{const absolute=fs.realpathSync(root);assert.equal(path.dirname(absolute).toLowerCase(),fs.realpathSync(base).toLowerCase());fs.rmSync(absolute,{recursive:true,force:true});});
 const layout=resolveStorageLayout({packaged:true,execPath:path.join(root,'install','My Gateway.exe'),appData:path.join(root,'AppData'),env:{}});
 return {root,layout};
}
function write(file,content){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof content==='string'?content:JSON.stringify(content));}
function legacy(layout){
 write(path.join(layout.legacyDir,'state.json'),{version:1,gatewayToken:codec.encrypt('gateway-token'),providers:[{id:'a',secret:codec.encrypt('provider-key')}],clients:{},syncStatus:{}});
 write(path.join(layout.legacyDir,'backups','claude.json'),{version:2,files:[{original:codec.encrypt('original'),applied:codec.encrypt('applied'),desired:codec.encrypt('desired')}]});
 write(path.join(layout.legacyDir,'backups','safety','snapshot.json'),{files:[{content:codec.encrypt('config')}]});
 write(path.join(layout.legacyDir,'Cache','fixture.bin'),'cache contents');
 fs.mkdirSync(path.join(layout.legacyDir,'empty'),{recursive:true});
}
test('packaged layout uses original portable EXE directory, never extraction temp',()=>{
 const options={packaged:true,execPath:'C:\\Temp\\extract\\My Gateway.exe',appData:'C:\\Users\\u\\AppData\\Roaming',pathImpl:path.win32};
 let l=resolveStorageLayout({...options,env:{PORTABLE_EXECUTABLE_FILE:'D:\\Apps\\Gateway\\My-Gateway.exe',PORTABLE_EXECUTABLE_DIR:'D:\\wrong'}});
 assert.equal(l.dataDir,'D:\\Apps\\Gateway\\data');assert.equal(l.profileDir,'D:\\Apps\\Gateway\\data\\profile');assert.equal(l.mode,'portable');
 l=resolveStorageLayout({...options,env:{PORTABLE_EXECUTABLE_DIR:'E:\\Portable'}});assert.equal(l.dataDir,'E:\\Portable\\data');
 l=resolveStorageLayout({...options,execPath:'E:\\Apps\\Gateway\\My Gateway.exe',env:{}});assert.equal(l.dataDir,'E:\\Apps\\Gateway\\data');assert.equal(l.mode,'installed');
 assert.throws(()=>resolveStorageLayout({...options,env:{PORTABLE_EXECUTABLE_FILE:'relative.exe'}}),/绝对路径/);
});
test('development and fixture roots never migrate production AppData',t=>{
 const {root}=fixture(t);const l=resolveStorageLayout({packaged:false,projectRoot:root,env:{MY_GATEWAY_TEST_DATA:path.join(root,'isolated')},appData:path.join(root,'real')});
 assert.equal(l.profileDir,path.join(root,'isolated'));assert.equal(l.legacyDir,null);assert.equal(l.mode,'test');
 const dev=resolveStorageLayout({packaged:false,projectRoot:root,env:{},appData:path.join(root,'real')});assert.equal(dev.dataDir,path.join(root,'.dev-data'));assert.equal(dev.legacyDir,null);
});
test('copy and hash verification precede credential validation and source removal; repeat boot is idempotent',t=>{
 const {layout}=fixture(t);legacy(layout);const initial=fs.readFileSync(path.join(layout.legacyDir,'state.json'));
 let s=prepareStorage(layout);assert.equal(s.status,'copied');assert.ok(fs.existsSync(layout.legacyDir));
 assert.deepEqual(fs.readFileSync(path.join(layout.profileDir,'state.json')),initial);
 s=finishStorage(layout,codec);assert.equal(s.status,'complete');assert.equal(s.files,4);assert.ok(s.bytes>0);assert.equal(fs.existsSync(layout.legacyDir),false);
 assert.ok(fs.existsSync(path.join(layout.profileDir,'backups','safety','snapshot.json')));assert.ok(fs.existsSync(path.join(layout.profileDir,'empty')));
 assert.equal(prepareStorage(layout).status,'complete');assert.equal(finishStorage(layout,codec).status,'complete');
});
test('unreadable cross-machine provider secret prevents cleanup and never resets state',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);
 const raw=fs.readFileSync(path.join(layout.profileDir,'state.json'));
 assert.throws(()=>finishStorage(layout,{decrypt:s=>{if(s===codec.encrypt('provider-key'))throw new Error('DPAPI failed');return codec.decrypt(s);}}),/Windows|凭据/);
 assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));assert.deepEqual(fs.readFileSync(path.join(layout.profileDir,'state.json')),raw);
 assert.equal(finishStorage(layout,codec).status,'complete');
});
test('encrypted backup validation is required before cleanup',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);
 assert.throws(()=>finishStorage(layout,{decrypt:s=>{if(s===codec.encrypt('config'))throw new Error('bad backup');return codec.decrypt(s);}}),/Windows|备份|凭据/);
 assert.ok(fs.existsSync(layout.legacyDir));
});
test('copy failure preserves source and staged transaction resumes on next launch',t=>{
 const {layout}=fixture(t);legacy(layout);
 assert.throws(()=>prepareStorage(layout,{copyFile:()=>{const e=new Error('disk full');e.code='ENOSPC';throw e;}}),/复制|空间|disk/);
 assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));assert.equal(fs.existsSync(path.join(layout.profileDir,'state.json')),false);
 assert.equal(prepareStorage(layout).status,'copied');assert.equal(finishStorage(layout,codec).status,'complete');
});
test('corrupt copied bytes fail hashes before removing any original file',t=>{
 const {layout}=fixture(t);legacy(layout);
 assert.throws(()=>prepareStorage(layout,{copyFile:(s,d)=>{fs.copyFileSync(s,d);fs.appendFileSync(d,'bad');}}),/校验/);
 assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));assert.ok(fs.existsSync(path.join(layout.legacyDir,'Cache','fixture.bin')));
});
test('existing target is never overwritten or merged silently; legacy remains',t=>{
 const {layout}=fixture(t);legacy(layout);write(path.join(layout.profileDir,'state.json'),{version:1,gatewayToken:codec.encrypt('different'),providers:[]});
 const original=fs.readFileSync(path.join(layout.profileDir,'state.json'));
 const s=prepareStorage(layout);assert.equal(s.status,'conflict');assert.deepEqual(fs.readFileSync(path.join(layout.profileDir,'state.json')),original);
 assert.equal(finishStorage(layout,codec).status,'conflict');assert.ok(fs.existsSync(layout.legacyDir));
});
test('changes/new files in source after copy refuse cleanup rather than dropping updates',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);write(path.join(layout.legacyDir,'Cache','new.bin'),'new');
 const s=finishStorage(layout,codec);assert.equal(s.status,'cleanup-pending');assert.match(s.message,/变化|新增/);assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
});
test('source file in use leaves retryable cleanup, next boot removes only verified remaining originals',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);
 const s=finishStorage(layout,codec,{unlink:file=>{if(file.endsWith('state.json')){const e=new Error('file in use');e.code='EBUSY';throw e;}fs.unlinkSync(file);}});
 assert.equal(s.status,'cleanup-pending');assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
 assert.equal(prepareStorage(layout).status,'cleanup-pending');assert.equal(finishStorage(layout,codec).status,'complete');
});
test('hard-linked or junction source is rejected before copying/deletion',t=>{
 const {root,layout}=fixture(t);legacy(layout);const out=path.join(root,'outside.txt');write(out,'do not touch');
 fs.linkSync(out,path.join(layout.legacyDir,'linked'));
 assert.throws(()=>prepareStorage(layout),/链接/);assert.equal(fs.readFileSync(out,'utf8'),'do not touch');
});
test('data directory junction is rejected, not treated as a portable root',t=>{
 const {root,layout}=fixture(t);const out=path.join(root,'outside');fs.mkdirSync(out);fs.mkdirSync(path.dirname(layout.dataDir),{recursive:true});fs.symlinkSync(out,layout.dataDir,'junction');
 t.after(()=>{if(fs.existsSync(layout.dataDir))fs.unlinkSync(layout.dataDir);});
 assert.throws(()=>prepareStorage(layout),/链接|真实路径/);assert.deepEqual(fs.readdirSync(out),[]);
});
test('malformed migration journal cannot redirect cleanup outside known legacy root',t=>{
 const {root,layout}=fixture(t);legacy(layout);prepareStorage(layout);
 const journal=path.join(layout.dataDir,'storage-migration.json');const j=JSON.parse(fs.readFileSync(journal));j.source=path.join(root,'other');write(journal,j);
 assert.throws(()=>finishStorage(layout,codec),/迁移|路径/);assert.ok(fs.existsSync(layout.legacyDir));
});
test('unwritable/non-directory data root fails explicitly without AppData fallback',t=>{
 const {layout}=fixture(t);write(layout.dataDir,'not a directory');assert.throws(()=>prepareStorage(layout),/目录|写入/);assert.equal(fs.existsSync(layout.legacyDir),false);
});
test('other My Gateway process guard prevents migration but never kills CLI processes',t=>{
 const {layout}=fixture(t);legacy(layout);assert.throws(()=>prepareStorage(layout,{guardLegacy:()=>{throw new Error('请关闭另一个 My Gateway');}}),/另一个 My Gateway/);
 assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
});
test('even existing profiles validate every credential before Store can rewrite anything',t=>{
 const {layout}=fixture(t);write(path.join(layout.profileDir,'state.json'),{version:1,gatewayToken:codec.encrypt('token'),providers:[{secret:'invalid-cipher'}]});
 const original=fs.readFileSync(path.join(layout.profileDir,'state.json'));assert.throws(()=>verifyCredentials(layout.profileDir,codec),/Windows|凭据/);assert.deepEqual(fs.readFileSync(path.join(layout.profileDir,'state.json')),original);
});
test('target corruption after staging prevents source cleanup',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);fs.writeFileSync(path.join(layout.profileDir,'Cache','fixture.bin'),'corrupt');
 assert.equal(finishStorage(layout,codec).status,'cleanup-pending');assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
});

test('legacy Local State is seeded into browser before ready and reboots do not replace it',t=>{
 const {layout}=fixture(t);const key=Buffer.from('DPAPIprotected-key').toString('base64');write(path.join(layout.profileDir,'state.json'),'fixture');write(path.join(layout.profileDir,'Local State'),{os_crypt:{encrypted_key:key}});let checked=0;
 assert.equal(prepareEncryptionState(layout,{validateKey:value=>{assert.equal(value,key);checked++;}}).seeded,true);
 assert.equal(prepareEncryptionState(layout,{validateKey:()=>checked++}).seeded,false);assert.equal(checked,2);assert.deepEqual(fs.readFileSync(path.join(layout.sessionDir,'Local State')),fs.readFileSync(path.join(layout.profileDir,'Local State')));
});
test('foreign/missing/mismatched Local State is rejected before browser can reset encryption',t=>{
 const {layout}=fixture(t);write(path.join(layout.profileDir,'state.json'),'fixture');assert.throws(()=>prepareEncryptionState(layout),/Local State/);
 const a=Buffer.from('DPAPIa').toString('base64'),b=Buffer.from('DPAPIb').toString('base64');write(path.join(layout.profileDir,'Local State'),{os_crypt:{encrypted_key:a}});
 assert.throws(()=>prepareEncryptionState(layout,{validateKey:()=>{throw new Error('foreign Windows DPAPI');}}),/DPAPI/);assert.equal(fs.existsSync(path.join(layout.sessionDir,'Local State')),false);
 write(path.join(layout.sessionDir,'Local State'),{os_crypt:{encrypted_key:b}});const raw=fs.readFileSync(path.join(layout.sessionDir,'Local State'));assert.throws(()=>prepareEncryptionState(layout,{validateKey:()=>{}}),/不匹配/);assert.deepEqual(fs.readFileSync(path.join(layout.sessionDir,'Local State')),raw);
});

test('cleanup retry revalidates destination rather than deleting the last copy of an absent backup',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);
 assert.equal(finishStorage(layout,codec,{unlink:()=>{throw new Error('busy');}}).status,'cleanup-pending');
 fs.unlinkSync(path.join(layout.profileDir,'backups','claude.json'));
 assert.equal(finishStorage(layout,codec).status,'cleanup-pending');assert.ok(fs.existsSync(path.join(layout.legacyDir,'backups','claude.json')));assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
});

test('completed migration tolerates and cleans re-created pristine defaults instead of perpetual conflict',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);finishStorage(layout,codec);const original=fs.readFileSync(path.join(layout.profileDir,'state.json'));
 write(path.join(layout.legacyDir,'state.json'),{version:1,port:17890,gatewayToken:codec.encrypt('new unused token'),providers:[],clients:{codex:{mode:'direct',activeProviderId:'',providerIds:[]},claude:{mode:'direct',activeProviderId:'',providerIds:[]},opencode:{mode:'providers',activeProviderId:'',providerIds:[]}},syncStatus:{},launchAtLogin:false});write(path.join(layout.legacyDir,'Cache','entry'),'cache');
 assert.equal(prepareStorage(layout).status,'residue-pending');assert.equal(finishStorage(layout,codec).status,'complete');assert.equal(fs.existsSync(layout.legacyDir),false);assert.deepEqual(fs.readFileSync(path.join(layout.profileDir,'state.json')),original);assert.equal(prepareStorage(layout).status,'complete');
});
test('recreated legacy with a real provider still warns and is not cleared',t=>{
 const {layout}=fixture(t);legacy(layout);prepareStorage(layout);finishStorage(layout,codec);legacy(layout);assert.equal(prepareStorage(layout).status,'conflict');assert.equal(finishStorage(layout,codec).status,'conflict');assert.ok(fs.existsSync(path.join(layout.legacyDir,'state.json')));
});

test('script lives next to actual installed/portable data and development/test roots remain isolated',()=>{
 const installed=resolveStorageLayout({packaged:true,execPath:'F:\\Gateway\\My Gateway.exe',appData:'C:\\AppData',env:{},pathImpl:path.win32});assert.equal(installed.scriptDir,'F:\\Gateway\\script');assert.equal(path.win32.dirname(installed.dataDir),path.win32.dirname(installed.scriptDir));
 const portable=resolveStorageLayout({packaged:true,execPath:'C:\\Temp\\extract\\My Gateway.exe',appData:'C:\\AppData',env:{PORTABLE_EXECUTABLE_FILE:'E:\\Tools\\My-Gateway.exe'},pathImpl:path.win32});assert.equal(portable.scriptDir,'E:\\Tools\\script');
 const dev=resolveStorageLayout({packaged:false,projectRoot:'D:\\project',env:{},pathImpl:path.win32});assert.equal(dev.scriptDir,'D:\\project\\script');
 const isolated=resolveStorageLayout({packaged:false,projectRoot:'D:\\project',env:{MY_GATEWAY_TEST_DATA:'D:\\fixtures\\case-1'},pathImpl:path.win32});assert.equal(isolated.scriptDir,'D:\\fixtures\\case-1\\script');
});
