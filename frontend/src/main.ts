import {gatewayAPI} from './gateway.ts';
window.gateway=gatewayAPI;
import('./renderer/app.ts').catch(error => {
 const root=document.getElementById('content');if(root)root.textContent='界面载入失败：'+String(error);
 console.error(error);
});
