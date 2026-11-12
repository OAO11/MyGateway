export const PAGINATION_PAGE_SIZES=Object.freeze([10,20,50,100,200]);

export function renderPagination({summary,refreshed='',page,pageCount,pageSize,actionAttribute='data-pagination-action',pageAttribute='data-pagination-page',actionPrefix='',sizeId='page-size',sizeLabel='每页条数',className='pagination-bar',disabled=false,sizeText=size=>`每页 ${size} 条`}){
 const pages=Math.max(1,Number(pageCount)||1),current=Math.max(1,Math.min(Number(page)||1,pages));
 const attr=(name)=>`${actionAttribute}="${actionPrefix}${name}"`;
 const shown=new Set([1,pages,current-1,current,current+1]);let last=0;
 const numbers=[...shown].filter(value=>value>=1&&value<=pages).sort((a,b)=>a-b).map(value=>{
  const gap=last&&value-last>1?'<span class="pagination-gap" aria-hidden="true">…</span>':'';last=value;
  return gap+`<button type="button" class="pagination-page-number ${value===current?'active':''}" ${attr('page')} ${pageAttribute}="${value}" aria-label="第 ${value} 页" ${value===current?'aria-current="page"':''} ${disabled?'disabled':''}>${value}</button>`;
 }).join('');
 const arrow=(action,label,glyph,inactive)=>`<button type="button" class="icon-button pagination-arrow" ${attr(action)} aria-label="${label}" ${disabled||inactive?'disabled':''}>${glyph}</button>`;
 return `<div class="${className}"><span class="pagination-summary">${summary}</span>${refreshed?`<span class="pagination-refreshed">${refreshed}</span>`:''}<div class="pagination-controls"><select data-history-select id="${sizeId}" aria-label="${sizeLabel}" ${disabled?'disabled':''}>${PAGINATION_PAGE_SIZES.map(size=>`<option value="${size}" ${Number(size)===Number(pageSize)?'selected':''}>${sizeText(size)}</option>`).join('')}</select>${arrow('first','第一页','«',current<=1)}${arrow('previous','上一页','‹',current<=1)}${numbers}${arrow('next','下一页','›',current>=pages)}${arrow('last','最后一页','»',current>=pages)}</div></div>`;
}
