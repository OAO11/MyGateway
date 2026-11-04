const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process'),{createHash}=require('node:crypto');
function buildStorageKey(){
 if(process.platform!=='win32')throw new Error('The Windows startup validator must be compiled with the Windows .NET Framework compiler.');
 const root=path.resolve(__dirname,'..'),source=path.join(root,'src/desktop/storage-key-validator.cs'),output=path.join(root,'build/storage-key-validator.exe'),compiler=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe');
 if(!fs.existsSync(compiler))throw new Error('Windows .NET Framework C# compiler is unavailable: '+compiler);
 const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex'),sourceSha256=hash(source),compilerSha256=hash(compiler),manifest=path.join(root,'build/storage-key-validator.json');try{const previous=JSON.parse(fs.readFileSync(manifest,'utf8'));if(previous.sourceSha256===sourceSha256&&previous.compilerSha256===compilerSha256&&previous.sha256===hash(output))return previous;}catch{}
 fs.mkdirSync(path.dirname(output),{recursive:true});execFileSync(compiler,['/nologo','/optimize+','/target:exe','/platform:x64','/reference:System.Security.dll','/out:'+output,source],{windowsHide:true,stdio:'pipe'});
 const result={sourceSha256,compilerSha256,sha256:hash(output),bytes:fs.statSync(output).size};fs.writeFileSync(path.join(root,'build/storage-key-validator.json'),JSON.stringify(result,null,2));return result;
}
module.exports=()=>buildStorageKey();module.exports.buildStorageKey=buildStorageKey;if(require.main===module)console.log(JSON.stringify(buildStorageKey(),null,2));
