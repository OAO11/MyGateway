const path=require('node:path');const fs=require('node:fs');
function prepareFatalProfile(app){const parent=fs.realpathSync(app.getPath('temp')),directory=fs.mkdtempSync(path.join(parent,'my-gateway-startup-error-'));app.setPath('userData',directory);app.setPath('sessionData',directory);app.setPath('crashDumps',directory);app.once('quit',()=>{try{if(path.dirname(directory)===parent&&path.basename(directory).startsWith('my-gateway-startup-error-')&&!fs.lstatSync(directory).isSymbolicLink()&&fs.realpathSync(directory).toLowerCase()===directory.toLowerCase())fs.rmSync(directory,{recursive:true,force:true});}catch{}});return directory;}

let fatalWindow;
function showFatal({app,BrowserWindow,root,title,message}){
 if(fatalWindow&&!fatalWindow.isDestroyed()){fatalWindow.focus();return fatalWindow;}
 fatalWindow=new BrowserWindow({width:620,height:400,minWidth:480,minHeight:320,show:false,frame:false,resizable:true,backgroundColor:'#f5f7fa',title:'My Gateway',icon:path.join(root,process.platform==='win32'?'assets/icon.ico':'assets/icon.png'),webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
 fatalWindow.setMenu(null);fatalWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));fatalWindow.webContents.on('will-navigate',event=>event.preventDefault());
 fatalWindow.once('ready-to-show',()=>fatalWindow.show());fatalWindow.once('closed',()=>{fatalWindow=null;app.quit();});
 fatalWindow.loadFile(path.join(root,'src/renderer/fatal.html'),{query:{title:String(title),message:String(message)}});return fatalWindow;
}
module.exports={showFatal,prepareFatalProfile};
