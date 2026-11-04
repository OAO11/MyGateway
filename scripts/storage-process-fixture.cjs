// Simulates a v0.2.2 profile and a separate process migrating it before Electron ready.
// Invoked only by the test script. Production uses the same storage module and safeStorage codec.
const {app,safeStorage,dialog}=require('electron');const fs=require('node:fs'),path=require('node:path');
const [action,root,output]=process.argv.slice(2);const project=path.resolve(__dirname,'..');const {Store}=require('../src/core/store.js'),{makeProvider}=require('../src/core/domain.js');
const storage=require('../src/desktop/storage.cjs');const layout=storage.resolveStorageLayout({packaged:true,execPath:path.join(root,'install','My Gateway.exe'),appData:path.join(root,'roaming'),env:{}});
const profile=action==='legacy'?layout.legacyDir:layout.profileDir;const session=action==='legacy'?profile:layout.sessionDir;
const fail=e=>{fs.writeFileSync(output,JSON.stringify({ok:false,error:e.message}));app.exit(1);};
try{
 if(action!=='legacy'){storage.prepareStorage(layout);storage.prepareEncryptionState(layout);}
 for(const dir of [profile,session,path.join(root,'temp')])fs.mkdirSync(dir,{recursive:true});
 app.setPath('userData',profile);app.setPath('sessionData',session);app.setPath('temp',path.join(root,'temp'));app.setPath('crashDumps',path.join(root,'temp'));
}catch(e){fail(e);}
app.whenReady().then(()=>{
 const codec={encrypt:s=>safeStorage.encryptString(s).toString('base64'),decrypt:s=>safeStorage.decryptString(Buffer.from(s,'base64'))};let migration;
 if(action!=='legacy')migration=storage.finishStorage(layout,codec);
 const store=new Store(profile,codec);
 if(action==='legacy'){
  const p=makeProvider({name:'legacy-dpapi',baseUrl:'https://example.invalid',protocols:['responses'],models:[{id:'fixture',clients:['codex']}]});p.secret=store.encrypt('MIGRATE_SECRET_FIXTURE');store.update(s=>s.providers.push(p));
  fs.mkdirSync(path.join(profile,'backups'),{recursive:true});fs.writeFileSync(path.join(profile,'backups','claude.json'),JSON.stringify({version:2,files:[{original:codec.encrypt('backup'),applied:codec.encrypt('config'),desired:codec.encrypt('config')}]}));
 }
 fs.writeFileSync(output,JSON.stringify({ok:true,action,migration:migration?.status,providers:store.state.providers.length,keyVerified:store.secret(store.state.providers[0])==='MIGRATE_SECRET_FIXTURE',legacyGone:!fs.existsSync(layout.legacyDir),dataDir:layout.dataDir}));app.quit();
}).catch(fail);
