export function clientPageMarkupForNavigation(currentPage,targetPage,{captureDraft,collapse,render}){
 const touchesClients=currentPage==='clients'||targetPage==='clients';
 if(currentPage==='clients')captureDraft();
 if(touchesClients)collapse();
 return touchesClients?render():undefined;
}
