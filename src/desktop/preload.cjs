const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('gateway',{
 promptState:()=>ipcRenderer.invoke('gateway:prompt-state'),
 answerPrompt:payload=>ipcRenderer.invoke('gateway:prompt-answer',payload),
 onPrompt:callback=>{const listener=(_,state)=>callback(state);ipcRenderer.on('gateway:prompt-changed',listener);return()=>ipcRenderer.removeListener('gateway:prompt-changed',listener);},
 invoke:async(method,payload)=>{const result=await ipcRenderer.invoke('gateway:invoke',method,payload);if(!result.ok)throw new Error(result.error);return result.data;},
 onChange:callback=>{const listener=()=>callback();ipcRenderer.on('gateway:changed',listener);return()=>ipcRenderer.removeListener('gateway:changed',listener);}
});
