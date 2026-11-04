const {app,BrowserWindow,Tray,Menu,ipcMain,safeStorage,shell,clipboard,utilityProcess,dialog}=require('electron');
const {Worker}=require('node:worker_threads');
const path=require('node:path');const fs=require('node:fs');const {pathToFileURL}=require('node:url');
let win,tray,store,gateway,syncer,clients={},paths,quitting=false,lastError='',usageService=null,scriptRegistry=null,scriptRuntime=null,scriptLogs=null,requestCount=0,shutdownDone=false,shutdownRunning=false,sessionWorker=null,sessionCache=null,sessionLoading=false,sessionError='',sessionDeleting=false,deletionWorker=null,autoState={running:false,results:[]},confirmations=null,clientUpdates=null,clientApplications=null,updateTimer=null;
const startupStarted=performance.now();let startupReadyMs=null,mainWindowReady=false,secondInstancePending=false,duplicateTimer=null,providerChecks=null;
const root=path.resolve(__dirname,'../..');const devTest=!app.isPackaged&&process.env.MY_GATEWAY_TEST_DATA;
const {resolveStorageLayout,prepareStorage,finishStorage,prepareEncryptionState,ensureDirectory}=require('./storage.cjs');
const {guardLegacyProcess}=require('./storage-process.cjs');
let storageLayout,migration={status:'none'},gotLock=false,storageFailure=null;
function showStartupError(title,message){if(win&&!win.isDestroyed())win.hide();require('./fatal.cjs').showFatal({app,BrowserWindow,root,title,message});}
try{
 storageLayout=resolveStorageLayout({packaged:app.isPackaged,execPath:process.execPath,projectRoot:root,appData:app.getPath('appData')});
 ensureDirectory(storageLayout.dataDir);
 // Acquire the instance lock before migration; rejected processes never open the active data profile.
 app.setPath('userData',devTest?path.join(storageLayout.dataDir,'instance-lock'):path.join(app.getPath('appData'),'my-gateway-single-instance'));gotLock=app.requestSingleInstanceLock();
 if(gotLock){
  migration=prepareStorage(storageLayout,{guardLegacy:guardLegacyProcess});
  for(const dir of [storageLayout.profileDir,storageLayout.sessionDir,storageLayout.tempDir,storageLayout.logsDir,storageLayout.crashesDir])ensureDirectory(dir);
  // safeStorage v10 uses the Local State key in sessionData. Seed/validate it before Chromium starts.
  prepareEncryptionState(storageLayout);
  app.setPath('userData',storageLayout.profileDir);app.setPath('sessionData',storageLayout.sessionDir);
  app.setPath('temp',storageLayout.tempDir);app.setAppLogsPath(storageLayout.logsDir);app.setPath('crashDumps',storageLayout.crashesDir);
  process.env.TEMP=storageLayout.tempDir;process.env.TMP=storageLayout.tempDir;
  app.commandLine.appendSwitch('disk-cache-dir',path.join(storageLayout.sessionDir,'Cache'));
  app.commandLine.appendSwitch('disk-cache-size','67108864');
 }
}catch(e){storageFailure=e;require('./fatal.cjs').prepareFatalProfile(app);}
if(storageFailure){app.whenReady().then(()=>showStartupError('My Gateway 数据目录不可用',String(storageFailure.message)));}else if(!gotLock){app.exit(0);}else{
 app.on('second-instance',()=>{secondInstancePending=true;showWindow();notifySecondInstance();});
 app.on('window-all-closed',()=>{});
 app.on('before-quit',event=>{
  if(confirmations?.busy&&!confirmations.executing){event.preventDefault();confirmations.cancel();setTimeout(()=>app.quit(),200);return;}
  if(sessionDeleting||autoState.running||clientUpdates?.updating||confirmations?.busy){event.preventDefault();quitting=false;showWindow();return;}
  if(!shutdownDone){event.preventDefault();if(shutdownRunning)return;shutdownRunning=true;quitting=true;Promise.resolve().then(()=>gateway?.stop()).then(()=>scriptRuntime?.close()).then(()=>scriptLogs?.close()).then(()=>usageService?.close()).catch(()=>{}).finally(()=>{shutdownDone=true;app.quit();});return;}quitting=true;
 });
 app.on('will-quit',()=>{clearInterval(updateTimer);tray?.destroy();gateway?.stop();sessionWorker?.terminate();deletionWorker?.terminate();});
 app.whenReady().then(boot).catch(e=>{if(quitting||shutdownRunning){app.quit();return;}showStartupError('My Gateway 启动失败',String(e.message));});
}
function showWindow(){if(win){win.show();if(win.isMinimized())win.restore();win.focus();}}
function notifySecondInstance(){
 if(!secondInstancePending||!win||win.isDestroyed()||!confirmations||!mainWindowReady)return;
 if(confirmations.busy){if(!duplicateTimer)duplicateTimer=setTimeout(()=>{duplicateTimer=null;notifySecondInstance();},300);return;}
 secondInstancePending=false;showWindow();void confirmations.request({kind:'info',title:'网关已开启',text:'网关已开启。已为你打开现有窗口。',confirmLabel:'知道了'}).catch(()=>{});
}
function emit(){if(win&&!win.isDestroyed())win.webContents.send('gateway:changed');}
function menu(){tray?.setContextMenu(Menu.buildFromTemplate([
 {label:'打开 My Gateway',click:showWindow},
 {label:gateway?.server?'网关运行中 · 127.0.0.1:'+gateway.port:'网关已停止',enabled:false},
 {label:gateway?.server?'暂停网关':'启动网关',click:async()=>{try{if(gateway.server)await gateway.stop();else await gateway.start();lastError='';}catch(e){lastError=e.message;}menu();emit();}},
 {type:'separator'},{label:'退出（停止网关）',click:()=>{quitting=true;app.quit();}}
 ]));tray?.setToolTip(`My Gateway · ${gateway?.server?'运行中':'已停止'}`);}
