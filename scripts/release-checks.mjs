import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),asar=require('@electron/asar');

export function verifyPackagedSources({project=process.cwd(),buildRoot,version}) {
 const archive=path.join(buildRoot,'win-unpacked','resources','app.asar');
 function collect(relative) {
  return fs.readdirSync(path.join(project,relative),{withFileTypes:true}).flatMap(entry=>{
   const file=path.posix.join(relative,entry.name);
   assert.ok(!entry.isSymbolicLink(),'Unexpected source symlink: '+file);
   if(entry.isDirectory())return collect(file);
   assert.ok(entry.isFile(),'Unexpected source entry: '+file);
   return [file];
  });
 }
 // Cover every runtime source, asset and license without a hand-maintained docs list.
 const files=[...collect('src'),...collect('assets'),'LICENSE'];
 for(const file of files) {
  assert.ok(asar.extractFile(archive,path.normalize(file)).equals(fs.readFileSync(path.join(project,file))),file+' differs in package');
 }
 assert.equal(JSON.parse(asar.extractFile(archive,'package.json')).version,version);
 const entries=asar.listPackage(archive).map(file=>file.replaceAll('\\','/').replace(/^\//,''));
 assert.ok(!entries.some(file=>/^(?:data|script|docs|test|design|\.test-artifacts)(?:\/|$)|(?:^|\/)(?:logs\.sqlite|registry\.json|usage\.sqlite|storage-migration\.json|state\.json)$/.test(file)),'Unexpected local data or development files in package');
 const helper=path.join(buildRoot,'win-unpacked/resources/storage-key-validator.exe');
 const original=path.join(project,'build/storage-key-validator.exe');
 assert.ok(fs.readFileSync(helper).equals(fs.readFileSync(original)),'startup DPAPI validator differs in package');
 return {sourceParityFiles:files.length,noUserDataInPackage:true,storageKeyValidatorBytes:fs.statSync(helper).size};
}
