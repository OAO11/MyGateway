import {stripVTControlCharacters} from 'node:util';

export function decodeClientOutput(value,{trimmedStart=false}={}){
 if(!Buffer.isBuffer(value))return String(value??'');
 // cmd.exe can emit localized Windows errors in GBK, while Node/npm emit UTF-8.
 for(let skip=0;skip<=(trimmedStart?3:0);skip++)try{return new TextDecoder('utf-8',{fatal:true}).decode(value.subarray(skip));}catch{}
 try{return new TextDecoder('gb18030').decode(value);}catch{return value.toString('utf8');}
}
function errorMessage(value,seen=new Set()){
 if(value==null)return '';
 if(Buffer.isBuffer(value))return decodeClientOutput(value);
 if(typeof value!=='object')return String(value);
 if(seen.has(value)||seen.size>=4)return '';
 seen.add(value);
 const message=String(value.message||value),code=value.code?` [${value.code}]`:'';
 const cause=value.cause?errorMessage(value.cause,seen):'';
 return message+code+(cause?'\n原因：'+cause:'');
}
export function clientFailureText(value,{env=process.env,limit=12000}={}){
 let text=stripVTControlCharacters(errorMessage(value)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/\r\n?/g,'\n');
 const secrets=Object.entries(env).filter(([key,value])=>/(?:TOKEN|PASSWORD|PASSWD|SECRET|AUTH|API_?KEY|(?:^|_)KEY(?:$|_))/i.test(key)&&typeof value==='string'&&value.length>=6).flatMap(([,value])=>[value,encodeURIComponent(value)]);
 for(const secret of [...new Set(secrets)].sort((a,b)=>b.length-a.length))text=text.replaceAll(secret,'[已隐藏]');
 text=text.replace(/(https?:\/\/)[^\s/@]+@/gi,'$1[已隐藏]@')
  .replace(/((?:authorization|proxy-authorization)\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s]+/gi,'$1[已隐藏]')
  .replace(/\b(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,'$1[已隐藏]')
  .replace(/(\b(?:_authToken|token|[\w-]{0,100}(?:api[_-]?key|auth[_-]?token|password|secret|access[_-]?token))\s*[=:]\s*["']?)[^\s"',;]+/gi,'$1[已隐藏]')
  .replace(/([?&](?:token|key|apikey|api_key|access_token|auth)=)[^&\s]+/gi,'$1[已隐藏]')
  .replace(/\bsk-[A-Za-z0-9_-]{12,}/g,'[已隐藏]').trim();
 if(text.length>limit){const half=Math.max(1,Math.floor((limit-32)/2));text=text.slice(0,half)+'\n…输出过长，已省略中间部分…\n'+text.slice(-half);}
 return text;
}
export function clientProcessFailure({action='客户端更新',file='',error,stdout='',stderr='',exitCode,signal,timedOut=false,env=process.env}={}){
 const options={env},processError=clientFailureText(error,options),out=clientFailureText(stdout,options),err=clientFailureText(stderr,options),code=error?.code||error?.errno;
 const evidence=[processError,err,out].join('\n'),processInfo=err?processError.split('\n')[0]:processError;let reason;
 if(timedOut||code==='ETIMEDOUT')reason='执行超时，操作可能尚未完成，请重新检测客户端';
 else if(/ERR_CHILD_PROCESS_STDIO_MAXBUFFER/.test(String(code)))reason='客户端输出超过读取限制';
 else if(['ENOEXEC',193,216].includes(code)||/与正在运行的 Windows 版本不兼容|not compatible with[^\n]*(?:Windows|version)|not a valid Win32 application|不是有效的 Win32 应用程序|ERROR_BAD_EXE_FORMAT|STATUS_INVALID_IMAGE_FORMAT/i.test(evidence))reason='Windows 版本或程序架构不兼容';
 else if(code==='ENOENT')reason='找不到要执行的程序或安装文件';
 else if(/EACCES|EPERM|EBUSY|access denied|拒绝访问|另一个程序正在使用|文件被占用/i.test(evidence))reason='安装文件被占用或目录没有写入权限';
 else if(/ENOTFOUND|ECONNRESET|ECONNREFUSED|EAI_AGAIN|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE/.test(evidence))reason='下载或网络连接失败';
 else if(error?.killed)reason='进程被终止或运行超时';
 else reason=(err||processError||out).split('\n').find(line=>/error|ERR!|失败|不兼容/i.test(line))||(err||processError||out).split('\n').find(Boolean)||'进程未提供具体错误输出';
 if(reason.length>240)reason=reason.slice(0,237)+'…';
 const status=typeof exitCode==='number'?`（退出码 ${exitCode}）`:signal?`（终止信号 ${signal}）`:'';
 return clientFailureText([`${action}失败：${reason}${status}`,file?'执行程序：'+file:'',code?'系统错误码：'+code:'',processError&&!(err&&processError.includes(err))?'系统信息：\n'+processInfo:'',err?'错误输出：\n'+err:'',out?'标准输出：\n'+out:''].filter(Boolean).join('\n\n'),options);
}
