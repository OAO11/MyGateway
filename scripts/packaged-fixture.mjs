// Never launches an empty production profile just to test packaging.
import fs from'node:fs';import path from'node:path';import {_electron as electron}from'playwright';
export async function seedPackagedData(directory){
 const data=path.join(directory,'data'),profile=path.join(data,'profile'),state=path.join(profile,'state.json');
 if(fs.existsSync(state))return;
 const home=path.join(directory,'seed-clients');fs.mkdirSync(home,{recursive:true});
 const app=await electron.launch({args:['.'],env:{...process.env,MY_GATEWAY_TEST_DATA:profile,XDG_CONFIG_HOME:path.join(home,'.config'),XDG_DATA_HOME:path.join(home,'.local','share'),CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),OPENCODE_CONFIG:path.join(home,'opencode.json'),OPENCODE_DATA_DIR:path.join(home,'open-data'),PI_CODING_AGENT_DIR:path.join(home,'.pi','agent')}});
 try{const page=await app.firstWindow();await page.waitForSelector('#content h1');}finally{await app.close();}
 fs.mkdirSync(path.join(data,'browser'),{recursive:true});fs.copyFileSync(path.join(profile,'browser','Local State'),path.join(data,'browser','Local State'),fs.constants.COPYFILE_EXCL);
}
