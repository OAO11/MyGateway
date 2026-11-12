import {gatewayAPI} from './gateway.ts';
import './react-modules.css';
window.gateway=gatewayAPI;
import('./renderer/app.ts').catch(error => {
 const root=document.getElementById('react-page-root');if(root)root.textContent='界面载入失败：'+String(error);
 console.error(error);
});
