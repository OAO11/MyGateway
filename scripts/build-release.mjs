import fs from'node:fs';import path from'node:path';import{fileURLToPath}from'node:url';import{spawn}from'node:child_process';import{publishPortable,cleanOldReleases,portableName}from'./release-artifacts.mjs';
const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');const args=process.argv.slice(2);if(args.some(x=>!['--setup','--clean-only'].includes(x)))throw new Error('使用 npm run dist；不接受任意输出路径或Shell参数');
const {version}=JSON.parse(fs.readFileSync(path.join(project,'package.json'),'utf8')),release=path.join(project,'release');fs.mkdirSync(path.join(project,'.test-artifacts'),{recursive:true});
if(args.includes('--clean-only')){const result=cleanOldReleases({releaseDir:release,version});console.log(JSON.stringify(result,null,2));if(result.warnings.length)process.exitCode=1;}
else{
 const build=fs.mkdtempSync(path.join(project,'.test-artifacts','portable-build-')),setup=args.includes('--setup'),target=setup?'nsis':'portable';
 // Never let builder recursively replace release/data or a previous win-unpacked test profile.
 const cli=path.join(project,'node_modules','electron-builder','cli.js');
 // npm ci already installs the locked Electron binary. Reuse it instead of
 // downloading Electron a second time, and leave publishing to the workflow.
 const electronRoot=path.join(project,'node_modules','electron'),electronDist=path.join(electronRoot,'dist');
 const electronVersion=JSON.parse(fs.readFileSync(path.join(electronRoot,'package.json'),'utf8')).version;
 const binaryVersion=fs.readFileSync(path.join(electronDist,'version'),'utf8').trim().replace(/^v/,'');
 if(electronVersion!==binaryVersion)throw new Error('Electron binary differs from the installed package; run npm ci again');
 await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[cli,'--win',target,'--x64','--publish','never',`--config.directories.output=${build}`,`--config.electronDist=${electronDist}`],{cwd:project,windowsHide:true,stdio:'inherit'});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('构建失败，旧EXE和data均保留')));});
 const {verifyPackagedSources}=await import('./release-checks.mjs');verifyPackagedSources({project,buildRoot:build,version});
 if(setup){const name=`My-Gateway-Setup-${version}-win-x64.exe`;fs.copyFileSync(path.join(build,name),path.join(release,name));console.log('Setup（显式请求）: '+path.join(release,name));}
 else{
  const result=publishPortable({source:path.join(build,portableName(version)),releaseDir:release,version});
  fs.writeFileSync(path.join(project,'.test-artifacts',`publish-v${version}.json`),JSON.stringify({buildRoot:build,...result},null,2));
  console.log(JSON.stringify(result,null,2));if(result.warnings.length)process.exitCode=1;
 }
}
