import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {publishInstaller,setupName} from './release-artifacts.mjs';
import {verifyPackagedSources} from './release-checks.mjs';

const project=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.slice(2).some(arg=>arg!=='--setup'))throw new Error('使用 npm run dist 构建 Windows Setup 安装包');
const {version}=JSON.parse(fs.readFileSync(path.join(project,'package.json'),'utf8'));
const release=path.join(project,'release');
fs.mkdirSync(path.join(project,'.test-artifacts'),{recursive:true});
const build=fs.mkdtempSync(path.join(project,'.test-artifacts','setup-build-'));
// Keep staging separate from the release directory containing real user data.
const cli=path.join(project,'node_modules','electron-builder','cli.js');
const electronRoot=path.join(project,'node_modules','electron');
const electronDist=path.join(electronRoot,'dist');
const electronVersion=JSON.parse(fs.readFileSync(path.join(electronRoot,'package.json'),'utf8')).version;
const binaryVersion=fs.readFileSync(path.join(electronDist,'version'),'utf8').trim().replace(/^v/,'');
if(electronVersion!==binaryVersion)throw new Error('Electron binary differs from the installed package; run npm ci again');
await new Promise((resolve,reject)=>{
 const child=spawn(process.execPath,[cli,'--win','nsis','--x64','--publish','never',`--config.directories.output=${build}`,`--config.electronDist=${electronDist}`],{cwd:project,windowsHide:true,stdio:'inherit'});
 child.once('error',reject);
 child.once('exit',code=>code===0?resolve():reject(new Error('安装包构建失败，旧程序和数据均保留')));
});
verifyPackagedSources({project,buildRoot:build,version});
const result=publishInstaller({source:path.join(build,setupName(version)),releaseDir:release,version});
fs.writeFileSync(path.join(project,'.test-artifacts',`publish-v${version}.json`),JSON.stringify({target:'nsis',buildRoot:build,...result},null,2));
console.log(JSON.stringify(result,null,2));
if(result.warnings.length)process.exitCode=1;
