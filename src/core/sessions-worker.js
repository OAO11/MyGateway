import {parentPort,workerData}from'node:worker_threads';import {scanSessions}from'./sessions.js';
try{parentPort.postMessage({ok:true,data:await scanSessions(workerData.paths)});}catch(e){parentPort.postMessage({ok:false,error:'会话元数据扫描失败：'+e.message});}
