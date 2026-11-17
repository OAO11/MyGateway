export const requestStatusFilters=[['success','成功'],['errors','错误'],['failed','失败'],['cancelled','已取消']] as const;

export function normalizeRequestStatus(value:string){
 return requestStatusFilters.some(([status])=>status===value)?value:'all';
}

const outcomes={success:'成功',http_error:'上游错误',network_error:'连接失败',cancelled:'客户端取消',interrupted:'响应中断',stream_error:'流内错误',rejected:'网关拒绝'};
export const requestOutcomeLabel=(outcome:string)=>outcomes[outcome]||'请求失败';

// The final outcome determines the colour: a 200 response can still fail mid-stream.
export function renderHttpStatus(status:number|null|undefined,success:boolean,esc:(value:unknown)=>string){
 const code=status||'—',label=status?`HTTP ${status}`:'无 HTTP 响应';
 return `<span class="http-status ${success?'success':'error'}" aria-label="${esc(label)}">${esc(code)}</span>`;
}

export function renderRequestStatus(row:{status?:number;outcome?:string},esc:(value:unknown)=>string,status=row.status){
 const success=row.outcome==='success';
 return `<span class="request-status">${renderHttpStatus(status,success,esc)}${success?'':`<small class="request-outcome">${esc(requestOutcomeLabel(row.outcome))}</small>`}</span>`;
}
