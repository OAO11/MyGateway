import {parentPort,workerData}from'node:worker_threads';import {planSessionDeletion,deletionSummary,deleteSessionsPermanently}from'./session-deletion.js';
try{
 if(workerData.action==='plan'){const plan=await planSessionDeletion(workerData.paths,workerData.requests);parentPort.postMessage({ok:true,data:deletionSummary(plan)});}
 else if(workerData.action==='delete')parentPort.postMessage({ok:true,data:await deleteSessionsPermanently(workerData.paths,workerData.requests,{expected:workerData.expected,onProgress:phase=>parentPort.postMessage({progress:phase})})});
 else throw new Error('未知删除操作');
}catch(e){parentPort.postMessage({ok:false,error:e.message});}
