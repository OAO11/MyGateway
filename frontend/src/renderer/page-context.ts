export function applyPageContext(page:string,{body,breadcrumb,names}:{body:HTMLElement;breadcrumb:HTMLElement;names:Record<string,string>}){
 body.dataset.page=page;
 breadcrumb.textContent=names[page]||page;
}
