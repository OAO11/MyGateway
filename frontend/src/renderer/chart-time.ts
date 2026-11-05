export function chartTime(label:string,bucket='hour'){
 const pad=(n:number)=>String(n).padStart(2,'0');
 const datePart=(date:Date)=>`${date.getFullYear()}/${pad(date.getMonth()+1)}/${pad(date.getDate())}`;
 if(bucket==='month'&&/^\d{4}-\d{2}$/.test(label))return {title:label.replace('-','/')+'（整月）',axis:label,zone:'本地时间'};
 if(bucket==='day'&&/^\d{4}-\d{2}-\d{2}$/.test(label))return {title:label.replaceAll('-','/')+'（全天）',axis:label.slice(5),zone:'本地时间'};
 // Explicit offsets from Go avoid treating local clock labels as UTC timestamps.
 const date=new Date(label);
 if(!Number.isFinite(date.getTime()))return {title:'时间未记录',axis:'—',zone:'本地时间'};
 const end=new Date(date.getTime()+3600000);
 const clock=(d:Date)=>`${pad(d.getHours())}:${pad(d.getMinutes())}`;
 const zone=new Intl.DateTimeFormat('zh-CN',{timeZoneName:'longOffset'}).formatToParts(date).find(p=>p.type==='timeZoneName')?.value||'本地时间';
 return {title:`${datePart(date)} ${clock(date)} – ${datePart(end)===datePart(date)?'':datePart(end)+' '}${clock(end)}`,axis:clock(date),zone:`本地时间 · ${zone}`};
}
export function mountChartTooltip(root:Element){
 const chart=root.querySelector<HTMLElement>('.usage-chart');
 if(!chart||chart.dataset.tooltipMounted)return;chart.dataset.tooltipMounted='true';
 const tooltip=document.createElement('div');tooltip.className='usage-chart-tooltip';tooltip.setAttribute('role','tooltip');tooltip.hidden=true;chart.append(tooltip);
 const hide=()=>{tooltip.hidden=true;};
 const show=(event:Event)=>{
  const target=event.target instanceof Element?event.target.closest<SVGGElement>('[data-chart-title]'):null;if(!target){hide();return;}
  tooltip.replaceChildren();
  const title=document.createElement('strong');title.textContent=target.dataset.chartTitle||'时间未记录';tooltip.append(title);
  const zone=document.createElement('small');zone.textContent=target.dataset.chartZone||'本地时间';tooltip.append(zone);
  for(const [label,value] of [['Tokens',target.dataset.chartTokens],['请求数',target.dataset.chartRequests]]){
   const row=document.createElement('span'),name=document.createElement('span'),count=document.createElement('b');name.textContent=label||'';count.textContent=value||'—';row.append(name,count);tooltip.append(row);
  }
  tooltip.hidden=false;
  const chartBox=chart.getBoundingClientRect(),bar=target.getBoundingClientRect();
  const pointer=event instanceof MouseEvent?event.clientX:bar.x+bar.width/2;
  tooltip.style.left=Math.max(8,Math.min(pointer-chartBox.left-tooltip.offsetWidth/2,chartBox.width-tooltip.offsetWidth-8))+'px';
  tooltip.style.top=Math.max(4,bar.top-chartBox.top-tooltip.offsetHeight-8)+'px';
 };
 chart.addEventListener('pointermove',show);chart.addEventListener('pointerleave',hide);chart.addEventListener('focusin',show);chart.addEventListener('focusout',hide);
 chart.addEventListener('keydown',e=>{if(e.key==='Escape')hide();});
}
