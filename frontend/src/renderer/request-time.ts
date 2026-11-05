// Historical records may be missing a timestamp. Never format an invalid Date.
export function requestTime(value){
 const date=value===null||value===undefined||value===''?null:new Date(value);
 if(!date||!Number.isFinite(date.getTime()))return{iso:'',label:'—',fullLabel:'—',title:'请求时间未记录'};
 const pad=n=>String(n).padStart(2,'0'),fullLabel=`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
 return{iso:date.toISOString(),fullLabel,label:date.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}),title:date.toLocaleString('zh-CN')};
}
