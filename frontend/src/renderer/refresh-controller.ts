// Serialize snapshots and coalesce background events without delaying explicit actions.
export function createRefreshController({refresh,onError=(_error:any)=>{},isHidden=()=>false,delay=500,schedule=setTimeout,cancel=clearTimeout}){
 let running=false,pending=null,timer=null,hiddenDirty=false,disposed=false;
 async function drain(){
  if(running||!pending||disposed)return;
  const batch=pending;pending=null;running=true;
  try{await refresh({live:batch.live});for(const waiter of batch.waiters)waiter.resolve();}
  catch(error){for(const waiter of batch.waiters)waiter.reject(error);}
  finally{running=false;if(pending)void drain();}
 }
 function run({live=false}={}){
  if(disposed)return Promise.resolve();
  return new Promise<void>((resolve,reject)=>{if(!pending)pending={live,waiters:[]};else pending.live=pending.live&&live;pending.waiters.push({resolve,reject});void drain();});
 }
 function notify(){
  if(disposed)return;if(isHidden()){hiddenDirty=true;return;}if(timer!==null)return;
  timer=schedule(()=>{timer=null;if(isHidden()){hiddenDirty=true;return;}run({live:true}).catch(onError);},delay);
 }
 function visibilityChanged(){
  if(isHidden()){if(timer!==null){cancel(timer);timer=null;hiddenDirty=true;}return;}
  if(hiddenDirty){hiddenDirty=false;run({live:true}).catch(onError);}
 }
 return {run,notify,visibilityChanged,dispose(){disposed=true;if(timer!==null)cancel(timer);timer=null;if(pending){for(const waiter of pending.waiters)waiter.resolve();pending=null;}}};
}

// Request counters must not rebuild unrelated forms, catalogues or long conversations.
export function backgroundViewKey(state,page){
 if(!state)return '';
 const {appUpdate,sessionStatus,runtime,...config}=state;
 const {requestCount,usage,scripts,...stableRuntime}=runtime||{};
 const {logs,...scriptState}=scripts||{};
 return JSON.stringify({...config,sessionStatus:page==='sessions'?sessionStatus:undefined,appUpdate:page==='settings'?appUpdate:undefined,runtime:{...stableRuntime,scripts:{...scriptState,...(page==='scripts'?{logs}:{})},...(['overview','usage','global-logs'].includes(page)?{requestCount,usage}:{})}});
}
