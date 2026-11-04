import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultState, fail, migrateClientSelections } from './domain.js';

export function atomicWrite(file,content) {
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.tmp-'+randomUUID();
 try {fs.writeFileSync(tmp,content,{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}
 finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
}
export class Store {
 constructor(dir,codec){
  this.dir=dir;this.codec=codec;this.file=path.join(dir,'state.json');
  if(fs.existsSync(this.file)){
   const raw=JSON.parse(fs.readFileSync(this.file,'utf8').replace(/^\uFEFF/,''));
   if(raw.version!==1)throw fail('不支持的数据版本，未修改现有数据');
   this.state={...raw,gatewayToken:codec.decrypt(raw.gatewayToken)};
  }else {this.state=defaultState();this.save();}
  migrateClientSelections(this.state);
 }
 save(){atomicWrite(this.file,JSON.stringify({...this.state,gatewayToken:this.codec.encrypt(this.state.gatewayToken)},null,2));}
 update(fn){const next=structuredClone(this.state);fn(next);const prior=this.state;this.state=next;try{this.save();}catch(e){this.state=prior;throw e;}return this.state;}
 secret(p){return this.codec.decrypt(p.secret);}
 encrypt(s){if(!s||s.length>8192||/[\r\n]/.test(s))throw fail('Key 不能为空或含换行');return this.codec.encrypt(s);}
}
