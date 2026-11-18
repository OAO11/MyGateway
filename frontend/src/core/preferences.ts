export const MENU_ITEMS=[{id:'overview',label:'工作台'},{id:'providers',label:'供应商'},{id:'models',label:'模型广场'},{id:'clients',label:'客户端'},{id:'statusline',label:'客户端状态栏'},{id:'global-logs',label:'全局日志'},{id:'sessions',label:'会话记录'},{id:'scripts',label:'自定义脚本'},{id:'usage',label:'用量统计'},{id:'settings',label:'设置与备份'}];
export const DEFAULT_MENU_ORDER=MENU_ITEMS.map(item=>item.id);
export function normalizeMenuOrder(value = undefined){return[...new Set([...(Array.isArray(value)?value:[]).filter(id=>DEFAULT_MENU_ORDER.includes(id)),...DEFAULT_MENU_ORDER])];}
export function validateMenuOrder(value){if(!Array.isArray(value)||value.length!==DEFAULT_MENU_ORDER.length||new Set(value).size!==value.length||value.some(id=>!DEFAULT_MENU_ORDER.includes(id)))throw new Error('菜单顺序无效，请重新排序');return[...value];}
export function validatePort(value){if(typeof value!=='number'&&(typeof value!=='string'||!/^\d{1,5}$/.test(value)))throw new Error('端口必须是 1–65535 之间的整数');const port=Number(value);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('端口必须是 1–65535 之间的整数');return port;}

export function isLocalGatewayUrl(value,port){const url=new URL(value);return ['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&Number(url.port||(url.protocol==='https:'?443:80))===Number(port);}
