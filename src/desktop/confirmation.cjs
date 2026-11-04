const {randomUUID}=require('node:crypto');
const controllers=new WeakMap();
class ConfirmationController{
 constructor(send=()=>{}){this.send=send;this.active=null;}
 get busy(){return !!this.active;}
 get executing(){return !!this.active?.executing;}
 view(){const a=this.active;if(!a)return null;const {title='',text='',warning='',directory='',groups=[],count,confirmLabel='确认',kind='delete',details=[],detailsLabel='',file}=a.summary;return{id:a.id,title,text,warning,directory,groups,count,confirmLabel,kind,details,detailsLabel,file,phase:a.phase,error:a.error};}
 notify(){this.send(this.view());}
 request(initial,{prepare,execute}={}){
  if(this.active)return Promise.reject(new Error('已有确认操作，请先完成或取消'));
  return new Promise((resolve,reject)=>{
   const a={id:randomUUID(),summary:initial,phase:prepare?'preparing':'ready',error:'',presented:false,executing:false,execute,resolve,reject};this.active=a;this.notify();
   if(prepare)Promise.resolve().then(prepare).then(value=>{if(this.active!==a)return;a.summary={...initial,...value};a.phase='ready';this.notify();},error=>{if(this.active!==a)return;a.error=String(error.message);a.phase='error';this.notify();});
  });
 }
 answer(payload={}){
  const a=this.active;if(!a||payload.id!==a.id)return{accepted:false};
  if(payload.presented===true){a.presented=true;return{accepted:true};}
  if(a.executing)return{accepted:false};
  if(payload.confirmed===false){this.finish(a,{cancelled:true});return{accepted:true};}
  if(payload.confirmed!==true||!a.presented||a.phase!=='ready'||(a.error&&a.summary.kind!=='file'))return{accepted:false};
  a.executing=true;a.error='';a.phase='validating';this.notify();
  Promise.resolve().then(()=>a.execute?a.execute(a.summary,phase=>{if(this.active===a&&['validating','deleting','cleaning','updating','installing','uninstalling'].includes(phase)){a.phase=phase;this.notify();}},a.summary.kind==='file'?payload.value:undefined):true).then(result=>this.finish(a,{cancelled:false,result}),error=>{if(a.summary.kind==='file'&&this.active===a){a.executing=false;a.phase='ready';a.error=String(error.message);this.notify();}else this.finish(a,null,error);});return{accepted:true};
 }
 finish(a,result,error){if(this.active!==a)return;this.active=null;this.notify();if(error)a.reject(error);else a.resolve(result);}
 cancel(){const a=this.active;if(a&&!a.executing)this.finish(a,{cancelled:true});}
}
function attachConfirmation(parent,{ipcMain,rendererUrl}){
 const c=new ConfirmationController(state=>{if(!parent.isDestroyed())parent.webContents.send('gateway:prompt-changed',state);});controllers.set(parent,c);
 const valid=e=>e.sender===parent.webContents&&e.senderFrame===parent.webContents.mainFrame&&e.senderFrame?.url===rendererUrl;
 ipcMain.handle('gateway:prompt-state',e=>{if(!valid(e))throw new Error('未授权的确认来源');return c.view();});
 ipcMain.handle('gateway:prompt-answer',(e,payload)=>{if(!valid(e))throw new Error('未授权的确认来源');return c.answer(payload);});
 parent.webContents.on('render-process-gone',()=>c.cancel());parent.once('closed',()=>{c.cancel();ipcMain.removeHandler('gateway:prompt-state');ipcMain.removeHandler('gateway:prompt-answer');controllers.delete(parent);});return c;
}
const getConfirmation=parent=>{const c=controllers.get(parent);if(!c)throw new Error('应用内确认界面尚未准备好');return c;};
module.exports={ConfirmationController,attachConfirmation,getConfirmation};
