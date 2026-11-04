import{parentPort,workerData}from'node:worker_threads';import{UsageDatabase}from'./usage-db.js';
let db;
try{db=new UsageDatabase(workerData.dataRoot);parentPort.postMessage({ready:true});}
catch{parentPort.postMessage({ready:false,error:'用量数据库无法打开；原文件已保留，请检查 data/usage 的空间、权限或数据库版本。'});}
parentPort.on('message',({id,method,payload})=>{
 try{
  if(!db)throw new Error('用量数据库不可用，未清空已有记录');
  let data;if(method==='record'){db.record(payload);data={saved:true};}else if(method==='query')data=db.query(payload);else if(method==='prepareDeletion')data=db.prepareDeletion(payload);else if(method==='deleteRecords')data=db.deleteRecords(payload);else if(method==='close'){db.close();db=null;data={closed:true};}else throw new Error('未知用量操作');
  parentPort.postMessage({id,ok:true,data});if(method==='close')parentPort.close();
 }catch(e){parentPort.postMessage({id,ok:false,error:method==='record'?'用量记录写入失败，请检查 data/usage 磁盘空间或权限。':String(e.message)});}
});