async function boot(){
 const {Store}=await import('../core/store.js');const {Gateway,discoverModels}=await import('../core/gateway.js');
 const {makeProvider,mergeDiscoveredModels,publicState,CLIENTS,routesFor}=await import('../core/domain.js');
 const {ConfigSync,clientPaths,clientConfigSignature,reconcileSyncStatus}=await import('../core/config.js');
 const {sessionPaths,resumeCommand,sessionGroups}=await import('../core/sessions.js');const {codexCatalog}=await import('../core/catalog.js');
 const {ClientDetector,checkVersion}=await import('../core/detect.js');
 const {CLIENT_LABELS,CLIENT_REGISTRY,CLIENT_PACKAGES,APP_IDS}=await import('../core/client-registry.js');
 const {ClientApplications}=await import('../core/client-applications.js');
 const clientDetector=new ClientDetector({extraDirs:()=>clientApplications?.directories()||[]});
 const scanClients=()=>clientDetector.detect();
 const {ClientUpdates,installationInfo}=await import('../core/client-updates.js');
 const currentInstallation=(client,info)=>installationInfo(client,info,{env:clientDetector.environment||process.env});
 const {providerDeletionTargets,removeProviders}=await import('../core/provider-deletion.js');
 const {ProviderChecks}=await import('../core/provider-checks.js');const {normalizeMenuOrder,validateMenuOrder,validatePort,isLocalGatewayUrl}=await import('../core/preferences.js');
 const {clientVersionProblem}=await import('../core/client-versions.js');
 const {applyClientRouting,autoSyncPlan}=await import('../core/auto-sync.js');
 const {UsageService}=await import('../core/usage-service.js');
 const {ScriptRegistry,validateScript,scriptFingerprint}=await import('../core/script-registry.js');
 const {ScriptRuntime}=await import('../core/script-runtime.js');
 const {ScriptLogService}=await import('../core/script-log-service.js');
 if(!safeStorage.isEncryptionAvailable())throw new Error('Windows 凭据加密不可用，已停止；不会以明文保存上游 Key');
 const codec={encrypt:s=>safeStorage.encryptString(s).toString('base64'),decrypt:s=>safeStorage.decryptString(Buffer.from(s,'base64'))};
 // Validate all encrypted secrets/backups before Store can write. Never reset a foreign DPAPI profile.
 migration=finishStorage(storageLayout,codec,{guardLegacy:guardLegacyProcess});
 store=new Store(app.getPath('userData'),codec);
 paths=clientPaths(devTest?{home:path.join(devTest,'clients'),env:{}}:{});
 syncer=new ConfigSync(app.getPath('userData'),paths,codec);
 usageService=new UsageService(storageLayout.dataDir,{onChange:emit});void usageService.ready.then(emit,emit);
 scriptRegistry=new ScriptRegistry(storageLayout.dataDir,codec,{scriptDir:storageLayout.scriptDir});
 scriptLogs=new ScriptLogService(storageLayout.dataDir,codec,{secrets:()=>{const keys=[store.state.gatewayToken];for(const p of store.state.providers){try{keys.push(store.secret(p));}catch{}}return keys;},onChange:emit});
 void scriptLogs.ready.then(emit,emit);
 scriptRuntime=new ScriptRuntime({dataRoot:storageLayout.dataDir,registry:scriptRegistry,getState:()=>store.state,getSecret:p=>store.secret(p),launch:(file,options)=>utilityProcess.fork(file,[],{...options,execArgv:[],stdio:'pipe',serviceName:'My Gateway Provider Script'}),onLog:entry=>scriptLogs.append(entry),onChange:emit});
 gateway=new Gateway(store,{catalog:codexCatalog,scriptRuntime,onLog:async e=>{requestCount++;await usageService.record(e);}});
 try{await gateway.start();}catch(e){lastError=e.code==='EADDRINUSE'?'端口 '+store.state.port+' 已被占用，请在设置中修改网关端口。':'本地网关启动失败';}
 win=new BrowserWindow({width:1260,height:900,minWidth:1060,minHeight:720,show:false,titleBarStyle:'hidden',titleBarOverlay:{color:'#f2f5ff',symbolColor:'#61749f',height:32},backgroundColor:'#edf1ff',title:'My Gateway',icon:path.join(root,process.platform==='win32'?'assets/icon.ico':'assets/icon.png'),
  webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
 win.removeMenu();win.on('close',e=>{if(!quitting){e.preventDefault();win.hide();}});
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
 tray=new Tray(path.join(root,process.platform==='win32'?'assets/tray.ico':'assets/mark-32.png'));tray.on('double-click',showWindow);tray.on('click',showWindow);menu();
 const rendererUrl=pathToFileURL(path.join(root,'src/renderer/index.html')).href;
 confirmations=require('./confirmation.cjs').attachConfirmation(win,{ipcMain,rendererUrl});
 clientUpdates=new ClientUpdates({installation:currentInstallation,detect:async()=>{clients=await scanClients();emit();return clients;},onChange:emit});
 clientApplications=new ClientApplications({installation:currentInstallation,updates:clientUpdates,detect:clientUpdates.detect,onChange:emit,receiptFile:path.join(storageLayout.dataDir,'client-installations.json')});
 providerChecks=new ProviderChecks({getProviders:()=>store.state.providers,getSecret:provider=>store.secret(provider),onChange:emit});
 const markDirty=s=>reconcileSyncStatus(s);
 // Legacy dirty booleans may have been set by an unrelated provider edit. Repair only in-app status.
 {const next=structuredClone(store.state);for(const c of CLIENTS){const status=next.syncStatus[c];if(status&&!status.signature){if(syncer.matches(c,next)){status.signature=clientConfigSignature(c,next);status.dirty=false;}else status.dirty=true;}}markDirty(next);if(JSON.stringify(next)!==JSON.stringify(store.state))store.update(s=>Object.assign(s,next));}
 const sources=sessionPaths(devTest?{home:path.join(devTest,'clients'),env:{}}:{});
 const startSessionScan=()=>{
  if(sessionLoading||sessionDeleting)return;sessionLoading=true;sessionError='';emit();
  sessionWorker=new Worker(new URL('../core/sessions-worker.js',pathToFileURL(__filename)),{workerData:{paths:sources}});
  let finished=false;const timer=setTimeout(()=>{sessionError='会话扫描超过 60 秒，已停止；可稍后重试。';sessionWorker?.terminate();finish();},60000);const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);sessionLoading=false;sessionWorker=null;emit();};
  sessionWorker.once('message',result=>{if(result.ok)sessionCache=result.data;else sessionError=result.error;finish();});
  sessionWorker.once('error',()=>{sessionError='会话索引读取失败，请重试；没有修改客户端记录。';finish();});
  sessionWorker.once('exit',code=>{if(!finished&&code!==0)sessionError='会话扫描进程意外退出';finish();});
 };
 const mergeOperation=async(client,restoring=false)=>{
  if(!restoring){if(!gateway.server)throw new Error('请先启动本地网关');checkVersion(client,clients[client]);}
  const preview=syncer.preview(client,store.state,restoring);
  let force=false;
  if(preview.conflicts.length){
   const answer=await confirmations.request({kind:'config',title:restoring?'确认恢复受管字段':'确认合并客户端配置',text:'以下网关受管字段已被客户端或其他工具修改。',details:preview.conflicts.map(c=>c.field),warning:'将先加密备份当前文件，再更新这些受管字段。权限、MCP、hooks 等无关内容保留；不会显示密钥值。',confirmLabel:restoring?'备份并恢复':'备份并合并'});
   if(answer.cancelled)return {client,cancelled:true};force=true;
  }
  const result=restoring?syncer.restore(client,{expected:preview.token,force}):syncer.apply(client,store.state,{expected:preview.token,force});
  store.update(s=>{if(restoring)delete s.syncStatus[client];else s.syncStatus[client]={time:result.time,signature:clientConfigSignature(client,s),dirty:false};});emit();
  return {...result,message:restoring?'受管配置已恢复，保留其他修改；请重启客户端。':'配置已合并同步，保留无关设置。请重新启动客户端。'};
 };
 const synchronizeSelectedClient=async(onlyClients=[])=>{
  await scriptRuntime.reconcile(!!gateway.server);
  const tasks=autoSyncPlan(store.state);for(const client of CLIENTS)if(!tasks.some(t=>t.client===client)&&routesFor(store.state,client).length&&!syncer.matches(client,store.state))tasks.push({client,action:'sync'});if(onlyClients.length){for(let i=tasks.length-1;i>=0;i--)if(!onlyClients.includes(tasks[i].client))tasks.splice(i,1);}autoState={running:true,results:[]};emit();
  try{
   if(tasks.some(t=>!clients[t.client]))clients=await scanClients();
   for(const task of tasks){try{
    if(task.action==='restore'&&!syncer.readJournal(task.client)){store.update(s=>{delete s.syncStatus[task.client];});autoState.results.push({client:task.client,status:'restored'});continue;}
    const result=await mergeOperation(task.client,task.action==='restore');
    if(result.cancelled){store.update(s=>{s.syncStatus[task.client]={...s.syncStatus[task.client],dirty:true,lastError:'配置同步已取消，连接配置未覆盖'};});autoState.results.push({client:task.client,status:'cancelled'});}
    else autoState.results.push({client:task.client,status:task.action==='restore'?'restored':'synced'});
   }catch(e){store.update(s=>{s.syncStatus[task.client]={...s.syncStatus[task.client],dirty:true,lastError:e.message};});autoState.results.push({client:task.client,status:'error',error:e.message});}}
  }finally{autoState.running=false;emit();}
  return autoState.results;
 };
 const runDeletionWorker=(action,requests,expected,onProgress=()=>{})=>new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('../core/session-deletion-worker.js',pathToFileURL(__filename)),{workerData:{paths:sources,action,requests,expected}});deletionWorker=worker;let settled=false;
  const clear=()=>{if(deletionWorker===worker)deletionWorker=null;};
  worker.on('message',r=>{if(r.progress){onProgress(r.progress);return;}settled=true;clear();r.ok?resolve(r.data):reject(new Error(r.error));});
  worker.once('error',()=>{settled=true;clear();reject(new Error('会话删除进程错误；请刷新查看，不能视为完整删除'));});
  worker.once('exit',code=>{if(!settled){clear();reject(new Error(`会话删除进程退出（${code}），请刷新确认结果`));}});
 });
 const removeSessions=async({keys,directoryKey})=>{
  if(sessionLoading||sessionDeleting)throw new Error('请等待会话扫描/删除结束后重试');
  if(!Array.isArray(keys)||!keys.length||keys.length>100)throw new Error('每次请选择 1–100 个会话');
  const requests=[...new Set(keys)].map(key=>{const s=sessionCache?.sessions.find(s=>s.key===key&&s.directoryKey===directoryKey);if(!s)throw new Error('会话不属于当前目录或列表已变化');return{client:s.client,id:s.id,directoryKey:s.directoryKey};});
  sessionDeleting=true;emit();let needsScan=false;
  try{
   const {confirmSessionDeletion}=require('./session-confirmation.cjs');
   const initial={count:requests.length,related:0,directory:sessionCache.sessions.find(s=>s.key===keys[0]).directory,groups:CLIENTS.map(client=>({client,count:requests.filter(r=>r.client===client).length,related:0})).filter(g=>g.count)};
   const outcome=await confirmSessionDeletion(win,initial,{prepare:()=>runDeletionWorker('plan',requests),execute:(summary,progress)=>{needsScan=true;return runDeletionWorker('delete',requests,summary.token,progress);}});
   if(outcome.cancelled){if(deletionWorker){await deletionWorker.terminate();deletionWorker=null;}return{cancelled:true};}
   const result=outcome.result;
   if(result.ids?.some(id=>clipboard.readText().includes(id)))clipboard.clear();
   if(!result.partial&&result.removed&&sessionCache){
    const removed=new Set(result.removed.flatMap(g=>g.ids.map(id=>`${g.client}:${id}`)));sessionCache.sessions=sessionCache.sessions.filter(s=>!removed.has(`${s.client}:${s.id}`));sessionCache.groups=sessionGroups(sessionCache.sessions);sessionCache.scannedAt=new Date().toISOString();needsScan=false;
   }
   sessionError='';return{deleted:result.deleted,partial:result.partial,errors:result.errors,warnings:result.warnings};
  }finally{if(deletionWorker&&!needsScan){const pendingWorker=deletionWorker;deletionWorker=null;await pendingWorker.terminate();}sessionDeleting=false;if(needsScan){sessionCache=null;startSessionScan();}emit();}
 };
 const {browseFiles,selectFile,writeSelectedFile}=require('./file-picker.cjs');
 const pickFile=async options=>confirmations.request({kind:'file',title:options.title,text:options.mode==='save'?'选择导出位置和文件名。':'选择要导入的本地文件。',confirmLabel:options.mode==='save'?'保存文件':'选择文件',file:{mode:options.mode,extensions:options.extensions,directory:app.getPath('documents'),defaultName:options.defaultName||''}},{execute:(_summary,_progress,value)=>selectFile(options,value)});
 async function deleteProviders(ids,{single=false}={}){
  const targets=providerDeletionTargets(store.state,ids),selectedIds=targets.map(provider=>provider.id);
  const answer=await confirmations.request({kind:'delete',title:single?`删除供应商「${targets[0].name}」？`:`删除选中的 ${targets.length} 个供应商？`,text:'将删除所选供应商及其模型路由。客户端配置不会自动改写，请在客户端页保存同步。',warning:'旧模型请求会被拒绝；已有 CLI 会话、用量统计和历史日志保留。',count:targets.length,detailsLabel:'查看将删除的供应商',details:targets.map(provider=>provider.name+(provider.enabled?'（已启用）':'（已停用）')),confirmLabel:single?'删除供应商':`删除 ${targets.length} 个供应商`},{execute:async()=>{
   let result;store.update(state=>{result=removeProviders(state,selectedIds);markDirty(state);});
   await scriptRuntime.reconcile(!!gateway.server);emit();return result;
  }});
  return answer.cancelled?{cancelled:true}:answer.result;
 }
 const operations={
  confirmAction:({title,text,kind}={})=>confirmations.request({kind:kind==='delete'?'delete':'confirm',title:String(title||'确认操作').slice(0,200),text:String(text||'').slice(0,4000),confirmLabel:kind==='delete'?'确认移除':'确认'}),
  browseFiles:({id,...request}={})=>{const current=confirmations.view();if(!current||current.id!==id||current.kind!=='file'||current.phase!=='ready')throw new Error('文件选择窗口未打开');return browseFiles({...request,extensions:current.file.extensions});},
  snapshot:()=>({...publicState(store.state),menuOrder:normalizeMenuOrder(store.state.menuOrder),providerChecks:providerChecks.snapshot(),runtime:{running:!!gateway.server,lastError,port:store.state.port,startupReadyMs,tray:!!tray,encryption:'Windows DPAPI',dataDir:storageLayout.dataDir,storage:{mode:storageLayout.mode,scriptDir:storageLayout.scriptDir,profileDir:storageLayout.profileDir,sessionDir:storageLayout.sessionDir,tempDir:storageLayout.tempDir,logsDir:storageLayout.logsDir,crashesDir:storageLayout.crashesDir,migration},autoSync:autoState,usage:usageService.status(),requestCount,scripts:{instances:scriptRuntime.snapshot(),paused:[...scriptRuntime.paused],logs:scriptLogs.status()}},clientsDetected:clients,clientUpdates:clientUpdates.snapshot(),clientOperations:clientApplications.snapshot(),clientInstallations:clientApplications.capabilities(clients),clientUpdateBatch:clientUpdates.batchSnapshot(),paths,backups:syncer.list(),sessionStatus:{loading:sessionLoading,deleting:sessionDeleting,error:sessionError,scannedAt:sessionCache?.scannedAt}}),
  usageQuery:filters=>usageService.query(filters),
  deleteGlobalLogs:async input=>{
   const {usageDeletionIds}=await import('../core/usage-domain.js');const ids=usageDeletionIds(input);await usageService.prepareDeletion(ids);
   const answer=await confirmations.request({kind:'delete',title:`删除 ${ids.length} 条日志？`,text:'会从本地永久删除所选请求记录，不经过回收站，无法撤销。',warning:'全局日志和用量统计共用这些请求记录，删除后对应的请求数、Token 及趋势统计会同步减少。会话文件、供应商和脚本运行日志不受影响。',count:ids.length,detailsLabel:'查看将删除的请求 ID',details:ids,confirmLabel:'永久删除'},{execute:async(_summary,progress)=>{progress('deleting');const result=await usageService.deleteRecords(ids);emit();return result;}});
   return answer.cancelled?{cancelled:true}:answer.result;
  },
  chooseFileDirectory:async({id,directory}={})=>{
   const current=confirmations.view();if(!current||current.id!==id||current.kind!=='file'||current.phase!=='ready')throw new Error('文件选择窗口未打开');
   const result=await dialog.showOpenDialog(win,{title:'选择脚本或文件所在文件夹',defaultPath:typeof directory==='string'&&path.isAbsolute(directory)?directory:current.file.directory,properties:['openDirectory'],buttonLabel:'选择文件夹'});
   if(confirmations.view()?.id!==id||result.canceled)return{cancelled:true};
   return{directory:result.filePaths[0]};
  },
  scriptList:()=>({scripts:scriptRegistry.list(),storage:scriptRegistry.status(),instances:scriptRuntime.snapshot(),paused:[...scriptRuntime.paused],logs:scriptLogs.status()}),
  scriptOpenDirectory:async()=>{const error=await shell.openPath(scriptRegistry.files.openDirectory());if(error)throw new Error('无法打开script目录：'+error);return{opened:true};},
  scriptGet:id=>scriptRegistry.get(id),
  scriptLogs:filters=>scriptLogs.query(filters),
  scriptImport:async()=>{
   const selected=await pickFile({title:'导入可信代理脚本',mode:'open',extensions:['js','cjs'],maxBytes:512*1024});if(selected.cancelled)return{cancelled:true};
   const file=selected.result.path,code=selected.result.data.toString('utf8').replace(/^\uFEFF/,'');return{name:path.basename(file).replace(/\.(?:js|cjs)$/i,''),code};
  },
  scriptSave:async input=>{
   const ids=store.state.providers.map(p=>p.id),prior=input.id?scriptRegistry.get(input.id):undefined,prepared=validateScript(input,prior,ids);let approved;
   if(scriptRegistry.needsApproval(prepared)){
    const suppliers=prepared.providerIds.map(id=>store.state.providers.find(p=>p.id===id)?.name||id).join('、');
    const answer=await confirmations.request({kind:'trust',title:'确认运行本地自定义脚本',text:`允许「${prepared.name}」作为以下供应商的代理脚本？`,details:[`绑定供应商：${suppliers}`,`代码 SHA-256：${require('node:crypto').createHash('sha256').update(prepared.code).digest('hex')}`],warning:'脚本拥有本机 Node.js 文件和网络访问能力，并非安全沙箱。只运行你自己信任的代码。脚本可读取请求正文、修改请求并自行联网，日志脱敏无法识别任意敏感正文。实例使用当前供应商的上游桥，默认关闭 DEBUG，不自动绕过失败脚本。只有启用且被客户端选择的供应商会启动脚本，每家独立实例。',confirmLabel:'信任并启用'});
    if(answer.cancelled)return{cancelled:true};approved=scriptFingerprint(prepared);
   }
   const saved=scriptRegistry.save(prepared,ids,{approved});await scriptRuntime.reconcile(!!gateway.server);emit();return{id:saved.id,warning:saved.warning};
  },
  scriptDelete:async id=>{
   const entry=scriptRegistry.get(id);const answer=await confirmations.request({title:`删除「${entry.name}」？`,text:'将停止本应用启动的实例并移除绑定，删除script目录中仍与保存代码一致的托管副本（被外部修改或无法校验的文件保留并提示）。供应商之后恢复普通直连上游流程；已有运行日志保留，原始导入文件不会修改或删除。',kind:'delete',confirmLabel:'删除脚本'});if(answer.cancelled)return{cancelled:true};const result=scriptRegistry.remove(id);await scriptRuntime.reconcile(!!gateway.server);emit();return{deleted:true,warning:result.warning};
  },
  scriptPause:async providerId=>{if(!store.state.providers.some(p=>p.id===providerId)||!scriptRegistry.binding(providerId))throw new Error('供应商或脚本绑定不存在');await scriptRuntime.pause(providerId);emit();return{paused:true};},
  scriptRestart:async providerId=>{const result=await scriptRuntime.restart(providerId);emit();return result;},
  checkProviders:ids=>{for(const id of ids||[]){const provider=store.state.providers.find(p=>p.id===id);if(provider&&isLocalGatewayUrl(provider.baseUrl,store.state.port))throw new Error('上游不能指向本工具自身');}return providerChecks.check(ids);},
  saveMenuOrder:value=>{const order=validateMenuOrder(value);store.update(s=>{s.menuOrder=order;});emit();return{saved:true};},
  saveGatewayPort:async value=>{
   const port=validatePort(value),previous=store.state.port;if(port===previous&&gateway.server)return{port,autoSync:[]};
   for(const provider of store.state.providers){if(isLocalGatewayUrl(provider.baseUrl,port))throw new Error('新端口与供应商上游地址相同，请选择其他端口');}
   const connected=Object.keys(store.state.syncStatus).filter(client=>CLIENTS.includes(client)&&syncer.readJournal(client));
   try{await gateway.rebind(port,()=>store.update(s=>{s.port=port;markDirty(s);}));}catch(error){if(error.code==='EADDRINUSE')throw new Error('端口 '+port+' 已被占用，请选择其他端口；原配置保留。');throw error;}
   lastError='';menu();emit();return{port,autoSync:connected.length?await synchronizeSelectedClient(connected):[]};
  },
  saveProvider:async input=>{
   const existing=input.id?store.state.providers.find(p=>p.id===input.id):undefined;if(input.id&&!existing)throw new Error('供应商不存在');
   const p=makeProvider(input,existing);if(isLocalGatewayUrl(p.baseUrl,store.state.port))throw new Error('上游不能指向本工具自身');if(input.key)p.secret=store.encrypt(String(input.key).trim());if(!p.secret)throw new Error('请输入上游 API Key');
   if(store.state.providers.some(x=>x.id!==p.id&&x.name.toLowerCase()===p.name.toLowerCase()))throw new Error('供应商名称已存在');
   store.update(s=>{const i=s.providers.findIndex(x=>x.id===p.id);if(i>=0)s.providers[i]=p;else s.providers.push(p);markDirty(s);});await scriptRuntime.reconcile(!!gateway.server);emit();return {id:p.id,saved:true};
  },
  deleteProvider:id=>deleteProviders([id],{single:true}),
  deleteProviders:ids=>deleteProviders(ids),
  discover:async input=>{const old=input.id?store.state.providers.find(p=>p.id===input.id):undefined;
   const p=makeProvider({...input,models:[]},old);const key=input.key?.trim()||(old?store.secret(old):'');if(!key)throw new Error('请先输入 API Key');
   if(isLocalGatewayUrl(p.baseUrl,store.state.port))throw new Error('上游不能指向本工具自身');
   const items=await discoverModels(p,key);return {models:mergeDiscoveredModels(input.models||old?.models||[],items),lastDiscovery:new Date().toISOString()};
  },
  setClient:async({client,mode,activeProviderId,providerIds,defaultModel,modelIds})=>{
   if(!CLIENTS.includes(client))throw new Error('未知客户端');
   if(client!=='opencode'&&!['direct','aggregate'].includes(mode))throw new Error('模式无效');
   store.update(s=>{applyClientRouting(s,{client,mode,activeProviderId,providerIds,defaultModel:defaultModel||'',modelIds});markDirty(s);});emit();return {autoSync:await synchronizeSelectedClient([client])};
  },
  sync:client=>mergeOperation(client),
  restore:client=>mergeOperation(client,true),
  sessions:()=>{if(!sessionCache&&!sessionLoading&&!sessionDeleting&&!sessionError)startSessionScan();return {loading:sessionLoading,deleting:sessionDeleting,error:sessionError,...(sessionCache||{sessions:[],groups:[],warnings:[],sources:[]})};},
  refreshSessions:()=>{startSessionScan();return {started:true};},
  deleteSessions:removeSessions,
  copySession:({key,directoryKey,type})=>{
   if(sessionDeleting)throw new Error('会话删除中，暂不能复制记录');
   const session=sessionCache?.sessions.find(s=>s.key===key&&s.directoryKey===directoryKey);if(!session)throw new Error('会话不属于所选目录，请刷新列表');
   const text=type==='id'?session.id:resumeCommand(session,clients[session.client]?.path);clipboard.writeText(text);return {copied:true,command:type==='id'?undefined:text};
  },
  toggleGateway:async()=>{if(gateway.server)await gateway.stop();else await gateway.start();lastError='';menu();emit();await scriptRuntime.reconcile(!!gateway.server);return{running:!!gateway.server};},
  setAutostart:value=>{if(devTest)throw new Error('测试模式不更改登录启动');if(!app.isPackaged)throw new Error('开机启动请在打包版中设置');
   app.setLoginItemSettings({openAtLogin:!!value,path:process.env.PORTABLE_EXECUTABLE_FILE||process.execPath,args:['--hidden']});store.update(s=>{s.launchAtLogin=!!value;});emit();},
  openData:()=>shell.openPath(storageLayout.dataDir),
  openDocs:()=>shell.openPath(path.join(root,'docs/USER_GUIDE.md')),
  refreshClients:async()=>{const prior=clients;clients=await scanClients();emit();await clientUpdates.check(clients);const updates=clientUpdates.snapshot();return{detected:true,newClients:APP_IDS.filter(id=>clients[id]?.installed&&!prior[id]?.installed),checked:APP_IDS.filter(id=>clients[id]?.installed).length,failed:Object.values(updates).filter(s=>s.status==='check-error').length};},
  showClientErrorDetails:async client=>{
   if(!APP_IDS.includes(client))throw new Error('未知客户端');const status=clientUpdates.snapshot()[client],error=clientApplications.snapshot()[client]?.error||status?.error||clients[client]?.error||clientUpdates.batchSnapshot()?.results?.find(item=>item.client===client&&!item.updated)?.error;
   if(!error)throw new Error('当前客户端没有失败详情，请重新检测');
   return confirmations.request({kind:'info',title:CLIENT_LABELS[client]+' · 失败详情',text:error+'\n\n客户端位置：'+(status?.path||clients[client]?.path||'未检测到')+(status?.latestVersion?'\n目标版本：'+status.latestVersion:''),confirmLabel:'知道了'});
  },
  installClient:async client=>{
   const preview=await clientApplications.prepareInstall(client);
   const answer=await confirmations.request({kind:'install',title:'安装 '+CLIENT_LABELS[client]+'？',text:'安装版本：'+preview.version+'\n发布类型：'+(preview.version.includes('-')?'预发布版':'稳定版')+'\n官方 npm 包：'+CLIENT_PACKAGES[client]+'\n全局安装目录：'+preview.plan.prefix,warning:'确认后通过 npm 下载并安装此客户端。安装完成后会重新检测并显示实际安装路径。',confirmLabel:'开始安装'},{execute:async(_,progress)=>{progress('installing');try{return await clientApplications.install(preview);}finally{clients=await scanClients();emit();}}});
   if(answer.cancelled)clientApplications.discard(client);return answer.cancelled?{cancelled:true}:answer.result;
  },
  uninstallClient:async client=>{
   if(!APP_IDS.includes(client)||!clients[client]?.installed)throw new Error('未检测到客户端，请重新检测');const cap=clientApplications.capabilities(clients)[client];
   if(!cap.canUninstall)throw new Error(cap.reason||'未确认当前 npm 安装，无法在此卸载');
   const preview=await clientApplications.prepareUninstall(client);
   const answer=await confirmations.request({kind:'uninstall',title:'卸载 '+CLIENT_LABELS[client]+'？',text:'npm 包：'+preview.plan.packageName+'\n当前版本：'+preview.version+'\n安装路径：'+preview.path+'\n卸载目录：'+preview.plan.prefix,warning:'卸载此目录中的客户端程序。客户端配置、密钥、会话记录以及网关配置会保留；正在运行的 CLI 不会被结束。',confirmLabel:'确认卸载'},{execute:async(_,progress)=>{progress('uninstalling');try{return await clientApplications.uninstall(preview);}finally{clients=await scanClients();emit();}}});
   if(answer.cancelled)clientApplications.discard(client);return answer.cancelled?{cancelled:true}:answer.result;
  },
  checkClientUpdates:async()=>{clients=await scanClients();emit();await clientUpdates.check(clients);return clientUpdates.snapshot();},
  updateClient:async client=>{
   if(!Object.hasOwn(CLIENT_PACKAGES,client))throw new Error('未知客户端');const status=clientUpdates.snapshot()[client];if(status?.status!=='available'&&status?.status!=='error')throw new Error('请先检查客户端版本');
   if(!status.canUpdate)throw new Error(status.reason||'未确认当前 npm 安装，无法在此更新');
   const compatibility=CLIENTS.includes(client)?clientVersionProblem(client,{installed:true,version:status.latestVersion}):null;
   const answer=await confirmations.request({kind:'update',title:`更新 ${CLIENT_LABELS[client]}？`,text:`当前 ${status.currentVersion} → ${status.latestVersion}\n安装方式：${status.method}\n位置：${status.path}`,warning:'仅在本次确认后更新；正在运行的 CLI 不会被结束。更新完成后请重启 CLI。'+(compatibility?'\n新版本兼容提示：'+compatibility:''),confirmLabel:'开始更新'},{execute:async(_,progress)=>{progress('updating');try{return await clientUpdates.update(client,status.latestVersion);}finally{clients=await scanClients();emit();}}});
   return answer.cancelled?{cancelled:true}:answer.result;
  },
  updateAllClients:async()=>{
   const targets=clientUpdates.planAll();if(!targets.length)throw new Error('没有可在应用内升级的客户端，请先检查更新');
   const labels=CLIENT_LABELS,compatibility=targets.map(t=>CLIENTS.includes(t.client)?clientVersionProblem(t.client,{installed:true,version:t.latestVersion}):null).filter(Boolean);
   const answer=await confirmations.request({kind:'update',title:`全部升级 ${targets.length} 个客户端？`,text:targets.map(t=>`${labels[t.client]}：${t.currentVersion} → ${t.latestVersion}\n安装方式：${t.method}\n位置：${t.path}`).join('\n\n'),warning:'仅升级本次列出的客户端，确认后依次执行。单项失败会继续其余项并显示结果，失败项需要手动重试；正在运行的 CLI 不会被结束，完成后请重启 CLI。'+(compatibility.length?'\n新版本兼容提示：'+compatibility.join('；'):''),confirmLabel:'全部升级'},{execute:async(_,progress)=>{progress('updating');try{return await clientUpdates.updateAll(targets);}finally{clients=await scanClients();emit();}}});
   return answer.cancelled?{cancelled:true}:answer.result;
  },
  importProviders:async()=>{
   const result=await pickFile({title:'导入供应商（JSON，包含 Key）',mode:'open',extensions:['json'],maxBytes:4*1024*1024});if(result.cancelled)return{count:0,cancelled:true};
   let raw;try{raw=JSON.parse(result.result.data.toString('utf8').replace(/^\uFEFF/,''));}catch{throw new Error('导入文件不是有效 JSON，未导入任何供应商');}const items=Array.isArray(raw)?raw:raw.providers;
   if(!Array.isArray(items)||items.length>100)throw new Error('导入需为供应商数组，最多 100 个');
   const ps=items.map(x=>{const p=makeProvider(x);p.secret=store.encrypt(x.key);return p;});
   const names=[...store.state.providers,...ps].map(p=>p.name.toLowerCase());if(new Set(names).size!==names.length)throw new Error('名称重复，未导入任何供应商');
   store.update(s=>{s.providers.push(...ps);markDirty(s);});emit();return{count:ps.length};
  },
  exportProviders:async()=>{
   const r=await pickFile({title:'导出供应商模板（不含 Key）',mode:'save',extensions:['json'],defaultName:'my-gateway-providers.json'});if(r.cancelled)return{cancelled:true};
   const providers=publicState(store.state).providers.map(({id,hasKey,...p})=>({...p,key:''}));writeSelectedFile(r.result,JSON.stringify({providers},null,2));return{count:providers.length};
  }
 };
 const mutations=new Set(['saveMenuOrder','saveGatewayPort','saveProvider','deleteProvider','deleteProviders','deleteGlobalLogs','setClient','sync','restore','toggleGateway','importProviders','refreshClients','deleteSessions','scriptSave','scriptDelete','scriptPause','scriptRestart','updateClient','updateAllClients','installClient','uninstallClient']);let mutationQueue=Promise.resolve();
 ipcMain.handle('gateway:invoke',async(event,method,payload)=>{
  if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame?.url!==rendererUrl)return {ok:false,error:'未授权的调用来源'};
  if(!Object.hasOwn(operations,method))return{ok:false,error:'未知操作'};
  try{const invoke=()=>operations[method](payload);const pending=mutations.has(method)?mutationQueue.then(invoke):Promise.resolve().then(invoke);if(mutations.has(method))mutationQueue=pending.catch(()=>{});return{ok:true,data:await pending};}catch(e){return{ok:false,error:String(e.message||'操作失败')};}
 });
 await win.loadFile(path.join(root,'src/renderer/index.html'));
 mainWindowReady=true;startupReadyMs=Math.round(performance.now()-startupStarted);if(!devTest&&!process.argv.includes('--hidden'))win.show();notifySecondInstance();
 clients=await scanClients();emit();
 if(!devTest){void clientUpdates.check(clients);updateTimer=setInterval(()=>{if(!clientUpdates.updating)void clientUpdates.check();},4*60*60*1000);updateTimer.unref();}
}
