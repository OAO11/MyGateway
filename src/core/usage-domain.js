import{cleanReasoning,sanitizeLogError}from'./request-log.js';
// Shared query validation is deliberately independent from Electron and all provider credentials.
import {CLIENT_LABELS}from'./client-registry.js';
export const CLIENT_NAMES=CLIENT_LABELS;
export const OUTCOMES=['success','http_error','network_error','cancelled','interrupted','stream_error','rejected'];
const text=(value,max=250)=>typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max):'';
const token=value=>Number.isSafeInteger(value)&&value>=0&&value<=1e12?value:null;
export function cleanUsageRecord(input){
 if(!input||typeof input!=='object'||!Object.hasOwn(CLIENT_NAMES,input.client))throw new Error('无效用量客户端');
 if(!Number.isSafeInteger(input.startedAt)||input.startedAt<0||input.startedAt>8640000000000000)throw new Error('无效请求时间');
 const id=text(input.id,80);if(!id)throw new Error('缺少用量记录ID');
 const durationMs=Number.isFinite(input.durationMs)&&input.durationMs>=0?input.durationMs:null;
 const firstTokenMs=Number.isFinite(input.firstTokenMs)&&input.firstTokenMs>=0&&durationMs!==null&&input.firstTokenMs<=durationMs?input.firstTokenMs:null;
 const result={id,startedAt:input.startedAt,client:input.client,providerId:text(input.providerId,128),provider:text(input.provider,160)||'未路由',model:text(input.model)||'未知模型',endpoint:['responses','responses/compact','messages','chat/completions'].includes(input.endpoint)?input.endpoint:'responses',status:Number.isInteger(input.status)&&input.status>=100&&input.status<=599?input.status:0,outcome:OUTCOMES.includes(input.outcome)?input.outcome:'network_error',durationMs,firstTokenMs,streaming:input.streaming===true?1:0};
 result.reasoningEffort=cleanReasoning(input.reasoningEffort);result.upstreamStatus=Number.isInteger(input.upstreamStatus)&&input.upstreamStatus>=100&&input.upstreamStatus<=599?input.upstreamStatus:null;result.errorMessage=result.outcome==='success'?null:sanitizeLogError(input.errorMessage);
 for(const key of ['inputTokens','newInputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','reasoningTokens','totalTokens'])result[key]=token(input[key]);
 if(result.inputTokens!==null&&result.cacheReadTokens!==null&&result.cacheReadTokens>result.inputTokens){result.cacheReadTokens=null;result.newInputTokens=null;}
 if(result.totalTokens!==null&&(result.inputTokens===null||result.outputTokens===null||result.totalTokens!==result.inputTokens+result.outputTokens))result.totalTokens=null;
 result.usageState=result.totalTokens!==null?'complete':Object.keys(result).some(k=>k.endsWith('Tokens')&&result[k]!==null)?'partial':'missing';
 result.usageNote=['capture_limit','invalid_usage','invalid_payload','unsupported_content_type','unsupported_encoding','decode_failed','decode_timeout','incomplete_stream','local_rejection'].includes(input.usageNote)?input.usageNote:null;
 return result;
}
export function calendarDate(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error('日期应为 YYYY-MM-DD');const[y,m,d]=value.split('-').map(Number),date=new Date(y,m-1,d);if(date.getFullYear()!==y||date.getMonth()!==m-1||date.getDate()!==d)throw new Error('日期无效');return date;}
export function usageQuery(input={},now=new Date()){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('统计参数无效');
 const range=input.range||'today';if(!['today','yesterday','7d','30d','all','custom'].includes(range))throw new Error('时间范围无效');
 let start=null,end=null;const today=new Date(now.getFullYear(),now.getMonth(),now.getDate());
 if(range==='custom'){start=calendarDate(input.from);const final=calendarDate(input.to);if(start>final)throw new Error('结束日期不能早于开始日期');end=new Date(final.getFullYear(),final.getMonth(),final.getDate()+1);}
 else if(range!=='all'){start=new Date(today);end=new Date(today.getFullYear(),today.getMonth(),today.getDate()+1);if(range==='yesterday'){start.setDate(start.getDate()-1);end=today;}if(range==='7d')start.setDate(start.getDate()-6);if(range==='30d')start.setDate(start.getDate()-29);}
 const client=input.client||'all';if(client!=='all'&&!Object.hasOwn(CLIENT_NAMES,client))throw new Error('客户端筛选无效');
 const tab=input.tab||'requests';if(!['requests','providers','models'].includes(tab))throw new Error('统计页签无效');
 const pageSize=input.pageSize??20;if(![20,50,100].includes(pageSize))throw new Error('每页应为20、50或100条');
 const page=input.page??1;if(!Number.isSafeInteger(page)||page<1)throw new Error('页码无效');
 const status=String(input.status??'all');if(!['all','success','errors','cancelled'].includes(status)&&!/^([1-5]\d{2})$/.test(status))throw new Error('状态码无效');
 const snapshot=input.snapshot??null;if(snapshot!==null&&(!Number.isSafeInteger(snapshot)||snapshot<0))throw new Error('快照无效');
 const filter=(v,max)=>{if(v==null||v==='all')return '';if(typeof v!=='string'||v.length>max)throw new Error('筛选值过长');return v;};
 const search=input.search??'';if(typeof search!=='string'||search.length>200)throw new Error('搜索值过长');
 return{range,start:start?.getTime()??null,end:end?.getTime()??null,client,provider:filter(input.provider,128),model:filter(input.model,250),tab,pageSize,page,status,snapshot,search};
}

// Explicit immutable IDs only; no filters or implicit all-record deletion.
export function usageDeletionIds(input){
 if(!Array.isArray(input)||!input.length||input.length>500||input.some(id=>typeof id!=='string'||!id.trim()||id.length>80))throw new Error('请选择 1 至 500 条有效日志');
 if(new Set(input).size!==input.length)throw new Error('日志选择不能包含重复 ID');
 return [...new Set(input)];
}
