// Historical records may be missing a timestamp. Never format an invalid Date.
export function requestTime(value){
 const date=value===null||value===undefined||value===''?null:new Date(value);
 if(!date||!Number.isFinite(date.getTime()))return{iso:'',label:'—',fullLabel:'—',title:'请求时间未记录'};
 const pad=n=>String(n).padStart(2,'0'),fullLabel=`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
 return{iso:date.toISOString(),fullLabel,label:fullLabel,title:fullLabel};
}

export function renderRequestTime(value,esc:(value:unknown)=>string){
 const time=requestTime(value);
 return `<time class="app-time"${time.iso?` datetime="${time.iso}"`:''} title="${esc(time.title)}">${esc(time.fullLabel)}</time>`;
}
