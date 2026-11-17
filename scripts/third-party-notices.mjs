import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const raw=execFileSync('go',['list','-deps','-f','{{if .Module}}{{.Module.Path}}|{{.Module.Version}}|{{.Module.Dir}}{{end}}','.'],{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
const modules=[...new Set(raw.split(/\r?\n/).filter(Boolean))].map(line=>{const [Path,Version,Dir]=line.split('|');return {Path,Version,Dir,Main:Path==='mygateway'}});
let output='My Gateway third-party notices\n\nThis distribution includes Go and JavaScript components and Node.js.\nNode.js and its dependencies: runtime/LICENSE.node.txt.\nMicrosoft Edge WebView2 Fixed Version Runtime is bundled under runtime/webview2, subject to Microsoft WebView2 Runtime distribution terms. Its open source credits are available by running runtime/webview2/show_third_party_software_licenses.bat.\nThis fixed runtime is updated with application releases; it does not use the system Evergreen installer.\n\n';
async function appendLicense(name,dir){
 const entries=await fs.readdir(dir,{withFileTypes:true});
 const names=entries.filter(e=>e.isFile()&&/^(licen[cs]e|copying|copyright|notice)([._-]|$)/i.test(e.name)).map(e=>e.name);
 output+=`\n${'='.repeat(72)}\n${name}\n`;
 if(!names.length)throw Error('Missing license for '+name+' in '+dir);
 for(const file of names)output+=`\n${file}\n${await fs.readFile(path.join(dir,file),'utf8')}\n`;
}
for(const module of modules){if(module.Main)continue;if(!module.Dir)throw Error('Module source not downloaded: '+module.Path);await appendLicense(module.Path+' '+module.Version,module.Dir)}
await appendLicense('@wailsio/runtime 3.1.0 (Wails MIT license)',modules.find(m=>m.Path==='github.com/wailsapp/wails/v3').Dir);
output+='\n'+ '='.repeat(72)+'\nmodels.dev model metadata\n'+await fs.readFile('packaging/MODELS_DEV_LICENSE.txt','utf8')+'\n';
await appendLicense('ccstatusline-zh 2.2.33 (bundled statusline renderer)', 'internal/statuslineassets');
await fs.writeFile('build/bin/THIRD-PARTY-NOTICES.txt',output);
console.log('Third-party license notices generated');
