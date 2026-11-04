// Request metadata only: never serialize request/response bodies into persistent logs.
const efforts=new Set(['none','minimal','low','medium','high','xhigh','max','auto','adaptive','disabled']);
export function reasoningFromRequest(body,protocol){
 const value=protocol==='messages'?body?.output_config?.effort:body?.reasoning?.effort??body?.reasoning_effort;
 if(typeof value==='string'&&efforts.has(value.toLowerCase()))return value.toLowerCase();
 if(protocol==='messages'){
  if(body?.thinking?.type==='disabled')return 'disabled';
  if(body?.thinking?.type==='adaptive')return 'adaptive';
  const budget=body?.thinking?.budget_tokens;if(body?.thinking?.type==='enabled'&&Number.isSafeInteger(budget)&&budget>0&&budget<=1e12)return 'budget:'+budget;
 }
 return null;
}
export function cleanReasoning(value){return typeof value==='string'&&(efforts.has(value)||/^budget:[1-9]\d{0,11}$/.test(value))?value:null;}
export function sanitizeLogError(value,secrets=[]){
 if(typeof value!=='string'||!value.trim())return null;
 let message=value.slice(0,65536);
 for(const secret of secrets){if(typeof secret!=='string'||secret.length<4)continue;for(const form of new Set([secret,encodeURIComponent(secret),JSON.stringify(secret).slice(1,-1)]))message=message.split(form).join('[已隐藏]');}
 message=message.replace(/\bBearer\s+[^\s"'<>;,]+/gi,'Bearer [已隐藏]').replace(/\bsk-[a-zA-Z0-9_-]{4,}/g,'[已隐藏]').replace(/((?:authorization|x-api-key|api[_-]?key|access[_-]?token|auth[_-]?token)\s*["']?\s*[:=]\s*["']?)[^\s"'<>;,}]+/gi,'$1[已隐藏]');
 message=message.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ').replace(/<[^>]*>/g,' ').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
 return message?message.slice(0,2048):null;
}
export function upstreamError(payload){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))return null;
 const error=payload.error??payload.response?.error;
 if(typeof error==='string')return error;
 const message=error?.message??payload.message??payload.msg??payload.detail;
 const code=error?.code??error?.type??payload.code;
 if(typeof message==='string')return typeof code==='string'&&code!==message?code+': '+message:message;
 const incomplete=payload.response?.incomplete_details?.reason??payload.incomplete_details?.reason;
 return typeof incomplete==='string'?incomplete:typeof code==='string'?code:null;
}
