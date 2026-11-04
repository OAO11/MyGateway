import fs from 'node:fs';import path from 'node:path';import {execFileSync}from'node:child_process';
function walk(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name)):[path.join(dir,e.name)]);}
for(const f of [...walk('src'),...walk('test'),...walk('scripts')].filter(f=>/\.(js|mjs|cjs)$/.test(f))){execFileSync(process.execPath,['--check',f],{stdio:'inherit'});}
console.log('All JavaScript syntax checks passed.');
