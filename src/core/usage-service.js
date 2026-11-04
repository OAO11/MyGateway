import{Worker}from'node:worker_threads';
// One serialized SQLite worker. No pruning/rolling buffer: query LIMIT affects a page, never stored history.
export class UsageService{
 constructor(dataRoot,{onChange=()=>{}}={}){
  this.worker=new Worker(new URL('./usage-worker.js',import.meta.url),{workerData:{dataRoot}});this.pending=new Map();this.next=1;this.error='';this.fatal=false;this.failedWrites=0;this.saved=0;this.closing=false;this.onChange=onChange;
  this.ready=new Promise((resolve,reject)=>{this.resolveReady=resolve;this.rejectReady=reject;});this.ready.catch(()=>{});
  this.worker.on('message',message=>{
   if(Object.hasOwn(message,'ready')){if(message.ready)this.resolveReady();else{this.error=message.error;this.fatal=true;this.rejectReady(new Error(this.error));}return;}
   const entry=this.pending.get(message.id);if(!entry)return;this.pending.delete(message.id);clearTimeout(entry.timer);message.ok?entry.resolve(message.data):entry.reject(new Error(message.error));
  });
  this.worker.on('error',()=>this.fail('用量统计工作进程异常，统计可能不完整；请重启应用并检查 data/usage。'));
  this.worker.on('exit',code=>{if(!this.closing||code!==0)this.fail('用量统计进程已退出，新的请求暂无法保存。');});
 }
 fail(message){this.error=message;this.fatal=true;this.rejectReady(new Error(message));for(const entry of this.pending.values()){clearTimeout(entry.timer);entry.reject(new Error(message));}this.pending.clear();this.onChange();}
 async call(method,payload){await this.ready;if(this.fatal&&method!=='close')throw new Error(this.error);return new Promise((resolve,reject)=>{const id=this.next++;const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('用量数据库响应超时，请稍后刷新；没有删除已有记录。'));},60000);this.pending.set(id,{resolve,reject,timer});try{this.worker.postMessage({id,method,payload});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}});}
 async record(row){if(this.closing)throw new Error('用量统计正在关闭');try{await this.call('record',row);this.saved++;this.onChange();}catch(e){this.failedWrites++;this.error=e.message;this.onChange();throw e;}}
 async prepareDeletion(ids){return this.call('prepareDeletion',ids);}
 async deleteRecords(ids){const result=await this.call('deleteRecords',ids);this.onChange();return result;}
 async query(filters){return this.call('query',filters);}
 status(){return{error:this.error,failedWrites:this.failedWrites,savedThisRun:this.saved,pending:this.pending.size};}
 async close(){if(this.closing)return;this.closing=true;try{if(!this.fatal)await this.call('close');}catch{}finally{await this.worker.terminate();}}
}
