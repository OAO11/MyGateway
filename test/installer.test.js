import assert from'node:assert/strict';import {test}from'node:test';import fs from'node:fs';import path from'node:path';import {createRequire}from'node:module';
const require=createRequire(import.meta.url),manifest=require('../scripts/installer-manifest.cjs');
const base=path.resolve('.test-artifacts');fs.mkdirSync(base,{recursive:true});
function fixture(t){const root=fs.mkdtempSync(path.join(base,'installer-manifest-'));fs.mkdirSync(path.join(root,'build'));const app=path.join(root,'payload');fs.mkdirSync(app);t.after(()=>{const actual=fs.realpathSync(root);assert.equal(path.dirname(actual),fs.realpathSync(base));fs.rmSync(actual,{recursive:true,force:true});});return{root,app,context:{electronPlatformName:'win32',appOutDir:app,packager:{projectDir:root}}};}
test('installer payload manifest is exact file-only deletion and non-recursive directory removal',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.app,'resources'));fs.writeFileSync(path.join(f.app,'resources','app.asar'),'fixture');fs.writeFileSync(path.join(f.app,'My Gateway.exe'),'fixture');await manifest(f.context);
 const text=fs.readFileSync(path.join(f.root,'build','payload-files.nsh'),'utf8');assert.ok(text.includes('Delete "$INSTDIR\\resources\\app.asar"'));assert.ok(text.includes('RMDir "$INSTDIR\\resources"'));assert.ok(!text.includes('RMDir /r'));assert.ok(!text.includes('$INSTDIR\\data'));assert.ok(!text.includes('$INSTDIR\\script'));
});
test('installer rejects accidentally packaged runtime data and path injection',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.app,'data'));await assert.rejects(()=>manifest(f.context),/Unsafe|runtime/);fs.rmdirSync(path.join(f.app,'data'));fs.writeFileSync(path.join(f.app,'$bad.txt'),'fixture');await assert.rejects(()=>manifest(f.context),/Unsafe/);
});
test('Setup configuration permits location selection and preserves app data during uninstall',()=>{
 const p=JSON.parse(fs.readFileSync('package.json'));assert.deepEqual(p.build.win.target,['portable']);assert.ok(p.scripts['dist:setup'].includes('--setup'));assert.equal(p.scripts.dist,'node scripts/build-release.mjs');assert.equal(p.build.nsis.oneClick,false);assert.equal(p.build.nsis.allowToChangeInstallationDirectory,true);assert.equal(p.build.nsis.deleteAppDataOnUninstall,false);
 const include=fs.readFileSync('build/installer.nsh','utf8');assert.ok(include.includes('!macro customRemoveFiles'));assert.ok(include.includes('!insertmacro gatewayRemovePayload'));assert.ok(!/RMDir\s+\/r/i.test(include));assert.ok(include.includes('MY_GATEWAY_INSTALL_V1'));
});

test('installer never packages managed script files into its deletion manifest',async t=>{const f=fixture(t);fs.mkdirSync(path.join(f.app,'script'));fs.writeFileSync(path.join(f.app,'script','user.cjs'),'keep');await assert.rejects(()=>manifest(f.context),/Unsafe|runtime/);});
