// Colour themes shift the brand hue and scale its chroma; see frontend/theme-colors.ts.
// Preset colours are the 500 shades of the Tailwind CSS palette (MIT), already a dependency.
import {HEX_COLOR,hexToOklch,hslHue,oklchToRgb,shiftHex} from './theme-color-math.ts';
export interface Theme {preset:string;hue:number;saturation:number}
const BRAND='#3b82f6',brand=hexToOklch(BRAND)!;
export const BASE_HUE=Math.round(brand.h);
const PRESET_COLORS:[string,string,string][]=[
 ['blue','默认蓝',BRAND],['sky','天蓝','#0ea5e9'],['indigo','靛蓝','#6366f1'],['violet','紫罗兰','#8b5cf6'],['purple','紫色','#a855f7'],
 ['teal','青色','#14b8a6'],['emerald','翠绿','#10b981'],['orange','橙色','#f97316'],['rose','玫红','#f43f5e'],['slate','石墨灰','#64748b']
];
// Each preset takes the hue of its palette colour and that colour's chroma relative to the
// brand blue, so a naturally softer colour such as teal is not forced to blue's intensity.
export const THEME_PRESETS=PRESET_COLORS.map(([id,label,color])=>{
 const target=hexToOklch(color)!;
 return id==='blue'?{id,label,color,hue:BASE_HUE,saturation:100}:{id,label,color,hue:Math.round(target.h),saturation:Math.min(110,Math.round(target.c/brand.c*100))};
});
export const DEFAULT_THEME:Theme={preset:'blue',hue:BASE_HUE,saturation:100};
export const THEME_STORAGE_KEY='my-gateway-theme';
// SVG artwork referenced from the stylesheets; it is recoloured at runtime for the theme.
const SVG_ASSETS=['client-update-arrows','dashboard-waves','dialog-waves','field-building','field-key','field-link','field-shield','file-upload','folder-outline','script-import-art','workspace-waves'];
// hue is the absolute brand hue in OKLCH (0–359), saturation a percentage of the original (0–140).
export function normalizeTheme(value:unknown):Theme{
 const input=(value&&typeof value==='object'?value:{}) as Partial<Theme>;
 const preset=THEME_PRESETS.find(item=>item.id===input.preset);
 if(preset)return {preset:preset.id,hue:preset.hue,saturation:preset.saturation};
 if(input.preset!=='custom'||!Number.isFinite(input.hue)||!Number.isFinite(input.saturation))return {...DEFAULT_THEME};
 return {preset:'custom',hue:((Math.round(input.hue)%360)+360)%360,saturation:Math.min(140,Math.max(0,Math.round(input.saturation)))};
}
const shift=(theme:{hue:number})=>theme.hue-BASE_HUE;
export function themeSwatch(theme:{hue:number;saturation:number}){return shiftHex(BRAND,shift(theme),theme.saturation/100);}
let current:Theme={...DEFAULT_THEME},assetRun=0,assetTimer:ReturnType<typeof setTimeout>|null=null,assetsAt=0;
const assetSources=new Map<string,Promise<string>>();
// Dragging a slider fires many input events; recolouring the artwork every ~80 ms is enough.
function scheduleAssets(theme:Theme,root:HTMLElement){
 if(assetTimer!==null)clearTimeout(assetTimer);
 assetTimer=setTimeout(()=>{assetTimer=null;assetsAt=Date.now();void applyAssets(theme,root);},Math.max(0,80-(Date.now()-assetsAt)));
}
export const currentTheme=()=>current;
export function sameTheme(a:Theme,b:Theme){return a.preset===b.preset&&a.hue===b.hue&&a.saturation===b.saturation;}
async function applyAssets(theme:Theme,root:HTMLElement){
 const run=++assetRun,identity=shift(theme)===0&&theme.saturation===100;
 if(identity||typeof fetch!=='function'){for(const name of SVG_ASSETS)root.style.removeProperty('--asset-'+name);return;}
 await Promise.all(SVG_ASSETS.map(async name=>{
  try{
   if(!assetSources.has(name))assetSources.set(name,fetch('/assets/ui/'+name+'.svg').then(response=>{if(!response.ok)throw new Error(String(response.status));return response.text();}));
   const svg=(await assetSources.get(name)!).replace(HEX_COLOR,hex=>shiftHex(hex,shift(theme),theme.saturation/100));
   if(run===assetRun)root.style.setProperty('--asset-'+name,'url("data:image/svg+xml,'+encodeURIComponent(svg)+'")');
  }catch{assetSources.delete(name);}
 }));
}
export function applyTheme(value:unknown,{root=globalThis.document?.documentElement,storage=globalThis.localStorage as Storage|undefined}:{root?:HTMLElement;storage?:Storage}={}){
 current=normalizeTheme(value);
 if(root){
  root.style.setProperty('--theme-hue',String(shift(current)));
  root.style.setProperty('--theme-sat',String(current.saturation/100));
  // Bitmap artwork is recoloured with a CSS filter, which rotates hue in its own colour model.
  const before=hslHue(oklchToRgb(brand))??0,after=hslHue(oklchToRgb({l:brand.l,c:brand.c*current.saturation/100,h:brand.h+shift(current)}))??before;
  root.style.setProperty('--theme-image-hue',Math.round(after-before)+'deg');
  root.dataset.theme=current.preset;
  scheduleAssets(current,root);
 }
 try{storage?.setItem(THEME_STORAGE_KEY,JSON.stringify(current));}catch{}
 return current;
}
// Runs before the first paint so a saved theme never flashes the default colours.
export function applyStoredTheme(options:{root?:HTMLElement;storage?:Storage}={}){
 const storage=options.storage??(globalThis.localStorage as Storage|undefined);
 let saved:unknown=null;
 try{saved=JSON.parse(storage?.getItem(THEME_STORAGE_KEY)||'null');}catch{}
 return applyTheme(saved,{...options,storage});
}
