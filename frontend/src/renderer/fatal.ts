import {query, queryAll} from "../dom.ts";
const details=new URLSearchParams(location.search);query('#fatal-title').textContent=details.get('title')||'My Gateway 启动失败';query('#fatal-message').textContent=details.get('message')||'无法完成启动';for(const id of['#fatal-close','#fatal-exit'])query(id).onclick=()=>window.close();
