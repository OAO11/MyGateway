export type StatuslineClient = 'claude' | 'codex';
export interface Widget { id:string; type:string; color?:string; backgroundColor?:string; bold?:boolean; rawValue?:boolean; customText?:string; character?:string; customSymbol?:string; commandPath?:string; [key:string]:unknown }
export interface ClaudeSettings { version?:number; lines:Widget[][]; powerline?:{enabled?:boolean;theme?:string;separators?:string[];[key:string]:unknown}; [key:string]:unknown }
export interface CatalogItem {type:string;displayName:string;description:string;category:string;searchText?:string;color?:string;supportsColors?:boolean;supportsRawValue?:boolean}
export interface StatuslineView {client:StatuslineClient;path:string;source:string;revision:string;enabled:boolean;managed:boolean;hasBackup:boolean;settings:ClaudeSettings;items:string[];useColors:boolean;lines:string[];catalog:CatalogItem[];themes:string[];warning:string}
export interface StatuslineDraft {enabled:boolean;settings:ClaudeSettings;items:string[];useColors:boolean}
export const draftOf=(view:StatuslineView):StatuslineDraft=>({enabled:view.enabled,settings:structuredClone(view.settings),items:[...view.items],useColors:view.useColors});
export const moveItem=<T,>(items:T[],from:number,to:number):T[]=>{if(from<0||to<0||from>=items.length||to>=items.length)return items;const next=[...items];next.splice(to,0,next.splice(from,1)[0]);return next;};
export function moveWidget(lines:Widget[][],fromRow:number,fromIndex:number,toRow:number,toIndex:number):Widget[][] {
 if(!lines[fromRow]?.[fromIndex]||!lines[toRow])return lines;
 const next=lines.map(line=>[...line]);const [item]=next[fromRow].splice(fromIndex,1);
 next[toRow].splice(Math.max(0,Math.min(toIndex,next[toRow].length)),0,item);return next;
}
export function patchWidget(settings:ClaudeSettings,id:string,patch:Partial<Widget>):ClaudeSettings {
 return {...settings,lines:settings.lines.map(row=>row.map(widget=>widget.id===id?{...widget,...patch}:widget))};
}
export function addNativeItem(items:string[],id:string):string[]{return items.includes(id)?items:[...items,id];}
export const nativeCatalog = [
 ['model-with-reasoning','模型与推理强度','模型','GPT-5.4 · high'],['model','模型名称','模型','GPT-5.4'],['reasoning','推理强度','模型','high'],
 ['provider','供应商','模型','My Gateway'],['profile','配置档案','模型','default'],['permissions','权限模式','会话','workspace-write'],['approval-mode','审批模式','会话','on-request'],
 ['context-remaining','剩余上下文','用量','82% left'],['context-used','已用上下文','用量','18% used'],['context-window-size','上下文窗口','用量','258K context'],['used-tokens','已用 Token','用量','46.4K tokens'],['total-input-tokens','累计输入 Token','用量','42.1K in'],['total-output-tokens','累计输出 Token','用量','4.3K out'],
 ['five-hour-limit','5 小时额度','用量','5h 92%'],['weekly-limit','每周额度','用量','weekly 85%'],['thread-credits','会话积分','用量','12 credits'],['estimated-thread-cost','预计会话费用','用量','$0.42'],
 ['current-dir','当前目录','项目','~/my-project'],['project-name','项目名称','项目','my-project'],['hostname','主机名称','项目','DESKTOP'],['git-branch','Git 分支','Git','main'],['pull-request-number','PR 编号','Git','PR #42'],['branch-changes','分支变更','Git','+128 −36'],
 ['run-state','运行状态','会话','Working'],['codex-version','Codex 版本','会话','Codex CLI'],['thread-id','会话 ID','会话','019c…eab4'],['thread-name','会话名称','会话','添加状态栏'],['thread-title','会话标题','会话','添加状态栏'],['workspace-headline','工作区摘要','会话','Implement settings'],['task-progress','任务进度','会话','2/3 tasks'],['fast-mode','快速模式','会话','Fast'],['daybreak','Daybreak 状态','会话','Daybreak'],['raw-output','原始输出模式','会话','Raw output'],
].map(([type,displayName,category,sample])=>({type,displayName,category,sample,description:type}));
const nativeAliases:Record<string,string>={'model-name':'model','project':'project-name','project-root':'project-name','status':'run-state','approval':'approval-mode','context-usage':'context-used','session-id':'thread-id','model-provider':'provider'};
export function nativeItem(id:string) {return nativeCatalog.find(item=>item.type===(nativeAliases[id]??id))??{type:id,displayName:id,category:'现有组件',sample:`[${id}]`,description:'保留当前配置中的组件'};}
export const nativePreview=(items:string[])=>items.map(id=>nativeItem(id).sample).join(' · ');

export interface AnsiPart {text:string;style:{color?:string;backgroundColor?:string;fontWeight?:number;opacity?:number}}
const ansiColors=['#303644','#ed8796','#a6da95','#eed49f','#8aadf4','#c6a0f6','#8bd5ca','#cad3f5','#6e738d','#f5a6b8','#b9edaa','#f5e0a8','#b7cafa','#d9b6fb','#a5eee0','#ffffff'];
export function ansiColor(index:number):string {
 if(index<16)return ansiColors[index]??ansiColors[7];
 if(index>=232){const n=8+(Math.min(index,255)-232)*10;return `rgb(${n},${n},${n})`;}
 const levels=[0,95,135,175,215,255],n=index-16;return `rgb(${levels[Math.floor(n/36)]},${levels[Math.floor(n/6)%6]},${levels[n%6]})`;
}
// Render as React text nodes; OSC links and other terminal control sequences are never HTML.
export function ansiParts(value:string):AnsiPart[] {
 const parts:AnsiPart[]=[];let style:AnsiPart['style']={};
 const safe=value.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g,'');
 const pattern=/\x1b\[([0-9;]*)m/g;let offset=0;
 const push=(text:string)=>{text=text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');if(text)parts.push({text,style:{...style}});};
 for(const match of safe.matchAll(pattern)) {
  push(safe.slice(offset,match.index));offset=match.index+match[0].length;
  const codes=(match[1]||'0').split(';').map(Number);
  for(let i=0;i<codes.length;i++){const c=codes[i];if(c===0)style={};else if(c===1)style.fontWeight=700;else if(c===2)style.opacity=.65;else if(c===22){delete style.fontWeight;delete style.opacity;}else if(c===39)delete style.color;else if(c===49)delete style.backgroundColor;else if(c>=30&&c<=37)style.color=ansiColor(c-30);else if(c>=90&&c<=97)style.color=ansiColor(c-90+8);else if(c>=40&&c<=47)style.backgroundColor=ansiColor(c-40);else if(c>=100&&c<=107)style.backgroundColor=ansiColor(c-100+8);else if(c===38||c===48){const key=c===38?'color':'backgroundColor';if(codes[i+1]===5&&codes[i+2]>=0&&codes[i+2]<=255){style[key]=ansiColor(codes[i+2]);i+=2;}else if(codes[i+1]===2&&codes.slice(i+2,i+5).length===3&&codes.slice(i+2,i+5).every(n=>n>=0&&n<=255)){style[key]=`rgb(${codes.slice(i+2,i+5).join(',')})`;i+=4;}}}
 }
 push(safe.slice(offset));return parts;
}
